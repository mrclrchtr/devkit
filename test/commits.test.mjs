import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv, standIn, temporaryDirectory } from "./helpers.mjs";

/**
 * A repository with hk.pkl and three commits: `feat: base`, `wip`, `feat: last`.
 * A stand-in for mise accepts `hk run commit-msg <file>` for `feat` messages
 * only, and `hk run pre-push --from-ref <from> --to-ref <to>` when no commit of
 * the range has `leak` in its message; while `no-pre-push` exists, hk.pkl has
 * no pre-push hook. Its `git-cliff <range> --context` counts a `!:` subject as
 * breaking for the pkl unit when the commit changes `pkl/`, and for the npm
 * unit when it changes other files; it logs each call to `cliff.log` beside
 * the repository and fails while `cliff-fail` exists.
 */
function fixture() {
  const root = temporaryDirectory("devkit-commits-test-");
  const repo = join(root, "repo");
  const tools = join(root, "bin");
  standIn(tools, "mise", [
    'if [ "$*" = "exec -- hk run commit-msg $6" ]; then',
    '  grep -q "^feat" "$6" || { echo "not feat"; exit 1; }',
    'elif [ "$*" = "exec -- hk run pre-push --from-ref $7 --to-ref $9" ]; then',
    "  [ -f no-pre-push ] && { echo \"Error: Hook 'pre-push' not found. Defined hooks: check\"; exit 1; }",
    '  git log --format=%s "$7..$9" | grep -q leak && { echo "WRN leaks found: 1"; exit 1; }',
    "  exit 0",
    'elif [ "$1 $2 $3" = "exec -- git-cliff" ]; then',
    '  echo "$*" >> ../cliff.log',
    '  [ -f cliff-fail ] && { echo "git-cliff: no repository"; exit 1; }',
    '  case "$*" in *--include-path*) paths="pkl" ;; *) paths=". :(exclude)pkl" ;; esac',
    "  ids=$(git log --format='%H %s' \"$4\" -- $paths |",
    '    awk \'$2 ~ /!:$/ { printf "%s{\\"id\\":\\"%s\\",\\"breaking\\":true}", (n++ ? "," : ""), $1 }\')',
    '  echo "[{\\"commits\\":[$ids]}]"',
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
  const check = (...args) => devkit(repo, env, "commits", "check", ...args);
  return { repo, git, base, wip, last, commit, check };
}

describe("devkit commits check", () => {
  it("runs the commit-msg hook on every message of the range", () => {
    const { base, wip, check } = fixture();

    const rejected = check("--from", base);
    const accepted = check("--from", wip, "--to", "HEAD");

    assertStatus(rejected, 1);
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
    assertStatus(rejected, 1);
  });

  it("refuses a missing previous tip only in strict mode and leaves HEAD unchanged", () => {
    const { git, last, check } = fixture();

    const strict = check("--from", "missing", "--strict", "--json");

    assertStatus(strict, 1);
    assert.match(strict.stderr, /missing is not a commit here; no hooks ran/);
    assert.equal(strict.stdout, "");
    assert.equal(git("rev-parse", "HEAD"), last);
    assertStatus(check("--from", "missing"), 0);
  });

  it("reports the new branch fallback and skipped root scan as JSON in strict mode", () => {
    const { base, check } = fixture();
    const from = "0".repeat(40);

    const result = check("--from", from, "--to", base, "--strict", "--json");

    assertStatus(result, 0);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      from,
      to: base,
      tipOnly: true,
      count: 1,
      rejected: [],
      prePush: { skipped: `${base} is a root commit, so no pre-push hook ran.` },
      unitWarning: null,
    });
  });

  it("reports both hook rejections in one JSON result", () => {
    const { base, commit, check } = fixture();
    commit("c.txt", "feat: leak a token");

    const result = check("--from", base, "--strict", "--json");

    assertStatus(result, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.tipOnly, false);
    assert.equal(report.count, 3);
    assert.equal(report.rejected.length, 1);
    assert.match(report.rejected[0], /wip\n +not feat/);
    assert.match(report.prePush.failure, /leaks found: 1/);
  });

  it("runs the pre-push hook over the range and reports both hooks' rejections", () => {
    const { base, commit, check } = fixture();
    const leak = commit("c.txt", "feat: leak a token");
    commit("c.txt", "feat: remove it");

    const rejected = check("--from", base);
    const accepted = check("--from", leak);

    assertStatus(rejected, 1);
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

  it("warns about a breaking commit that counts for several Release Units", () => {
    const { repo, git, last, commit, check } = fixture();
    const single = check("--from", last);
    const cliffRanForOneUnit = existsSync(join(repo, "..", "cliff.log"));
    writeFileSync(join(repo, "devkit.toml"), '[release]\npkl = "pkl"\n');
    mkdirSync(join(repo, "pkl"));
    commit("pkl/a.pkl", "feat(pkl)!: only the pkl unit");
    writeFileSync(join(repo, "pkl", "b.pkl"), "b\n");
    git("add", "pkl/b.pkl");
    commit("c.txt", "feat!: both units");

    const result = check("--from", last);

    assert.equal(single.status, 0, single.stderr);
    assert.equal(cliffRanForOneUnit, false);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! These breaking commits count for several Release Units, .*\n {2}\w+ feat!: both units \(npm, pkl\)$/m,
    );
    assert.doesNotMatch(result.stdout, /only the pkl unit/);
  });

  it("warns and passes when git-cliff fails", () => {
    const { repo, wip, check } = fixture();
    writeFileSync(join(repo, "devkit.toml"), '[release]\npkl = "pkl"\n');
    writeFileSync(join(repo, "cliff-fail"), "");

    const result = check("--from", wip);

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! No commit was checked for breaking more than one Release Unit:\n {2}git-cliff failed:\n.*no repository/,
    );
  });

  it("warns and passes when devkit.toml is invalid", () => {
    const { repo, wip, check } = fixture();
    writeFileSync(join(repo, "devkit.toml"), "[release]\npkl = 1\n");

    const result = check("--from", wip);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /! No commit was checked .*\n.*release\.pkl must be/);
  });

  it("warns and passes when hk.pkl has no pre-push hook", () => {
    const { repo, wip, check } = fixture();
    writeFileSync(join(repo, "no-pre-push"), "");

    const result = check("--from", wip);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /! hk\.pkl has no pre-push hook, so no secret scan ran/);
  });
});
