import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  landEvents as events,
  landFixture,
  reversalLines as lines,
} from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land revert", () => {
  it("refuses a branch that reverts a commit on main unless --allow-undo is given", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "big.txt", `${lines}\n`);
    // A squash onto the old base: the branch tree lacks big.txt, so after the
    // rebase it deletes what main added.
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "-q", "big.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /reverts most of these commits on main/);
    assert.match(refused.stderr, /feat: change big\.txt/);
    assert.equal(head(main), mainBefore);

    const allowed = land("--allow-undo", "--", "true");
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("does not preview main-only additions as reversals on a behind branch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    writeFileSync(join(feature, "a.txt"), "base\nfeature\n");
    git(feature, "commit", "-q", "-a", "--amend", "--no-edit");
    commit(main, "main-only.txt", `${lines}\n`);
    const before = head(feature);
    const preview = land("--dry-run", "--", "true");
    assertStatus(preview, 0);
    assert.doesNotMatch(preview.stdout, /main-only\.txt/);
    assert.match(preview.stdout, /A rebase may change/);
    const json = land("--dry-run", "--json", "--", "true");
    assertStatus(json, 0);
    const warning = JSON.parse(json.stdout).warnings.find((w) => w.code === "revert-preview");
    assert.equal(warning.behind, true);
    assert.deepEqual(warning.reverts, []);
    assert.equal(head(feature), before);
  });

  it("approves only the named reversals and still reports unrelated small ones", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "first.txt", `${lines}\n`);
    const first = head(main);
    commit(main, "second.txt", `${lines}\n`);
    const second = head(main);
    commit(main, "small.txt", "small fix\n");
    const before = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "first.txt", "second.txt", "small.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const approve = "--allow-undo-commit";
    const short = git(main, "rev-parse", "--short=4", first);
    const refused = land(approve, short, "--", "true");
    assertStatus(refused, 1);
    assert.ok(refused.stderr.includes(`${second.slice(0, 9)} feat: change second.txt`));
    assert.ok(refused.stderr.includes(`${approve} ${second}`));
    assert.doesNotMatch(refused.stderr, /feat: change first\.txt/);
    assert.match(refused.stdout, /feat: change small\.txt/);
    assert.equal(head(main), before);

    const allowed = land(approve, short, approve, second, "--", "true");
    assertStatus(allowed, 0);
    assert.ok(allowed.stdout.includes(`${before.slice(0, 9)} feat: change small.txt`));
    assert.equal(head(main), head(feature));
  });

  it("requires a fresh approval when main deletes the same lines again during the check", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "revert", "--no-edit", "HEAD");
    const approved = head(main);
    git(feature, "rebase", "-q", "main");
    // Keep the feature edit in the patch so rebase cannot skip it as a cherry-pick.
    writeFileSync(join(feature, "old.txt"), `${lines}\n`);
    git(feature, "add", "old.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const run = land(
      "--allow-undo-commit",
      approved,
      "--",
      `cd "${main}" && git revert --no-edit HEAD && git revert --no-edit HEAD`,
    );
    assertStatus(run, 1);
    assert.match(run.stdout, /retry 1 of 1/);
    assert.equal(git(main, "rev-parse", "HEAD~2"), approved);
    assert.ok(run.stderr.includes(`--allow-undo-commit ${head(main)}`));
    assert.equal(existsSync(join(main, "old.txt")), false);
  });

  it("excludes generated files from both sides of the revert guard only", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const lock = "infra/.terraform.lock.hcl";
    const version = (n) => {
      const hashes = Array.from({ length: 27 }, (_, i) => `  "zh:${n}-${i}",`);
      return [`version = "1.0.${n}"`, "hashes = [", ...hashes, "]", ""].join("\n");
    };
    mkdirSync(join(main, "infra"));
    commit(main, lock, version(0));
    commit(main, "code.txt", `${lines}\n`);
    git(main, "rm", "code.txt");
    commit(main, lock, version(1), "feat: upgrade provider and remove code");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    commit(feature, lock, version(2));

    const unfiltered = land("--expect", "2", "--", "true");
    assertStatus(unfiltered, 1);
    assert.match(unfiltered.stderr, /upgrade provider and remove code/);
    assert.equal(head(main), mainBefore);

    writeFileSync(join(feature, "code.txt"), `${lines}\n`);
    git(feature, "add", "code.txt");
    commit(feature, "devkit.toml", '[land]\nrevert-exclude = ["**/.terraform.lock.hcl"]\n');
    const preview = land("--dry-run", "--expect", "3", "--", "true");
    assertStatus(preview, 0);
    assert.match(
      preview.stdout,
      /Revert preview[\s\S]*12\/12 countable lines reversed\n {4}code\.txt/,
    );
    assert.doesNotMatch(preview.stdout.split("Revert preview").at(-1), /\.terraform\.lock\.hcl/);
    const refused = land("--expect", "3", "--", "true");
    assertStatus(refused, 1);
    assert.match(refused.stderr, /12\/12 countable lines reversed\n {4}code\.txt/);
    assert.equal(head(main), mainBefore);

    git(feature, "rm", "code.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const allowed = land("--expect", "3", "--", "true");
    assertStatus(allowed, 0);
    assert.equal(readFileSync(join(main, lock), "utf8"), version(2));
  });

  it("lists only files contributing to a partial reversal after moves", () => {
    const { main, feature, git, commit, land, head } = fixture();
    writeFileSync(join(main, "first.txt"), `${lines}\n`);
    writeFileSync(join(main, "second.txt"), "another line\n");
    writeFileSync(join(main, "moved.txt"), "moved line\n");
    git(main, "add", ".");
    commit(main, "kept.txt", "kept line\n", "feat: add examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "first.txt", "second.txt");
    git(feature, "mv", "moved.txt", "elsewhere.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.ok(refused.stderr.includes(`${mainBefore.slice(0, 9)} feat: add examples`));
    assert.match(
      refused.stderr,
      /13\/15 countable lines reversed\n {4}first\.txt\n {4}second\.txt\n/,
    );
    assert.doesNotMatch(refused.stderr, /(?:kept|moved|elsewhere)\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("rounds shared moves only for the reported reversal counts", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "other.txt", "shared\nshared\n");
    commit(main, "big.txt", `${lines}\nshared\n`);
    const before = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "big.txt", "other.txt");
    commit(feature, "moved.txt", "shared\n");
    const run = land("--json", "--expect", "2", "--", "true");
    const { result } = events(run, "failed", false);
    assert.deepEqual(result.reverts, [
      {
        commit: before,
        files: ["big.txt"],
        omittedFiles: 0,
        total: { undone: 12.67, lines: 13 },
      },
    ]);
    assert.equal(head(main), before);
  });

  it("explains a one-sided refusal and limits its file list", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "rm", "old.txt");
    for (let i = 10; i < 32; i++) writeFileSync(join(main, `${i}.txt`), `example ${i}\n`);
    git(main, "add", ".");
    git(main, "commit", "-qm", "feat: replace examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "[123]?.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(
      refused.stderr,
      /22\/34 countable lines reversed\n {4}22\/22 added lines reversed/,
    );
    assert.match(refused.stderr, /29\.txt\n {4}… and 2 more/);
    assert.doesNotMatch(refused.stderr, /(?:30|31|old)\.txt/);
    for (const format of ["--json", "--jsonl"]) {
      const run = land(format, "--compact", "--", "true");
      const { result } = events(run, "failed", format === "--jsonl");
      assert.equal(result.code, "revert-guard");
      assert.match(result.message, /git merge-base HEAD main.*--allow-undo/);
      assert.doesNotMatch(run.stdout, /replace examples/);
      assert.deepEqual(result.reverts, [
        {
          commit: mainBefore,
          files: Array.from({ length: 20 }, (_, i) => `${i + 10}.txt`),
          omittedFiles: 2,
          total: { undone: 22, lines: 34 },
          side: { name: "added", undone: 22, lines: 22 },
        },
      ]);
    }
    assert.equal(head(main), mainBefore);
  });

  it("explains a refusal triggered only by restored deletions", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "rm", "old.txt");
    commit(main, "new.txt", "one\ntwo\nthree\nfour\n", "feat: replace old examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    commit(feature, "old.txt", `${lines}\n`);

    const refused = land("--expect", "2", "--", "true");

    assertStatus(refused, 1);
    assert.match(
      refused.stderr,
      /12\/16 countable lines reversed\n {4}12\/12 deleted lines reversed/,
    );
    assert.equal(head(main), mainBefore);
  });

  it("refuses a branch amended onto a moved main that brings back a file main deleted", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    git(main, "rm", "-q", "old.txt");
    git(main, "commit", "-q", "--no-verify", "-m", "refactor: remove old.txt");
    commit(main, "tip.txt", "tip\n");
    // The stale tree still has old.txt; the amend replaces main's tip commit.
    git(feature, "reset", "-q", "--soft", "main");
    git(feature, "commit", "-q", "--no-verify", "--amend", "-m", "feat: change a.txt");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /reverts most of these commits on main/);
    assert.match(refused.stderr, /refactor: remove old\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("refuses a branch that moves back a file main renamed", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "x.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    git(main, "mv", "x.txt", "y.txt");
    git(main, "commit", "-q", "--no-verify", "-m", "refactor: rename x.txt to y.txt");
    // A squash onto the moved main: Git's rename detection shows y.txt => x.txt
    // without changed lines, so the guard must compare without it.
    git(feature, "reset", "-q", "--soft", "main");
    git(feature, "commit", "-q", "--no-verify", "-m", "feat: change a.txt");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /refactor: rename x\.txt to y\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("names a small commit on main that the branch reverts completely and still lands", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "chart.txt", "show the whole chart\n", "fix: show the whole chart");
    git(feature, "rebase", "-q", "main");
    commit(feature, "chart.txt", "", "feat: crop the chart");

    const result = land("--expect", "2", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! The branch reverses all lines of these recent commits on main;.*\n {2}\w{9} fix: show the whole chart\n {4}chart\.txt\n/,
    );
    assert.equal(head(main), head(feature));
  });

  it("lands a branch that moves content main added recently", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "rules.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    // As in issue #5: the rules move into a shared file, the old file stays.
    commit(feature, "rules.txt", "extends shared.txt\n");
    commit(feature, "shared.txt", `${lines}\n`, "refactor: move the rules to shared.txt");

    const result = land("--expect", "3", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
  });
});
