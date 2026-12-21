import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv, landEvents, landFixture, standIn } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land rebase", () => {
  it("rebases and checks again when main moves during the check, then lands", () => {
    const { main, feature, git, land, head } = fixture();
    const marker = join(main, "..", "moved");

    // Only the first check moves main.
    const moveOnce = `test -e ${marker} || { touch ${marker} && echo b > ${join(main, "b.txt")} && git -C ${main} add b.txt && git -C ${main} commit -q --no-verify -m 'feat: b'; }`;
    const result = land(
      "--",
      `echo '{"name":"test","durationMs":1,"reused":false}' >> "$DEVKIT_LAND_METRICS_FILE"
      printf '{"reservation":"r%s","round":%s,"phase":"check","startMs":%s00,"waitMs":10}\\n' "$DEVKIT_LAND_ROUND" "$DEVKIT_LAND_ROUND" "$DEVKIT_LAND_ROUND" >> "$DEVKIT_LAND_CAPACITY_FILE"
      ${moveOnce}`,
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /→ main moved during the check; these commits arrived:\n {2}\w+ feat: b\n→ retry 1 of 1: rebase and check again\n→ rebase feature onto main \(1 new commit on main\)/,
    );
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "log", "--format=%s", "-2"), "feat: change a.txt\nfeat: b");
    const report = land("stats");
    const entry = JSON.parse(readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8"));
    assert.deepEqual(
      entry.metrics.map((m) => m.round),
      [1, 2],
    );
    assert.deepEqual(
      entry.capacity.map((w) => w.round),
      [1, 2],
    );
    assert.match(result.stdout, /Capacity wait: 0\.020s/);
    assert.match(report.stdout, /Capacity wait: n=1, mean 0\.020s/);
    assert.match(report.stdout, /Main moved during 1 attempt/);
    assert.match(report.stdout, /landed: n=1/);
    assert.match(report.stdout, /Check \(override\): n=2/);
  });

  it("stops when main still moves after the last retry and names the commits that arrived", () => {
    const { main, feature, git, land, head } = fixture();

    const moveAlways = `git -C ${main} commit -q --no-verify --allow-empty -m 'chore: moved'`;
    const once = land("--retries", "0", "--", moveAlways);
    assertStatus(once, 1);
    assert.match(
      once.stderr,
      /main did not fast-forward: main moved during the check; these commits arrived:\n {2}\w+ chore: moved\nThe checked commit lacks them, so this branch is not landed\. Run land again\.\n$/,
    );
    assert.doesNotMatch(once.stdout, /retry/);

    const twice = land("--", moveAlways);
    assertStatus(twice, 1);
    assert.match(twice.stdout, /retry 1 of 1/);
    assert.match(twice.stderr, /not landed after 1 retry\. Run land again/);
    assert.equal(
      git(main, "log", "--format=%s", "-4"),
      "chore: moved\nchore: moved\nchore: moved\nfeat: change a.txt",
    );
    assert.notEqual(head(main), head(feature));
  });

  it("refuses a stale branch before running checks or rewriting it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    const base = head(main);
    const tip = head(feature);
    const result = land("--no-rebase", "--", "touch ran");

    assertStatus(result, 1);
    assert.match(result.stderr, /git rebase main.*rerun verification/);
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);
  });

  it("keeps merge commits and reports a moving base even on a failed check", () => {
    const { main, feature, git, land, head } = fixture();
    const base = head(main);
    const side = git(feature, "commit-tree", "main^{tree}", "-p", base, "-m", "feat: side");
    git(feature, "merge", "--no-ff", "-m", "feat: merge side", side);
    const tip = head(feature);
    const each = land("--no-rebase", "--expect", "3", "--each", "true", "--", "true");
    assertStatus(each, 1);
    assert.match(each.stderr, /cannot run --each/);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);

    const result = land(
      "--no-rebase",
      "--expect",
      "3",
      "--",
      `git -C "${main}" commit --allow-empty -m 'feat: moved' && exit 7`,
    );
    assertStatus(result, 1);
    assert.notEqual(head(main), base);
    assert.ok(result.stderr.includes(base));
    assert.ok(result.stderr.includes(head(main)));
    assert.match(result.stderr, /Check failed .*7/);
    assert.doesNotMatch(result.stderr, /main unchanged/);
    assert.equal(head(feature), tip);
  });

  function rewrittenMain() {
    const repo = fixture();
    const { main, feature, git, commit } = repo;
    commit(feature, "b.txt", "b\n", "feat: add b");
    commit(main, "c.txt", "c\n");
    git(main, "cherry-pick", "feature~1", "feature");
    commit(feature, "d.txt", "d\n", "feat: add d");
    return repo;
  }

  it("previews two skips without moving refs and lands only the new patch", () => {
    const { main, feature, git, land, head } = rewrittenMain();
    const before = git(main, "show-ref");
    const start = head(main);
    const preview = land("--dry-run", "--expect", "1", "--", "false");
    assertStatus(preview, 0);
    assert.match(
      preview.stdout,
      /skip 2 commits already on main:\n {2}\w+ feat: change a.txt\n {2}\w+ feat: add b\n→ dry-run 1 commit:\n {2}\w+ feat: add d/,
    );
    assert.equal(git(main, "show-ref"), before);

    const result = land("--expect", "1", "--", "true");
    assertStatus(result, 0);
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "log", "--format=%s", `${start}..HEAD`), "feat: add d");
  });

  for (const reason of [
    "no-rebase",
    "extra commit",
    "different patch",
    "whitespace",
    "duplicate",
  ]) {
    it(`refuses to reconcile a rewritten main: ${reason}`, () => {
      const { main, feature, git, commit, land } = rewrittenMain();
      if (reason === "extra commit") commit(feature, "extra", "extra");
      if (reason === "different patch" || reason === "whitespace") {
        git(main, "reset", "--hard", "HEAD^");
        commit(main, "b.txt", reason === "whitespace" ? " b\n" : "different\n");
      }
      if (reason === "duplicate") {
        git(main, "revert", "--no-edit", "HEAD");
        git(main, "cherry-pick", "feature~1");
      }
      const before = git(main, "show-ref");
      const result = land(
        ...(reason === "no-rebase" ? ["--no-rebase"] : []),
        "--expect",
        "1",
        "--",
        "true",
      );
      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /Expected 1 commit, found \d; main unchanged.*under other hashes/s,
      );
      assert.equal(git(main, "show-ref"), before);
    });
  }

  for (const each of [
    "git reset --hard HEAD^",
    "echo changed > d.txt && git commit -am changed --amend",
  ]) {
    it(`checks the replay before running checks after: ${each}`, () => {
      const { main, feature, land, head } = rewrittenMain();
      const before = head(main);
      const result = land("--each", each, "--", "touch ran");
      assertStatus(result, 1);
      assert.match(result.stderr, /Rebase did not preserve/);
      assert.equal(head(main), before);
      assert.equal(existsSync(join(feature, "ran")), false);
    });
  }

  for (const [hook, target, reason] of [
    ["pre-push", "main", /main was rewritten again/],
    ["pre-push", "feature", /HEAD moved before rebase/],
    ["pre-commit", "feature", /HEAD moved during pre-commit/],
  ]) {
    it(`refuses a move of ${target} by ${hook} during reconciliation`, () => {
      const { main, feature, commit, land, head, git } = rewrittenMain();
      commit(feature, "hk.pkl", "// hooks\n");
      const base = head(main);
      const tip = head(feature);
      const moved = git(main, "rev-parse", "HEAD^");
      const tools = join(main, "..", "tools");
      standIn(tools, "mise", [
        `case "$*" in *${hook}*) git -C "${target === "main" ? main : feature}" reset --hard ${moved} ;; esac`,
      ]);
      const env = { PATH: `${tools}:${process.env.PATH}` };
      const result = land({ env }, "--expect", "2", "--", "touch ran");
      assertStatus(result, 1);
      assert.match(result.stderr, reason);
      assert.equal(head(main), target === "main" ? moved : base);
      assert.equal(head(feature), target === "feature" ? moved : tip);
      assert.equal(existsSync(join(feature, "ran")), false);
    });
  }

  it("names the manual rebase needed for signature verification with predicted skips", () => {
    const { main, git, land } = rewrittenMain();
    git(main, "config", "merge.verifySignatures", "true");
    const refs = git(main, "show-ref");
    const result = land("--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /merge.verifySignatures.*Rebase manually/);
    assert.equal(git(main, "show-ref"), refs);
  });

  it("reports a move by a failed check after skipping copies", () => {
    const { main, git, land, head } = rewrittenMain();
    const base = head(main);
    const result = land("--", `git -C "${main}" commit --allow-empty -m 'feat: moved' && exit 7`);
    assertStatus(result, 1);
    assert.match(result.stderr, /main moved.*expected.*found/);
    assert.match(result.stderr, /Check failed .*7/);
    assert.doesNotMatch(result.stderr, /main unchanged/);
    assert.equal(git(main, "rev-parse", "HEAD^"), base);
    assert.notEqual(head(main), base);
  });

  it("checks the preserved patch again on an advanced main", () => {
    const { main, feature, git, land, head } = rewrittenMain();
    const result = land(
      "--",
      `git rev-parse HEAD >> ../checks && { test -f ../moved || { touch ../moved && git -C "${main}" commit --allow-empty -m 'feat: moved'; }; }`,
    );
    assertStatus(result, 0);
    const checks = readFileSync(join(main, "..", "checks"), "utf8")
      .trim()
      .split("\n");
    assert.equal(checks.length, 2);
    assert.notEqual(checks[0], checks[1]);
    assert.equal(checks[1], head(main));
    assert.equal(head(feature), head(main));
    assert.equal(git(main, "log", "--format=%s", "-2"), "feat: add d\nfeat: moved");
  });

  it("rejects a retry that loses the intended patch when main advances", () => {
    const { main, git, land, head } = rewrittenMain();
    const start = head(main);
    const result = land(
      "--",
      `git -C "${main}" cherry-pick feature && git -C "${main}" rev-parse HEAD > ../advanced`,
    );
    assertStatus(result, 1);
    assert.match(result.stdout, /retry 1 of 1/);
    assert.match(result.stderr, /Rebase did not preserve/);
    assert.notEqual(head(main), start);
    assert.equal(head(main), readFileSync(join(main, "..", "advanced"), "utf8").trim());
    assert.equal(git(main, "rev-list", "--count", `${start}..HEAD`), "1");
  });

  it("aborts on a signing failure without running checks or changing either branch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "other.txt", "other\n");
    const refs = git(main, "show-ref");
    const before = head(feature);
    const tools = join(main, "..", "tools");
    standIn(tools, "signer", ['echo "1Password: failed to fill whole buffer" >&2', "exit 1"]);
    git(main, "config", "user.signingkey", "test-key");
    git(main, "config", "commit.gpgsign", "true");
    git(main, "config", "gpg.format", "ssh");
    git(main, "config", "gpg.ssh.program", join(tools, "signer"));

    const text = land({ env: { LC_ALL: "de_DE.UTF-8" } }, "--", "touch ran");
    assertStatus(text, 1);
    assert.match(text.stderr, /1Password: failed to fill whole buffer/);
    assert.match(text.stderr, /Commit signing failed/);
    assert.match(text.stderr, /No rebase is pending.*signing agent/);
    standIn(tools, "signer", ['echo "Signing failed: agent refused operation" >&2', "exit 1"]);
    for (const format of ["--json", "--jsonl"]) {
      if (format === "--jsonl") {
        git(main, "config", "gpg.format", "openpgp");
        git(main, "config", "gpg.program", join(tools, "signer"));
      }
      const run = land(format, "--each", "touch ran", "--", "touch ran");
      const { result } = landEvents(run, "failed", format === "--jsonl");
      assert.equal(result.phase, "rebase");
      assert.equal(result.code, "signing-failed");
      assert.match(
        result.message,
        /Land did not update main.*branch restored.*signing agent.*approve/i,
      );
      assert.doesNotMatch(result.message, /conflict|1Password/);
    }
    assert.equal(git(main, "show-ref"), refs);
    assert.equal(head(feature), before);
    assert.equal(git(feature, "branch", "--show-current"), "feature");
    assert.equal(git(feature, "status", "--porcelain"), "");
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(git(feature, "config", "commit.gpgsign"), "true");
  });

  it("does not mistake signing diagnostics from a failed --each for a failed replay", () => {
    const { main, feature, git, land } = fixture();
    const refs = git(main, "show-ref");
    const each =
      "echo 'error: gpg failed to sign the data'; echo 'error: failed to write commit object'";
    for (const stop of ["exit 1", "echo dirty >> a.txt"]) {
      const run = land(
        { env: { LC_ALL: "de_DE.UTF-8" } },
        "--each",
        `echo "locale=$LC_ALL"; ${each}; ${stop}`,
        "--",
        "true",
      );
      assertStatus(run, 1);
      assert.match(run.stderr, /locale=de_DE.UTF-8\n/);
      assert.match(run.stderr, /Fix the failing check and run land again/);
    }
    assert.equal(git(main, "show-ref"), refs);
    assert.equal(git(feature, "branch", "--show-current"), "feature");
  });

  it("aborts a conflicting rebase, names the files, and leaves both branches unchanged", () => {
    const { main, feature, git, commit, head } = fixture();
    git(main, "config", "diff.relative", "true");
    const sub = join(feature, "sub");
    mkdirSync(sub);
    commit(main, "a.txt", "main\n");
    const before = head(feature);
    const mainBefore = head(main);

    const result = devkit(sub, isolatedEnv(), "land", "--each", "true", "--", "true");

    assertStatus(result, 1);
    assert.equal(head(main), mainBefore);
    assert.match(result.stderr, /Rebase onto main aborted/);
    assert.match(result.stderr, /conflicts in:\n {2}a\.txt/);
    assert.match(result.stderr, /Rebase onto main by hand, resolve them, and run land again\.\s*$/);
    assert.equal(head(feature), before);
    assert.equal(git(feature, "status", "--porcelain"), "");
  });

  it("keeps the check failure when git cannot abort the rebase", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    const before = head(feature);
    const each = 'touch "$(git rev-parse --git-path index.lock)"; echo broken; exit 1';

    const result = land("--each", each, "--", "true");

    assertStatus(result, 1);
    assert.match(result.stderr, /\nbroken\n/);
    assert.match(result.stderr, /git rebase --abort failed:/);
    assert.match(result.stderr, /Could not abort the rebase\. Run git status/);
    assert.doesNotMatch(result.stderr, /No rebase is pending/);
    assert.equal(head(main), mainBefore);
    assert.equal(git(feature, "rev-parse", "feature"), before);
  });
});
