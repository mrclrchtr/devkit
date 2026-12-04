import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

export const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));

const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A temporary directory, removed after the current test. */
export function temporaryDirectory(prefix) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

/**
 * An environment without the user's Git configuration and Git variables, with
 * `tools` first in PATH for stand-in scripts.
 */
export function isolatedEnv(tools) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LC_ALL: "C",
    PATH: `${tools}:${process.env.PATH}`,
  };
}

/** Write an executable stand-in shell script `name` into `tools`. */
export function standIn(tools, name, lines) {
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, name), ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(join(tools, name), 0o755);
}

/** A git runner in `cwd` that asserts success and returns trimmed stdout. */
export function gitIn(cwd, env) {
  return (...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
}

/** Run `devkit <args>` in `cwd`. */
export function devkit(cwd, env, ...args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: "utf8" });
}
