import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv, landFixture, standIn } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land", () => {
  it("lands checked commits by fast-forwarding main in its worktree", () => {
    const { main, feature, commit, land, head, git } = fixture();
    writeFileSync(join(feature, "devkit.toml"), '[land]\ncheck = "test -f b.txt"\n');
    git(feature, "add", "devkit.toml");
    git(feature, "commit", "--amend", "--no-edit");
    commit(main, "b.txt", "b\n");

    const result = land();

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /land 1 commit:\n {2}\w+ feat: change a\.txt/);
    assert.match(result.stdout, /\(1 new commit on main\)/);
    assert.doesNotMatch(result.stdout, /close/);
    assert.equal(head(main), head(feature));
  });

  it("refuses core.bare = true in the shared Git config of a checkout", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    git(main, "config", "core.bare", "true");

    const result = land("--", "touch ran");

    assertStatus(result, 1);
    assert.ok(
      result.stderr.includes(
        `is damaged, as by a git init that inherited a hook's GIT_DIR; repair it and run land again. main unchanged.\n  core.bare = true, though ${main} is a checkout: git config --file "${join(main, ".git", "config")}" core.bare false`,
      ),
      result.stderr,
    );
    assert.equal(git(main, "config", "--get", "core.bare"), "true");
    assert.equal(head(main), mainBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("refuses a core.worktree in the shared Git config, also of a removed worktree", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    const gone = join(main, "..", "gone");
    git(main, "worktree", "add", "-q", "-b", "gone", gone);
    git(main, "worktree", "remove", gone);
    git(main, "config", "core.worktree", gone);

    const result = land("--", "touch ran");

    assertStatus(result, 1);
    assert.ok(
      result.stderr.includes(
        `core.worktree = ${gone}, not the checkout ${main}: git config --file "${join(main, ".git", "config")}" --unset core.worktree`,
      ),
      result.stderr,
    );
    assert.equal(git(main, "config", "--get", "core.worktree"), gone);
    assert.equal(head(main), mainBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("refuses before the checks when changes in main's checkout overlap the branch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(feature, "b.txt", "b\n");
    mkdirSync(join(feature, "new"));
    commit(feature, "new/c.txt", "c\n");
    mkdirSync(join(feature, "dir"));
    commit(feature, "dir/d.txt", "d\n");
    writeFileSync(join(main, "a.txt"), "local\n");
    mkdirSync(join(main, "new"));
    writeFileSync(join(main, "new", "c.txt"), "untracked\n");
    // A file where the branch adds a directory.
    writeFileSync(join(main, "dir"), "untracked\n");
    const mainBefore = head(main);

    const result = land("--expect", "4", "--", "touch ran");

    assertStatus(result, 1);
    assert.ok(result.stderr.includes(`Local changes in ${main} overlap`), result.stderr);
    assert.match(result.stderr, /main unchanged\..*\n {2}a\.txt\n {2}dir\n {2}new\/c\.txt\n$/);
    assert.doesNotMatch(result.stdout, /→ check/);
    assert.equal(head(main), mainBefore);
    assert.equal(git(main, "status", "--porcelain", "-uall"), "M a.txt\n?? dir\n?? new/c.txt");
  });

  it("lands while main's checkout has changes the branch does not touch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "z.txt", "z\n");
    git(feature, "rebase", "-q", "main");
    const base = head(main);
    writeFileSync(join(main, "a.txt"), "base\n"); // Same contents, stale index timestamps.
    standIn(join(main, ".git", "hooks"), "post-merge", ['echo "$1" > ../merged']);
    writeFileSync(join(main, "z.txt"), "local\n");
    writeFileSync(join(main, "stray.txt"), "stray\n");

    const result = land("--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "rev-parse", "ORIG_HEAD"), base);
    assert.equal(readFileSync(join(main, "..", "merged"), "utf8"), "0\n");
    assert.equal(git(main, "status", "--porcelain"), "M z.txt\n?? stray.txt");
  });

  it("names the changes in main's checkout that block the fast-forward", () => {
    const { main, land, head } = fixture();
    const mainBefore = head(main);

    // The checkout becomes dirty only while the check runs.
    const result = land("--", `echo local > ${join(main, "a.txt")}`);

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /main did not fast-forward: local changes in .* block the merge; main unchanged\. .*\n {2}a\.txt\n$/,
    );
    assert.equal(head(main), mainBefore);
  });

  it("refuses to fast-forward a branch switched into main's checkout during the check", () => {
    const { main, git, land, head } = fixture();
    const before = head(main);

    const result = land("--", "git", "-C", main, "switch", "-c", "other");

    assertStatus(result, 1);
    assert.match(result.stderr, /no longer has main checked out; main unchanged/);
    assert.equal(git(main, "branch", "--show-current"), "other");
    assert.equal(head(main), before);
    assert.equal(git(main, "rev-parse", "main"), before);
    assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
  });

  // Insert a competing command at a Git boundary, without relying on timing.
  function interceptGit(main, lines) {
    const tools = join(main, "..", "tools");
    standIn(tools, "git", ['export PATH="${PATH#*:}"', ...lines, 'exec git "$@"']);
    return { PATH: `${tools}:${process.env.PATH}`, TARGET: realpathSync(main) };
  }

  for (const when of ["during preview", "during the check", "at the final Git transaction"]) {
    it(`refuses a move to another ancestor ${when}`, () => {
      const { main, feature, git, commit, land, head } = fixture();
      const original = head(main);
      commit(main, "b.txt", "b\n");
      git(feature, "rebase", "-q", "main");
      const tip = head(feature);
      const env = interceptGit(main, [
        when === "during preview"
          ? 'if test "$1" = merge-base; then'
          : 'if test "$1" = update-ref && test "$PWD" = "$TARGET"; then',
        `  git -C "$TARGET" reset -q --hard ${original} || exit 1`,
        "fi",
      ]);
      const result =
        when === "during the check"
          ? land("--no-rebase", "--", "git", "-C", main, "reset", "--hard", original)
          : land(
              { env },
              "--no-rebase",
              ...(when === "during preview" ? ["--dry-run"] : []),
              "--",
              "true",
            );

      assertStatus(result, 1);
      assert.match(result.stderr, /main moved/);
      assert.equal(head(main), original);
      assert.equal(head(feature), tip);
      assert.equal(git(main, "status", "--porcelain"), "");
    });
  }

  it("reports a missing local main without changing either checkout", () => {
    const { main, feature, git, land, head } = fixture();
    git(main, "branch", "-m", "other");
    const base = head(main);
    const tip = head(feature);
    const result = land("--no-rebase", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Restore and check out main/);
    assert.equal(head(main), base);
    assert.equal(head(feature), tip);
  });

  it("does not bypass Git's merge signature policy", () => {
    const { main, git, land, head } = fixture();
    const base = head(main);
    git(main, "config", "merge.verifySignatures", "true");
    const result = land("--no-rebase", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /merge.verifySignatures/);
    assert.equal(head(main), base);
    assert.equal(git(main, "status", "--porcelain"), "");
  });

  it("preserves an unfinished merge started during verification", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const base = head(main);
    git(main, "switch", "-c", "side");
    commit(main, "side.txt", "side\n");
    const side = head(main);
    git(main, "switch", "main");
    const tip = head(feature);
    const result = land(
      "--no-rebase",
      "--",
      "git",
      "-C",
      main,
      "merge",
      "--no-ff",
      "--no-commit",
      "side",
    );
    assertStatus(result, 1);
    assert.match(result.stderr, /MERGE_HEAD/);
    assert.equal(head(main), base);
    assert.equal(head(feature), tip);
    assert.equal(git(main, "rev-parse", "MERGE_HEAD"), side);
    assert.equal(git(main, "status", "--porcelain"), "A  side.txt");
    assert.equal(readFileSync(join(main, "side.txt"), "utf8"), "side\n");
  });

  it("refuses a non-descendant left by the pre-commit step", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const base = head(main);
    const other = git(main, "commit-tree", "HEAD^{tree}", "-m", "feat: unrelated");
    commit(feature, "hk.pkl", "// hooks\n");
    const tools = join(main, "..", "tools");
    standIn(tools, "mise", [`case "$*" in *pre-commit*) git reset --hard ${other} ;; esac`]);
    const env = { PATH: `${tools}:${process.env.PATH}` };
    const result = land({ env }, "--no-rebase", "--expect", "2", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Checked commit does not contain main/);
    assert.equal(head(main), base);
    assert.equal(git(main, "status", "--porcelain"), "");
    assert.equal(head(feature), other);
  });

  for (const [failure, command, message] of [
    ["lock failure", "exit 1", /Could not lock main/],
    ["checkout switch", "git switch -q -c other", /Restore the main checkout/],
    [
      "lost confirmation",
      "read -r start; read -r ref; read -r orig; read -r prepare; printf 'prepare: ok\\n'; read -r commit; exit 1",
      /Could not confirm/,
    ],
  ]) {
    it(`reports a transaction ${failure} without running post-merge`, () => {
      const { main, feature, git, land, head } = fixture();
      const base = head(main);
      const tip = head(feature);
      standIn(join(main, ".git", "hooks"), "post-merge", ["touch ../merged"]);
      const env = interceptGit(main, [
        'if test "$1" = update-ref && test "$PWD" = "$TARGET"; then',
        `  ${command}`,
        "fi",
      ]);
      const result = land({ env }, "--no-rebase", "--", "true");
      assertStatus(result, 1);
      assert.match(result.stderr, message);
      assert.equal(git(main, "rev-parse", "main"), base);
      assert.equal(head(feature), tip);
      assert.equal(
        git(main, "status", "--porcelain"),
        failure === "lost confirmation" ? "M  a.txt" : "",
      );
      assert.equal(existsSync(join(main, "..", "merged")), false);
    });
  }

  it("prompts for an outcome comment before closing each issue and listing the issues it blocks", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\nremove-labels = ['claimed']\n", "fix: x\n\nCloses #8");
    commit(feature, "b.txt", "b\n", "feat: b\n\nFixes: other/lib#9, refs #10");

    const result = land("--expect", "3", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
    assert.match(
      result.stdout,
      /→ landed commits close #8, other\/lib#9; comment on each issue with the outcome and its impact, then close it:\n {2}gh issue close 8 && gh issue edit 8 --remove-label claimed\n {2}gh issue close 9 -R other\/lib && gh issue edit 9 -R other\/lib --remove-label claimed\n→ list the open issues they block; .+ once the user agrees:\n {2}gh issue view 8 --json blocking --jq '[^\n]+'\n {2}gh issue view 9 -R other\/lib --json blocking --jq '[^\n]+'\nTotal: /,
    );
  });

  it("refuses an empty branch, a wrong --expect, and untracked files", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);

    const expect = land("--expect", "2", "--", "true");
    assertStatus(expect, 1);
    assert.match(expect.stderr, /Expected 2 commits, found 1; main unchanged/);

    const timeout = land("--timeout", "0", "--", "true");
    assertStatus(timeout, 1);
    assert.match(timeout.stderr, /--timeout needs a positive number of minutes/);

    const retries = land("--retries", "two", "--", "true");
    assertStatus(retries, 1);
    assert.match(retries.stderr, /--retries needs a number of 0 or more/);

    writeFileSync(join(feature, "stray.txt"), "stray\n");
    const untracked = land("--", "true");
    assertStatus(untracked, 1);
    assert.match(
      untracked.stderr,
      /uncommitted or untracked files before landing; .*\n {2}\?\? stray\.txt {2}\(modified less than 1 min ago\)\n/,
    );
    rmSync(join(feature, "stray.txt"));

    // The setting hides untracked files from a plain `git status --porcelain`.
    git(feature, "config", "status.showUntrackedFiles", "no");
    mkdirSync(join(feature, "docs"));
    writeFileSync(join(feature, "docs", "scan.pdf"), "pdf\n");
    const hidden = land("--", "true");
    assertStatus(hidden, 1);
    assert.match(hidden.stderr, /\n {2}\?\? docs\/ {2}\(modified less than 1 min ago\)\n/);
    rmSync(join(feature, "docs"), { recursive: true });

    git(feature, "reset", "-q", "--hard", "main");
    const empty = land("--", "true");
    assertStatus(empty, 1);
    assert.match(empty.stderr, /feature has no commits ahead of main/);
    assert.equal(head(main), mainBefore);
  });

  it("--dry-run checks local preconditions without hooks, checks, locking or rebase", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    commit(feature, "hk.pkl", "// hooks\n");
    commit(feature, "devkit.toml", '[land]\ncheck = "touch checked"\neach = "touch each"\n');
    const base = head(main);
    const tip = head(feature);
    const bin = join(main, "..", "bin");
    const trace = join(main, "..", "trace");
    standIn(bin, "mise", ['touch "$TRACE"']);
    git(main, "config", "hook.trace.event", "commit-msg");
    git(main, "config", "hook.trace.command", 'touch "$TRACE"');
    const env = { PATH: `${bin}:${process.env.PATH}`, TRACE: trace };
    const lock = join(main, ".git", "devkit-land.lock");
    writeFileSync(lock, "invalid");

    const preview = land({ env }, "--dry-run");
    assertStatus(preview, 0);
    assert.match(preview.stdout, /dry-run 3 commits:/);
    assert.match(preview.stdout, /check \(will not run\): touch checked/);
    assert.match(preview.stdout, /would rebase feature onto main with --each "touch each"/);

    const mixed = land({ env }, "--dry-run", "--plan");
    assertStatus(mixed, 1);
    assert.match(mixed.stderr, /either --plan or --dry-run/);
    writeFileSync(join(main, "a.txt"), "local");
    const blocked = land({ env }, "--dry-run");
    assertStatus(blocked, 1);
    assert.match(blocked.stderr, /overlap files the branch changes/);
    assert.equal(readFileSync(join(main, "a.txt"), "utf8"), "local");
    assert.equal(readFileSync(lock, "utf8"), "invalid");
    assert.equal(existsSync(trace), false);
    assert.equal(git(feature, "status", "--porcelain"), "");
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);
  });

  it("refuses to land main itself", () => {
    const { main } = fixture();
    const result = devkit(main, isolatedEnv(), "land", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Run land on a worktree branch other than main, not main/);
  });
});
