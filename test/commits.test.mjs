import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { isolatedEnv, standIn } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * A repository with hk.pkl and three commits: `feat: base`, `wip`, `feat: last`.
 * A stand-in for mise accepts `hk run commit-msg <file>` for `feat` messages
 * only, and `hk run pre-push --from-ref <from> --to-ref <to>` when no commit of
 * the range has `leak` in its message; while `no-pre-push` exists, hk.pkl has
 * no pre-push hook.
 */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-commits-test-")));
  directories.push(root);
  const repo = join(root, "repo");
  const tools = join(root, "bin");
  standIn(tools, "mise", [
    'if [ "$*" = "exec -- hk run commit-msg $6" ]; then',
    '  grep -q "^feat" "$6" || { echo "not feat"; exit 1; }',
    'elif [ "$*" = "exec -- hk run pre-push --from-ref $7 --to-ref $9" ]; then',
    "  [ -f no-pre-push ] && { echo \"Error: Hook 'pre-push' not found. Defined hooks: check\"; exit 1; }",
    '  git log --format=%s "$7..$9" | grep -q leak && { echo "WRN leaks found: 1"; exit 1; }',
    "  exit 0",
    "else",
    "  exit 2",
    "fi",
  ]);
  const env = isolatedEnv(tools);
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
  return { repo, base, wip, last, commit, check };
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

  it("runs the pre-push hook over the range and reports both hooks' rejections", () => {
    const { base, commit, check } = fixture();
    const leak = commit("c.txt", "feat: leak a token");
    commit("c.txt", "feat: remove it");

    const rejected = check("--from", base);
    const accepted = check("--from", leak);

    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /The commit-msg hook rejects 1 of 4 commit messages:/);
    assert.ok(
      rejected.stderr.includes(
        `The pre-push hook rejects ${base}..HEAD; remove what it names from these commits (git rebase -i ${base}) and rotate a leaked secret:\n  WRN leaks found: 1`,
      ),
      rejected.stderr,
    );
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.ok(accepted.stdout.includes(`pre-push hook accepts ${leak}..HEAD.`), accepted.stdout);
  });

  it("scans the tip's own commit when --from is not a commit", () => {
    const { check } = fixture();

    const result = check("--from", "0".repeat(40));

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /pre-push hook accepts HEAD\^\.\.HEAD\./);
  });

  it("warns and passes when hk.pkl has no pre-push hook", () => {
    const { repo, wip, check } = fixture();
    writeFileSync(join(repo, "no-pre-push"), "");

    const result = check("--from", wip);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /! hk\.pkl has no pre-push hook, so no secret scan ran/);
  });
});
