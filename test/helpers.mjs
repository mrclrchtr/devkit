import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
 * An environment without the user's Git configuration, Git variables, and the
 * GitHub Actions variables of a CI runner, with `tools`, when given, first in
 * PATH for stand-in scripts. A test that needs a GITHUB_* variable sets it itself.
 */
export function isolatedEnv(tools) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(GIT|GITHUB)_/.test(key)),
    ),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LC_ALL: "C",
    PATH: tools ? `${tools}:${process.env.PATH}` : process.env.PATH,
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

/**
 * A repository `repo` on `main` in `root` whose `origin` is the bare
 * `origin.git`, with helpers to write and read files and to commit everything
 * and push it to `origin/main`.
 */
export function pushedRepository(root, env) {
  const repo = join(root, "repo");
  gitIn(root, env)("init", "-q", "--bare", "origin.git");
  gitIn(root, env)("init", "-q", "-b", "main", "repo");
  const git = gitIn(repo, env);
  git("config", "user.name", "Devkit test");
  git("config", "user.email", "devkit@example.invalid");
  git("remote", "add", "origin", join(root, "origin.git"));
  const write = (file, content) => {
    mkdirSync(join(repo, file, ".."), { recursive: true });
    writeFileSync(join(repo, file), content);
  };
  const read = (file) => readFileSync(join(repo, file), "utf8");
  /** Commit `files` (written first) and everything else, push, and return the SHA. */
  const commit = (message, files = {}) => {
    for (const [file, content] of Object.entries(files)) write(file, content);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    git("push", "-q", "origin", "main");
    return git("rev-parse", "HEAD");
  };
  return { repo, git, write, read, commit };
}

/** Run `devkit <args>` in `cwd`. */
export function devkit(cwd, env, ...args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: "utf8" });
}
