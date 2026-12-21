import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv, landFixture, standIn } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land worktree", () => {
  /**
   * A fixture whose `devkit.toml` allows the local-only files `settings.json`
   * (tracked) and `.local/*.json`, with a local change to each, and a commit on
   * main that the branch lacks, so land rebases.
   */
  function localOnlyFixture() {
    const repo = fixture();
    const { main, feature, git, commit } = repo;
    commit(main, "devkit.toml", "[land]\nallow-dirty = ['settings.json', '.local/*.json']\n");
    commit(main, "settings.json", "shared\n");
    git(feature, "rebase", "-q", "main");
    commit(main, "b.txt", "b\n");
    writeFileSync(join(feature, "settings.json"), "mine\n");
    mkdirSync(join(feature, ".local"));
    writeFileSync(join(feature, ".local", "profile.json"), "{}\n");
    return repo;
  }

  for (const localOnly of [true, false]) {
    const conflict = localOnly ? "a local-only file" : "local changes in main";
    it(
      `refuses before rebasing from a subdirectory with diff.relative and a conflict with ${conflict}`,
      { timeout: 15_000 },
      () => {
        const { main, feature, git, commit, head } = localOnlyFixture();
        git(main, "config", "diff.relative", "true");
        const sub = join(feature, "sub");
        mkdirSync(sub);
        if (localOnly) {
          commit(main, "settings.json", "incoming\n");
        } else {
          // The first diff path must retain its leading space.
          commit(feature, " leading.txt", "branch\n", "feat: add file");
          writeFileSync(join(main, " leading.txt"), "local\n");
        }
        const mainBefore = head(main);
        const featureBefore = head(feature);

        const expected = localOnly ? "1" : "2";
        const result = devkit(sub, isolatedEnv(), "land", "--expect", expected, "--", "touch ran");

        assertStatus(result, 1);
        assert.match(
          result.stderr,
          localOnly ? /rebase cannot keep them/ : /overlap files the branch changes/,
        );
        assert.doesNotMatch(result.stdout, /→ rebase|→ check/);
        assert.equal(head(main), mainBefore);
        assert.equal(head(feature), featureBefore);
        assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
        if (!localOnly) assert.equal(readFileSync(join(main, " leading.txt"), "utf8"), "local\n");
      },
    );
  }

  it("distinguishes same-named files in different directories with diff.relative", () => {
    const { main, feature, git, commit, head } = fixture();
    git(main, "config", "diff.relative", "true");
    const sub = join(feature, "sub");
    mkdirSync(sub);
    commit(feature, "sub/file.txt", "branch\n");
    writeFileSync(join(main, "file.txt"), "local\n");

    const result = devkit(sub, isolatedEnv(), "land", "--expect", "2", "--", "true");

    assertStatus(result, 0);
    assert.equal(head(main), head(feature));
    assert.equal(readFileSync(join(main, "file.txt"), "utf8"), "local\n");
    assert.equal(readFileSync(join(main, "sub/file.txt"), "utf8"), "branch\n");
  });

  it("lands with the local-only files of land.allow-dirty and keeps them in place", () => {
    const { main, feature, git, land, head } = localOnlyFixture();

    const result = land("--", "test -f b.txt && grep -q mine settings.json");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /keep local-only files of land\.allow-dirty out of the landing:\n {2} M settings\.json\n {2}\?\? \.local\/profile\.json {2}\(modified less than 1 min ago\)\n/,
    );
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "show", "HEAD:settings.json"), "shared");
    assert.equal(git(main, "ls-files", ".local"), "");
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(existsSync(join(feature, ".local", "profile.json")), true);
    assert.equal(git(feature, "stash", "list"), "");
  });

  it("keeps the local-only files in place when the rebase or the check fails", () => {
    const { main, feature, git, land, head } = localOnlyFixture();
    const mainBefore = head(main);

    // A failing --each aborts the rebase, which applies the autostash again.
    const rebase = land("--each", "false", "--", "true");
    assertStatus(rebase, 1);
    assert.match(
      rebase.stderr,
      /Rebase onto main aborted; Land did not update main, branch restored/,
    );
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");

    const result = land("--", "false");

    assertStatus(result, 1);
    assert.match(result.stderr, /Check failed \(exit 1\); main unchanged/);
    assert.equal(head(main), mainBefore);
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(git(feature, "stash", "list"), "");
  });

  it("refuses other changes, staged local-only files, and a rebase that changes them", () => {
    const { main, feature, git, commit, land, head } = localOnlyFixture();
    const mainBefore = head(main);

    writeFileSync(join(feature, ".local", "notes.txt"), "notes\n");
    writeFileSync(join(feature, "a.txt"), "changed\n");
    const other = land("--", "touch ran");
    assertStatus(other, 1);
    assert.match(
      other.stderr,
      /files before landing besides unstaged local-only files of land\.allow-dirty in devkit\.toml; commit, unstage, or remove them first .*main unchanged\.\n {2} M a\.txt\n {2}\?\? \.local\/ {2}\(modified less than 1 min ago\)\n/,
    );
    git(feature, "checkout", "--", "a.txt");
    rmSync(join(feature, ".local", "notes.txt"));

    git(feature, "add", "settings.json");
    const staged = land("--", "touch ran");
    assertStatus(staged, 1);
    assert.match(staged.stderr, /\n {2}M {2}settings\.json\n/);
    git(feature, "reset", "-q", "settings.json");
    assert.equal(head(main), mainBefore);

    commit(main, "settings.json", "new shared\n");
    const mainMoved = head(main);
    const touched = land("--", "touch ran");
    assertStatus(touched, 1);
    assert.match(
      touched.stderr,
      /The branch or main changes local-only files of land\.allow-dirty in devkit\.toml, so the rebase cannot keep them; main unchanged\..*\n {2}settings\.json\n$/s,
    );
    assert.equal(head(main), mainMoved);
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(git(feature, "stash", "list"), "");
  });

  describe("in a Numbered Worktree", () => {
    const numbered = (branch) => fixture({ repository: "repo", worktree: "repo-wt1", branch });
    const current = ({ git, feature }) => git(feature, "branch", "--show-current");
    const exists = ({ git, main }, name) => git(main, "branch", "--list", name) !== "";

    it("--plan rebases with --each and runs hooks without checking or landing", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, commit, land, head } = repo;
      commit(main, "b.txt", "b\n");
      commit(feature, "hk.pkl", "// hooks\n", "feat: add hooks\n\nCloses #42");
      const base = head(main);
      const bin = join(main, "..", "bin");
      const trace = join(main, "..", "trace");
      standIn(bin, "mise", ['echo "$*" >> "$TRACE"']);
      const env = { PATH: `${bin}:${process.env.PATH}`, TRACE: trace };

      const result = land(
        { env },
        "--expect",
        "2",
        "--plan",
        "--each",
        'echo each >> "$TRACE"',
        "--",
        "touch ran",
      );

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /feat: add hooks/);
      assert.match(result.stdout, /check \(will not run\): touch ran/);
      assert.doesNotMatch(result.stdout, /gh issue close|main is at/);
      assert.match(readFileSync(trace, "utf8"), /pre-push.*\neach\neach\n.*pre-commit --check/);
      assert.equal(existsSync(join(feature, "ran")), false);
      assert.equal(head(main), base);
      assert.equal(git(feature, "rev-parse", "HEAD~2"), base);
      assert.equal(current(repo), "feature-x");
      assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
    });

    it("switches to the Worktree Branch at main and deletes the landed branch", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, commit, land, head } = repo;
      const base = head(main);
      git(main, "branch", "repo-wt1", base);
      git(main, "branch", "stale", base);
      // An upstream without the landed commit: `git branch -d` refuses such a branch.
      git(feature, "branch", "--set-upstream-to", "stale");
      commit(main, "b.txt", "b\n");

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /switched to the Worktree Branch repo-wt1 at main/);
      assert.match(result.stdout, /deleted feature-x, which main contains/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("switches even when a post-checkout hook fails", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, land, head } = repo;
      git(main, "branch", "repo-wt1", head(main));
      standIn(join(main, ".git", "hooks"), "post-checkout", ["exit 1"]);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("keeps the branch of a worktree named after another repository", () => {
      const repo = fixture({ repository: "repo", worktree: "other-wt1", branch: "feature-x" });
      const { main, feature, git, land, head } = repo;
      git(main, "branch", "other-wt1", head(main));

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /Worktree Branch/);
      assert.equal(current(repo), "feature-x");
      assert.equal(head(feature), head(main));
    });

    it("keeps landing on the Worktree Branch itself as before", () => {
      const repo = numbered("repo-wt1");
      const { main, feature, land, head } = repo;

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /Worktree Branch/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
    });

    it("creates a missing Worktree Branch", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /created and switched to the Worktree Branch repo-wt1 at main/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(git(main, "rev-parse", "repo-wt1"), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("leaves a Worktree Branch with commits that main lacks", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;
      const own = git(main, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "feat: own");
      git(main, "branch", "repo-wt1", own);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(
        result.stdout,
        /! The Worktree Branch repo-wt1 has commits that main lacks, so land leaves it; the worktree stays on feature-x\./,
      );
      assert.equal(git(main, "rev-parse", "repo-wt1"), own);
      assert.equal(current(repo), "feature-x");
      assert.equal(exists(repo, "feature-x"), true);
      assert.equal(head(main), head(repo.feature));
    });

    it("leaves a Worktree Branch that another worktree has checked out", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;
      const base = head(main);
      const other = join(main, "..", "other");
      git(main, "worktree", "add", "-q", "-b", "repo-wt1", other);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.ok(
        result.stdout.includes(
          `! The Worktree Branch repo-wt1 is checked out in ${realpathSync(other)}; the worktree stays on feature-x.`,
        ),
        result.stdout,
      );
      assert.equal(git(main, "rev-parse", "repo-wt1"), base);
      assert.equal(current(repo), "feature-x");
      assert.equal(exists(repo, "feature-x"), true);
    });
  });
});
