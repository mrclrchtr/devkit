import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "smol-toml";

import { git } from "./git.mjs";

export const CONFIG_FILE = "devkit.toml";

// Every table and key the file may contain. An unknown name is an error, so a
// typo does not silently fall back to the default.
export const SCHEMA = {
  land: { each: "string", "failure-pattern": "string", "remove-labels": "strings" },
  worktree: { setup: "strings", teardown: "strings" },
  docs: { ignore: "strings", "absent-paths": "strings" },
  release: { packages: "strings" },
};

const isText = (value) => typeof value === "string" && value.trim() !== "";

function check(table, keys, values, source) {
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new Error(`${source}: [${table}] must be a table.`);
  }
  for (const [key, value] of Object.entries(values)) {
    const type = keys[key];
    if (!type) {
      throw new Error(
        `${source}: unknown key ${table}.${key}; known keys: ${Object.keys(keys).join(", ")}.`,
      );
    }
    const valid = type === "strings" ? Array.isArray(value) && value.every(isText) : isText(value);
    if (!valid) {
      throw new Error(
        `${source}: ${table}.${key} must be ${type === "strings" ? "a list of non-empty strings" : "a non-empty string"}.`,
      );
    }
  }
}

/**
 * The tables of a `devkit.toml` text, each present, checked against SCHEMA.
 * `source` names the file in errors.
 */
export function parseConfig(text, source = CONFIG_FILE) {
  const config = Object.fromEntries(Object.keys(SCHEMA).map((table) => [table, {}]));
  let parsed;
  try {
    parsed = parse(text);
  } catch (error) {
    throw new Error(`${source}: ${error.message}`, { cause: error });
  }
  for (const [table, values] of Object.entries(parsed)) {
    if (!SCHEMA[table]) {
      throw new Error(
        `${source}: unknown table [${table}]; known tables: ${Object.keys(SCHEMA).join(", ")}.`,
      );
    }
    check(table, SCHEMA[table], values, source);
    config[table] = values;
  }
  return config;
}

/**
 * The repository's optional `devkit.toml` from the root of the current
 * worktree, with every table present. Command-line options override it.
 */
export function loadConfig(root = git(["rev-parse", "--show-toplevel"])) {
  const file = join(root, CONFIG_FILE);
  return parseConfig(existsSync(file) ? readFileSync(file, "utf8") : "");
}
