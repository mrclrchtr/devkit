import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse as parseJsonc } from "jsonc-parser";
import semver from "semver";
import { parse as toml } from "smol-toml";
import { parse as parseYaml } from "yaml";

import { loadConfig } from "../config.mjs";
import { installCommand } from "../worktree/worktree.mjs";
import { exact } from "./versions.mjs";

export const CLI = "@mrclrchtr/devkit";

// YAML diagnostics can quote arbitrary lines from the file.
const yaml = (text) => parseYaml(text, { logLevel: "error" }) ?? {};

function jsonc(text) {
  const errors = [];
  const value = parseJsonc(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
  if (errors.length) throw new Error("Invalid JSONC");
  return value ?? {};
}

// A missing file has no settings. A failed read or parse proves nothing.
function readFile(root, file, parse, errors) {
  let text;
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    errors[file] = "read_failed";
    return undefined;
  }
  try {
    const value = parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    errors[file] = "invalid_config";
    return undefined;
  }
  errors[file] = file === "hk.pkl" ? "ambiguous_import" : "invalid_config";
  return undefined;
}

function baseline(text) {
  // Read only literal imports in the module header. Never evaluate project Pkl.
  for (const line of text.split("\n")) {
    const code = line.trim();
    if (!code || /^(?:\/\/|amends |extends |module )/.test(code)) continue;
    if (code.startsWith("/*")) return undefined;
    if (!code.startsWith("import ")) break;
    if (!code.includes("mrclrchtr/devkit")) continue;
    const match = code.match(
      /^import\s+"package:\/\/github\.com\/mrclrchtr\/devkit\/releases\/download\/pkl-v(\d+\.\d+\.\d+)\/devkit@\1#\/hk\.pkl"(?:\s+as\s+\w+)?\s*(?:\/\/.*)?$/,
    );
    return { version: match?.[1] ?? null, declaration: code };
  }
  return {};
}

function locked(read, manager, range) {
  let file;
  let version;
  if (manager === "pnpm") {
    file = "pnpm-lock.yaml";
    const entry = read(file, yaml)?.importers?.["."]?.devDependencies?.[CLI];
    if (entry?.specifier === range && typeof entry.version === "string")
      version = entry.version.split("(")[0];
  } else if (manager === "bun") {
    file = "bun.lock";
    const lock = read(file, jsonc);
    if (lock?.workspaces?.[""]?.devDependencies?.[CLI] === range) {
      const resolved = lock.packages?.[CLI]?.[0];
      if (typeof resolved === "string" && resolved.startsWith(`${CLI}@`))
        version = resolved.slice(CLI.length + 1);
    }
  } else if (manager === "npm") {
    file = "package-lock.json";
    const packages = read(file, JSON.parse)?.packages;
    if (packages?.[""]?.devDependencies?.[CLI] === range)
      version = packages[`node_modules/${CLI}`]?.version;
  }
  return {
    file: file ? `package.json + ${file}` : "package.json",
    version: exact(version) && semver.satisfies(version, range) ? version : null,
  };
}

function miseConfig(read, has) {
  const files = ["mise.toml", ".mise.toml"].filter(has);
  const configs = files.map((file) => read(file, toml));
  const file = files.join(" + ") || "mise.toml";
  if (configs.includes(undefined)) return { file, pin: () => null, settings: undefined };
  // mise loads the dotted file last, overriding individual tools and settings.
  const tools = Object.assign({}, ...configs.map((config) => config.tools));
  const settings = Object.assign({}, ...configs.map((config) => config.settings));
  return { file, settings, pin: (name) => tools[name]?.version ?? tools[name] };
}

function cooldown(read, manager) {
  if (manager === "pnpm") {
    const file = "pnpm-workspace.yaml";
    return {
      file,
      settings: read(file, yaml),
      age: 10080,
      unit: "minutes",
      key: "minimumReleaseAgeExclude",
    };
  }
  if (manager === "bun") {
    const file = "bunfig.toml";
    const config = read(file, toml);
    return {
      file,
      settings: config && (config.install ?? {}),
      age: 604800,
      unit: "seconds",
      key: "minimumReleaseAgeExcludes",
    };
  }
  return undefined;
}

export function configuration(root) {
  const has = (file) => existsSync(join(root, file));
  const errors = {};
  const read = (file, parse) => readFile(root, file, parse, errors);
  const mise = miseConfig(read, has);
  const miseError = errors["mise.toml"] ?? errors[".mise.toml"];
  const renovateFile =
    has(".github/renovate.jsonc") && !has(".github/renovate.json")
      ? ".github/renovate.jsonc"
      : ".github/renovate.json";
  const renovate = { file: renovateFile, settings: read(renovateFile, jsonc) };
  const pkl = read("hk.pkl", baseline);
  let land;
  try {
    land = loadConfig(root).land;
  } catch (error) {
    errors["devkit.toml"] = error.code ? "read_failed" : "invalid_config";
    // Invalid configuration can contain secrets, including in the parser diagnostic.
  }
  const manifest = has("package.json");
  const pkg = manifest ? read("package.json", JSON.parse) : undefined;
  const manager =
    manifest &&
    (installCommand(root)?.split(" ")[0] ??
      (typeof pkg?.packageManager === "string" ? pkg.packageManager.split("@")[0] : undefined));
  const pin = pkg?.devDependencies?.[CLI];
  let cli = { file: mise.file, version: mise.pin(`npm:${CLI}`) };
  if (manifest) {
    cli =
      typeof pin === "string" && !exact(pin)
        ? locked(read, manager, pin)
        : { file: "package.json", version: pkg ? pin : null };
  }
  return {
    mise,
    miseError,
    errors,
    renovate,
    pkl,
    land,
    manifest,
    manager,
    cli,
    pin,
    pm: cooldown(read, manager),
  };
}
