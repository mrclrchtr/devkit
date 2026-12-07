/**
 * Publish the packages of a released Release Commit to npm: the root package
 * unless it is private, and the public packages of `packages` in the
 * `[release]` table of `devkit.toml`, dependencies first.
 *
 * It packs and checks every package before it publishes the first, and
 * publishes exactly the checked tarball. `--check` stops there: CI runs it
 * before the tag, because the tag consumes the version and a tarball found
 * broken afterwards would need a new version. A version already on npm is
 * skipped, so a rerun finishes a partial publish. npm authenticates itself,
 * through trusted publishing in GitHub Actions.
 *
 * A Release Commit of the pkl unit has no npm package: `--check` builds and
 * checks its Pkl package instead, and without `--check` there is nothing to
 * publish, because `release create` attaches the package to the release.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { CONFIG_FILE, parseConfig } from "../config.mjs";
import { git } from "../git.mjs";
import { currentRepository } from "../github/gh.mjs";
import { miseExec, outputTail } from "../mise.mjs";
import { packageChangelogProblems } from "./package-changelog.mjs";
import { commitTree, readJson } from "./packages.mjs";
import { packedLinkProblems } from "./packed-links.mjs";
import { buildPackage } from "./pkl-package.mjs";
import { compareVersions, STABLE_VERSION } from "./release-commit.mjs";
import { releaseCommit, shaOption, short, taggedCommit } from "./release-state.mjs";

const NOTHING = "Nothing was published.";

export const USAGE = "Usage: devkit release publish --sha <commit> [--check]";

// Lockfile → the pack command of its package manager, which replaces
// `workspace:` ranges with versions; npm pack does not.
/** @type {[lockfile: string, packer: (out: string) => string[]][]} */
const PACKERS = [
  ["pnpm-lock.yaml", (out) => ["pnpm", "pack", "--pack-destination", out]],
  ["bun.lock", (out) => ["bun", "pm", "pack", "--destination", out, "--quiet"]],
  ["bun.lockb", (out) => ["bun", "pm", "pack", "--destination", out, "--quiet"]],
];

function run(args, options, what) {
  const result = miseExec(args, options);
  if (result.status !== 0) throw new Error(`${what} failed:\n${outputTail(result)}`);
  return result.stdout;
}

/** The published versions of `spec` (a name with a version or range); [] when npm has none. */
function registryVersions(root, spec) {
  const result = miseExec(["npm", "view", spec, "version", "--json"], { cwd: root });
  if (result.status !== 0) {
    let code;
    try {
      code = JSON.parse(result.stdout).error?.code;
    } catch {
      // Without npm's JSON error, a failure must not pass for "not published".
    }
    if (code === "E404") return [];
    throw new Error(
      `npm view ${spec} failed; check the registry and run again:\n${outputTail(result)}`,
    );
  }
  if (!result.stdout.trim()) return [];
  const versions = JSON.parse(result.stdout);
  return Array.isArray(versions) ? versions : [versions];
}

const isPublished = (root, name, version) =>
  registryVersions(root, `${name}@${version}`).includes(version);

/**
 * `packages` (`{ directory, manifest }`) ordered so each comes after the
 * packages among them it depends on at runtime; devDependencies do not count,
 * because they need no published version.
 */
export function publishOrder(packages) {
  const byName = new Map(packages.map((entry) => [entry.manifest.name, entry]));
  const ordered = [];
  const visiting = new Set();
  const visit = (entry) => {
    if (ordered.includes(entry)) return;
    if (visiting.has(entry)) {
      throw new Error(
        `The packages depend on each other in a cycle through ${entry.manifest.name}; break the cycle to publish them in order.`,
      );
    }
    visiting.add(entry);
    const { dependencies, peerDependencies, optionalDependencies } = entry.manifest;
    for (const name of Object.keys({
      ...dependencies,
      ...peerDependencies,
      ...optionalDependencies,
    })) {
      if (byName.has(name)) visit(byName.get(name));
    }
    visiting.delete(entry);
    ordered.push(entry);
  };
  for (const entry of packages) visit(entry);
  return ordered;
}

function tar(args) {
  const result = spawnSync("tar", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new Error(`tar could not start: ${result.error.message}.`);
  return result;
}

/** The files a manifest promises: its `bin` targets and `main`, as tarball paths. */
function promisedFiles(manifest) {
  const bin = typeof manifest.bin === "string" ? [manifest.bin] : Object.values(manifest.bin ?? {});
  return [...bin, ...(manifest.main ? [manifest.main] : [])].map(
    (path) => `package/${path.replace(/^\.\//, "")}`,
  );
}

/**
 * The broken rules of the tarball of `manifest` at `version`: readable, every
 * entry below `package/` without `..`, a package.json with the name, version,
 * and no `workspace:` range, the files of `bin` and `main`, Markdown files
 * whose relative links name entries of the tarball, and with
 * `packageChangelogs` a CHANGELOG.md that `packageChangelogProblems` accepts.
 */
export function tarballProblems(tarball, manifest, version, { packageChangelogs = false } = {}) {
  const listing = tar(["-tzf", tarball]);
  if (listing.status !== 0) return [`it is not a readable tarball: ${listing.stderr.trim()}`];
  const entries = listing.stdout
    .split("\n")
    .filter(Boolean)
    .map((entry) => entry.replace(/\/$/, ""));
  const read = (path) => {
    const result = tar(["-xOzf", tarball, path]);
    return result.status === 0 ? result.stdout : null;
  };
  const problems = [];
  if (entries.some((entry) => entry !== "package" && !entry.startsWith("package/"))) {
    problems.push("an entry lies outside package/");
  }
  if (entries.some((entry) => entry.split("/").includes(".."))) problems.push("a path contains ..");
  const text = entries.includes("package/package.json") ? read("package/package.json") : null;
  if (text === null) return [...problems, "package/package.json is missing"];
  let packed;
  try {
    packed = JSON.parse(text);
  } catch (error) {
    return [...problems, `package/package.json is not JSON: ${error.message}`];
  }
  if (packed.name !== manifest.name || packed.version !== version) {
    problems.push(
      `package.json is ${packed.name}@${packed.version}, not ${manifest.name}@${version}`,
    );
  }
  if (text.includes('"workspace:')) problems.push("package.json keeps a workspace: range");
  for (const file of promisedFiles(packed)) {
    if (!entries.includes(file)) problems.push(`${file.slice("package/".length)} is missing`);
  }
  problems.push(...packedLinkProblems(entries, read));
  if (packageChangelogs) {
    const changelog = entries.includes("package/CHANGELOG.md")
      ? read("package/CHANGELOG.md")
      : null;
    if (changelog === null) problems.push("CHANGELOG.md is missing");
    else {
      problems.push(
        ...packageChangelogProblems(changelog, version).map(
          (problem) => `CHANGELOG.md: ${problem}`,
        ),
      );
    }
  }
  return problems;
}

/** Pack `directory` into the empty directory `out` and return the tarball path. */
function pack(root, directory, out, config) {
  const env = { DEVKIT_PACKAGE_DIR: join(root, directory), DEVKIT_PACK_DESTINATION: out };
  if (config.pack) {
    run(["sh", "-c", config.pack], { cwd: root, env }, `release.pack for ${directory}`);
  } else {
    const packer = PACKERS.find(([lockfile]) => existsSync(join(root, lockfile)))?.[1];
    const args = packer ? packer(out) : ["npm", "pack", "--pack-destination", out];
    run(args, { cwd: join(root, directory) }, `${args.slice(0, 2).join(" ")} in ${directory}`);
  }
  const tarballs = readdirSync(out).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error(
      `Packing ${directory} left ${tarballs.length} tarballs; release.pack must write exactly one .tgz into DEVKIT_PACK_DESTINATION.`,
    );
  }
  return join(out, tarballs[0]);
}

/** Pack and check every package of the npm Release Commit `sha` into `out`; it publishes nothing. */
function packAll(root, { sha, unit, version, packages }, out, { check }) {
  if (git(["rev-parse", "HEAD"]) !== sha) {
    throw new Error(`The checkout is not ${short(sha)}; check out the Release Commit.`);
  }
  if (git(["status", "--porcelain"])) {
    throw new Error(
      "The checkout has uncommitted or untracked files; publish from a clean checkout.",
    );
  }
  if (!check) {
    const tag = unit.tag(version);
    const tagged = taggedCommit(currentRepository(), tag);
    if (tagged !== sha) {
      throw new Error(
        tagged
          ? `${tag} points at ${short(tagged)}, not ${short(sha)}; publish the tagged commit.`
          : `${tag} does not exist; create the release first (devkit release create).`,
      );
    }
  }
  const tree = commitTree(sha);
  const config = parseConfig(
    tree.readText(CONFIG_FILE) ?? "",
    `${CONFIG_FILE} at ${short(sha)}`,
  ).release;
  const rootManifest = readJson(tree, "package.json");
  const candidates = [
    ...(rootManifest.private === true ? [] : [{ directory: ".", manifest: rootManifest }]),
    ...packages,
  ];
  if (candidates.length === 0) {
    throw new Error(
      "No public package: the root package.json is private and release.packages names no public package.",
    );
  }
  const steps = publishOrder(candidates).map(({ directory, manifest }, index) => {
    const name = manifest.name;
    if (!check && isPublished(root, name, version)) return { name, skip: true };
    const destination = join(out, String(index));
    mkdirSync(destination);
    const tarball = pack(root, directory, destination, config);
    const problems = tarballProblems(tarball, manifest, version, {
      packageChangelogs: config["package-changelogs"] === true && directory !== ".",
    });
    if (problems.length > 0) {
      throw new Error(
        `The tarball of ${name} is broken:\n  ${problems.join("\n  ")}\nFix it, prepare ${version} again, and push a new Release Commit.`,
      );
    }
    if (config.verify) {
      run(
        ["sh", "-c", config.verify],
        { cwd: root, env: { DEVKIT_PACKAGE_DIR: join(root, directory), DEVKIT_TARBALL: tarball } },
        `release.verify for ${name}`,
      );
    }
    return { name, tarball };
  });
  return { version, steps };
}

/** The dist-tag of `version`: `latest`, unless npm has a newer stable version. */
function distTag(root, name, version) {
  const newer = registryVersions(root, `${name}@>${version}`).filter(
    (other) => STABLE_VERSION.test(other) && compareVersions(other, version) > 0,
  );
  // A retry of an older version must not move "latest" back.
  return newer.length > 0 ? `release-${version}` : "latest";
}

/** Publish one checked tarball; a version npm has despite an error counts as published. */
function publishTarball(root, { name, tarball }, version) {
  const tag = distTag(root, name, version);
  const result = miseExec(["npm", "publish", tarball, "--access", "public", "--tag", tag], {
    cwd: root,
  });
  if (result.status === 0 || isPublished(root, name, version)) {
    return `${name}@${version} published with tag ${tag}`;
  }
  throw new Error(`npm publish of ${name}@${version} failed:\n${outputTail(result)}`);
}

/** Pack, check, and unless `check` publish the packages of `sha`; returns one line per package. */
export function publishRelease(sha, { check = false } = {}) {
  const root = git(["rev-parse", "--show-toplevel"]);
  const out = mkdtempSync(join(tmpdir(), "devkit-publish-"));
  try {
    let packed;
    try {
      const commit = releaseCommit(sha);
      const { unit, version } = commit;
      if (unit.pklPackage) {
        const tag = unit.tag(version);
        if (!check) return [`${tag} has no npm package; release create attaches its Pkl package`];
        const files = buildPackage({ root, sha, unit, version, out });
        const names = files.map((file) => basename(file)).join(", ");
        return [`${tag} Pkl package ${names} is ready to release`];
      }
      packed = packAll(root, commit, out, { check });
    } catch (error) {
      throw new Error(`${error.message}\n${NOTHING}`, { cause: error });
    }
    const { version, steps } = packed;
    if (check) return steps.map(({ name }) => `${name}@${version} is ready to publish`);
    const done = [];
    for (const step of steps) {
      if (step.skip) {
        done.push(`${step.name}@${version} is on npm; skipped`);
        continue;
      }
      try {
        done.push(publishTarball(root, step, version));
      } catch (error) {
        throw new Error(
          [
            error.message,
            done.length > 0 ? `Already done: ${done.join("; ")}.` : NOTHING,
            "Fix the cause and publish again; versions on npm are skipped.",
          ].join("\n"),
          { cause: error },
        );
      }
    }
    return done;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

export function releasePublish(argv, log = console.log) {
  const { sha, check } = shaOption(argv, USAGE, NOTHING, ["check"]);
  for (const line of publishRelease(sha, { check })) log(`✓ ${line}`);
}
