import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));

export function events(output, outcome) {
  const rows = output
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const row of rows) assert.equal(row.v, 1);
  const result = rows.pop();
  assert.equal(result.type, "result");
  assert.equal(result.outcome, outcome);
  assert.ok(rows.every((row) => row.type !== "result"));
  return { rows, result };
}

const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

export async function waitFor(predicate, message, timeoutMs = 15_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(message);
    await sleep(25);
  }
}

/** Call during suite registration for fixtures shared across tests. */
export function suiteTemporaryDirectory(prefix) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** A temporary directory, removed after the current test. */
export function temporaryDirectory(prefix) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

/**
 * An environment without the user's Git configuration, Git variables, and the
 * GitHub Actions variables of a CI runner, with `tools`, when given, first in
 * PATH for stand-in scripts. Fixture repositories also start outside the suite's
 * capacity reservation and Land channels so simulated requests never reach
 * the outer Land history.
 * A one-off Git probe in a shell sets the same:
 * `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1`, so the user's commit signing
 * and hooks stay out of it.
 */
export function isolatedEnv(tools) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(GIT|GITHUB|DEVKIT_CAPACITY|DEVKIT_LAND)_/.test(key),
      ),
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
  return repositoryTools(repo, git);
}

/** Cache pushed histories per suite. Each test owns both sides of every push. */
export function pushedHistory() {
  const seeds = suiteTemporaryDirectory("devkit-history-");
  const histories = new Map();
  return (root, env, commits) => {
    // The complete input is a list of messages, text files and optional tags.
    const key = JSON.stringify(commits);
    let history = histories.get(key);
    if (!history) {
      const seed = mkdtempSync(join(seeds, "seed-"));
      const { git, commit } = pushedRepository(seed, env);
      const shas = commits.map(({ message, files, tag }) => {
        const sha = commit(message, files);
        if (tag) git("tag", tag);
        return sha;
      });
      history = { seed, shas };
      histories.set(key, history);
    }
    const repo = join(root, "repo");
    const origin = join(root, "origin.git");
    cpSync(join(history.seed, "repo"), repo, { recursive: true });
    cpSync(join(history.seed, "origin.git"), origin, { recursive: true });
    const git = gitIn(repo, env);
    git("remote", "set-url", "origin", origin);
    return { ...repositoryTools(repo, git), shas: [...history.shas] };
  };
}

function repositoryTools(repo, git) {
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

/**
 * Options for a synchronous run of devkit. spawnSync blocks the event loop, so
 * the test runner's own timeout cannot end a hung command; this one kills it,
 * and the test fails instead of the whole run hanging.
 */
export const COMMAND_OPTIONS = { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" };

/** Run `devkit <args>` in `cwd`. */
export function devkit(cwd, env, ...args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, ...COMMAND_OPTIONS });
}

/**
 * Assert the exit status of a finished command. The failure names the signal
 * that ended a killed command and shows its stderr, which a bare `null !== 1`
 * hides.
 */
export function assertStatus(result, status) {
  const ended = result.status === null ? `signal ${result.signal}` : `exit ${result.status}`;
  assert.equal(result.status, status, `${ended}, expected exit ${status}\n${result.stderr}`);
}

/** The files of a repository that releases `pkl/` as the pkl unit. */
export const PKL_UNIT_FILES = {
  "devkit.toml": '[release]\npkl = "pkl"\n',
  "pkl/PklProject": 'amends "pkl:Project"\n',
};

/**
 * A stand-in for mise in `tools` that runs only `pkl project package <dir> -e
 * VERSION=X.Y.Z --output-path <out>`: it logs the call to `pkl.log` in `root`
 * with the base name of `<dir>`, needs `<dir>/PklProject`, fails like pkl's
 * publish check while `fail-pkl` exists, and writes the four files of the
 * package `devkit@X.Y.Z` with a zip URL on the release `pkl-vX.Y.Z`, or on
 * `vX.Y.Z` while `wrong-url` exists.
 */
export function pklStandIn(tools, root) {
  standIn(tools, "mise", [
    '[ "$1 $2 $3 $4 $5" = "exec -- pkl project package" ] || exit 3',
    "dir=$6; version=${8#VERSION=}; out=${10}",
    `echo "pkl project package \${dir##*/} $7 $8 $9" >> "${root}/pkl.log"`,
    '[ -f "$dir/PklProject" ] || { echo "Cannot find PklProject in $dir"; exit 1; }',
    `[ -f "${root}/fail-pkl" ] && { echo "Package devkit@$version was already published with different contents."; exit 1; }`,
    'mkdir -p "$out"',
    `prefix=pkl-v; [ -f "${root}/wrong-url" ] && prefix=v`,
    `printf '{"version":"%s","packageZipUrl":"https://example.invalid/%s%s/devkit@%s.zip"}' "$version" "$prefix" "$version" "$version" > "$out/devkit@$version"`,
    'for end in .sha256 .zip .zip.sha256; do echo x > "$out/devkit@$version$end"; done',
  ]);
}

/** The calls `pklStandIn` logged in `root`, one line each; [] before the first. */
export function pklCalls(root) {
  const log = join(root, "pkl.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}
