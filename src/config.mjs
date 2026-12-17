import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "smol-toml";

import { git } from "./git.mjs";

export const CONFIG_FILE = "devkit.toml";

// Every table and key the file may contain. An unknown name is an error, so a
// typo does not silently fall back to the default. The Config type below
// follows from it, so a new key needs no second declaration.
export const SCHEMA = /** @type {const} */ ({
  land: {
    "allow-dirty": "strings",
    check: "string",
    each: "string",
    "failure-pattern": "string",
    "remove-labels": "strings",
    "revert-exclude": "strings",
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

/** @typedef {{ string: string, strings: string[], boolean: boolean, minutes: number, label: string, phases: Record<string, {cpu: number}> }} ValueTypes */
/**
 * The tables of a `devkit.toml`, each present, with the keys the file sets.
 * @typedef {{ -readonly [T in keyof typeof SCHEMA]: { -readonly [K in keyof (typeof SCHEMA)[T]]?: ValueTypes[(typeof SCHEMA)[T][K]] } }} Config
 */

export const isCapacityName = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const TYPES = {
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
