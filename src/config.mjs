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

function check(table, keys, values) {
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new Error(`${CONFIG_FILE}: [${table}] must be a table.`);
  }
  for (const [key, value] of Object.entries(values)) {
    const type = keys[key];
    if (!type) {
      throw new Error(
        `${CONFIG_FILE}: unknown key ${table}.${key}; known keys: ${Object.keys(keys).join(", ")}.`,
      );
    }
    const valid = type === "strings" ? Array.isArray(value) && value.every(isText) : isText(value);
    if (!valid) {
      throw new Error(
        `${CONFIG_FILE}: ${table}.${key} must be ${type === "strings" ? "a list of non-empty strings" : "a non-empty string"}.`,
      );
    }
  }
}

/**
 * The repository's optional `devkit.toml` from the root of the current
 * worktree, with every table present. Command-line options override it.
 */
export function loadConfig(root = git(["rev-parse", "--show-toplevel"])) {
  const config = Object.fromEntries(Object.keys(SCHEMA).map((table) => [table, {}]));
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) return config;
  let parsed;
  try {
    parsed = parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${CONFIG_FILE}: ${error.message}`, { cause: error });
  }
  for (const [table, values] of Object.entries(parsed)) {
    if (!SCHEMA[table]) {
      throw new Error(
        `${CONFIG_FILE}: unknown table [${table}]; known tables: ${Object.keys(SCHEMA).join(", ")}.`,
      );
    }
    check(table, SCHEMA[table], values);
    config[table] = values;
  }
  return config;
}
