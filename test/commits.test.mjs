import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * A repository with hk.pkl and three commits: `feat: base`, `wip`, `feat: last`.
 * A stand-in for mise accepts `hk run commit-msg <file>` for `feat` messages only.
 */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-commits-test-")));
  directories.push(root);
  const repo = join(root, "repo");
  const tools = join(root, "bin");
  mkdirSync(tools);
  writeFileSync(
    join(tools, "mise"),
    '#!/bin/sh\n[ "$*" = "exec -- hk run commit-msg $6" ] || exit 2\ngrep -q "^feat" "$6" || { echo "not feat"; exit 1; }\n',
  );
  chmodSync(join(tools, "mise"), 0o755);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LC_ALL: "C",
    PATH: `${tools}:${process.env.PATH}`,
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (file, message) => {
    writeFileSync(join(repo, file), `${message}\n`);
    git("add", file);
    git("commit", "-q", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  spawnSync("git", ["init", "-q", "-b", "main", repo], { env });
  git("config", "user.name", "Commits test");
  git("config", "user.email", "commits@example.invalid");
  const base = commit("hk.pkl", "feat: base");
  const wip = commit("a.txt", "wip");
  const last = commit("b.txt", "feat: last");
  const check = (...args) =>
    spawnSync(process.execPath, [bin, "commits", "check", ...args], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
  return { base, wip, last, check };
}

describe("devkit commits check", () => {
  it("runs the commit-msg hook on every message of the range", () => {
    const { base, wip, check } = fixture();

    const rejected = check("--from", base);
    const accepted = check("--from", wip, "--to", "HEAD");

    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /rejects 1 of 2 commit messages:\n\w+ wip\n {2}not feat/);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(accepted.stdout, /accepts 1 commit message\./);
  });

  it("checks only the tip when --from is not a commit, as on a new branch's push", () => {
    const { wip, check } = fixture();

    const tip = check("--from", "0".repeat(40));
    const rejected = check("--from", "0".repeat(40), "--to", wip);

    assert.equal(tip.status, 0, tip.stderr);
    assert.match(tip.stdout, /checking only HEAD\.\n.*accepts 1 commit message\./);
    assert.equal(rejected.status, 1);
  });
});
