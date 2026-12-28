import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "smol-toml";

import { git } from "./git.mjs";
import { checkCoverage } from "./land/selection.mjs";

export const CONFIG_FILE = "devkit.toml";

// Every table and key the file may contain. An unknown name is an error, so a
// typo does not silently fall back to the default. The Config type below
// follows from it, so a new key needs no second declaration.
export const SCHEMA = /** @type {const} */ ({
  land: {
    "allow-dirty": "strings",
    check: "string",
    "remove-labels": "strings",
    "revert-exclude": "strings",
    selection: "selection",
    "shadow-path": "string",
    "shadow-steps": "strings",
    timeout: "minutes",
  },
  capacity: { project: "label", phases: "phases" },
  worktree: { setup: "strings", teardown: "strings" },
  docs: {
    ignore: "strings",
    include: "strings",
    "absent-paths": "strings",
    "installed-roots": "strings",
  },
  release: {
    packages: "strings",
    "package-changelogs": "boolean",
    pack: "string",
    verify: "string",
    pkl: "string",
  },
});

/** @typedef {{ run: string, paths?: string[], covers?: string[] }} NamedCheck */
/** @typedef {{ implementations: string[], inputs: string[], covers: string[], checks: Record<string, NamedCheck> }} Selection */
/** @typedef {{ string: string, strings: string[], boolean: boolean, minutes: number, label: string, phases: Record<string, {cpu: number}>, selection: Selection }} ValueTypes */
/**
 * The tables of a `devkit.toml`, each present, with the keys the file sets.
 * @typedef {{ -readonly [T in keyof typeof SCHEMA]: { -readonly [K in keyof (typeof SCHEMA)[T]]?: ValueTypes[(typeof SCHEMA)[T][K]] } }} Config
 */

export const isCapacityName = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const tableType = {
  valid: (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date),
  name: "a table",
};
const TYPES = {
  selection: tableType,
  table: tableType,
  label: {
    valid: isCapacityName,
    name: "a short project or phase name",
  },
  phases: {
    valid: (value) =>
      value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0,
    name: "a non-empty table of phases",
  },
  cpu: {
    valid: (value) => Number.isSafeInteger(value) && value > 0,
    name: "a positive integer",
  },
  string: { valid: isText, name: "a non-empty string" },
  strings: {
    valid: (value) => Array.isArray(value) && value.every(isText),
    name: "a list of non-empty strings",
  },
  boolean: { valid: (value) => typeof value === "boolean", name: "true or false" },
  minutes: {
    valid: (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
    name: "a positive number of minutes",
  },
};

function check(table, keys, values, source) {
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new Error(`${source}: [${table}] must be a table.`);
  }
  for (const [key, value] of Object.entries(values)) {
    if (table === "land" && key === "each") {
      const message =
        "land.each was removed. Land did not update main. Move its command into land.check. With land.selection, update selected checks too and land the migration with the previous devkit version before upgrading.";
      throw Object.assign(new Error(`${source}: ${message}`), { failure: { message } });
    }
    if (!Object.hasOwn(keys, key)) {
      throw new Error(
        `${source}: unknown key ${table}.${key}; known keys: ${Object.keys(keys).join(", ")}.`,
      );
    }
    const type = keys[key];
    if (!TYPES[type].valid(value)) {
      throw new Error(`${source}: ${table}.${key} must be ${TYPES[type].name}.`);
    }
  }
}

function checkPaths(paths, key, source, allowPrefix) {
  for (const path of paths) {
    const literal = allowPrefix && path.endsWith("/") ? path.slice(0, -1) : path;
    if (
      literal.trim() !== literal ||
      /^[A-Za-z]:|[\\*?[\]{}]|\p{Cc}/u.test(literal) ||
      literal.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      throw new Error(
        `${source}: ${key} requires literal repository-relative paths; invalid path ${JSON.stringify(path)}.`,
      );
    }
  }
}

/** @param {{ check?: string, selection: Selection }} land */
function checkSelection({ check: full, selection }, source) {
  if (!full) throw new Error(`${source}: land.selection requires land.check.`);
  const keys = {
    implementations: "strings",
    inputs: "strings",
    covers: "strings",
    checks: "table",
  };
  check("land.selection", keys, selection, source);
  for (const key of Object.keys(keys)) {
    if (!Object.hasOwn(selection, key))
      throw new Error(`${source}: land.selection.${key} is required.`);
  }
  if (!selection.implementations.length) {
    throw new Error(`${source}: land.selection.implementations must not be empty.`);
  }
  if (selection.implementations.includes(CONFIG_FILE))
    throw new Error(
      `${source}: land.selection.implementations cannot include ${CONFIG_FILE}; policy edits already require full coverage.`,
    );
  checkPaths(selection.implementations, "land.selection.implementations", source, true);
  checkPaths(selection.inputs, "land.selection.inputs", source, true);
  for (const [name, fields] of Object.entries(selection.checks)) {
    if (!isCapacityName(name) || name === "full") {
      throw new Error(`${source}: invalid or reserved land.selection check name ${name}.`);
    }
    const key = `land.selection.checks.${name}`;
    check(key, { run: "string", paths: "strings", covers: "strings" }, fields, source);
    if (!Object.hasOwn(fields, "run")) throw new Error(`${source}: ${key}.run is required.`);
    checkPaths(fields.paths ?? [], `${key}.paths`, source, false);
  }
  checkCoverage(selection, source);
}

/**
 * The tables of a `devkit.toml` text, each present, checked against SCHEMA.
 * `source` names the file in errors.
 * @returns {Config}
 */
export function parseConfig(text, source = CONFIG_FILE) {
  const config = /** @type {Config} */ (
    Object.fromEntries(Object.keys(SCHEMA).map((table) => [table, {}]))
  );
  let parsed;
  try {
    parsed = parse(text);
  } catch (error) {
    throw new Error(`${source}: ${error.message}`, { cause: error });
  }
  for (const [table, values] of Object.entries(parsed)) {
    if (!Object.hasOwn(SCHEMA, table)) {
      throw new Error(
        `${source}: unknown table [${table}]; known tables: ${Object.keys(SCHEMA).join(", ")}.`,
      );
    }
    check(table, SCHEMA[table], values, source);
    if (table === "land" && values.selection) checkSelection(values, source);
    if (table === "capacity") {
      if (!values.project || !values.phases) {
        throw new Error(`${source}: capacity requires project and phases.`);
      }
      for (const [phase, fields] of Object.entries(values.phases)) {
        if (!TYPES.label.valid(phase)) throw new Error(`${source}: invalid capacity phase name.`);
        const path = `capacity.phases.${phase}`;
        check(path, { cpu: "cpu" }, fields, source);
        if (!Object.hasOwn(fields, "cpu")) throw new Error(`${source}: ${path}.cpu is required.`);
      }
    }
    config[table] = values;
  }
  return config;
}

/**
 * The repository's optional `devkit.toml` from the root of the current
 * worktree, with every table present. Command-line options override it.
 * @returns {Config}
 */
export function loadConfig(root = git(["rev-parse", "--show-toplevel"])) {
  const file = join(root, CONFIG_FILE);
  return parseConfig(existsSync(file) ? readFileSync(file, "utf8") : "");
}
