import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  devkit as runDevkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

/** A repository `repo` on `main` whose devkit.toml records setup and teardown runs. */
function fixture() {
  const root = temporaryDirectory("devkit-worktree-test-");
  const main = join(root, "repo");
  const tools = join(root, "tools");
  standIn(tools, "lsof", [`printf 'p1\\ncinit\\nn/\\n'`]);
  const env = isolatedEnv(tools);
  const git = (cwd, ...args) => gitIn(cwd, env)(...args);
  const commit = (cwd, file, content) => {
    writeFileSync(join(cwd, file), content);
    git(cwd, "add", file);
    git(cwd, "commit", "-q", "--no-verify", "-m", `feat: change ${file}`);
  };
  git(root, "init", "-q", "-b", "main", main);
  git(main, "config", "user.name", "Worktree test");
  git(main, "config", "user.email", "worktree@example.invalid");
  commit(
    main,
    "devkit.toml",
    [
      "[worktree]",
      `setup = ['echo "setup $DEVKIT_WORKTREE_NUMBER $DEVKIT_MAIN_WORKTREE" > .setup']`,
      `teardown = ['echo "teardown $DEVKIT_WORKTREE_NUMBER" >> "$DEVKIT_MAIN_WORKTREE/../teardown.log"']`,
      "",
    ].join("\n"),
  );
  commit(main, ".gitignore", ".setup\n");
  const devkit = (cwd, ...args) => runDevkit(cwd, env, "worktree", ...args);
  return { root, main, git, commit, devkit, tools, env };
}

describe("devkit worktree", () => {
  it("names the cause when it runs outside a Git repository", () => {
    const { root, main, git } = fixture();
    const outside = join(root, "outside");
    mkdirSync(outside);
    const worktreesBefore = git(main, "worktree", "list");

    // The ceiling keeps git from finding a repository above the temporary directory.
    const result = runDevkit(
      outside,
      { ...isolatedEnv(), GIT_CEILING_DIRECTORIES: root },
      "worktree",
      "remove",
      "1",
    );

    assertStatus(result, 1);
    assert.equal(
      result.stderr,
      `✗ Run devkit inside a Git repository; ${outside} is not in one.\n`,
    );
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(git(main, "worktree", "list"), worktreesBefore);
  });

  it("adds numbered worktrees with the next free number and runs setup in them", () => {
    const { root, main, git, devkit } = fixture();
    git(main, "branch", "repo-wt2");

    const first = devkit(main, "add");
    const second = devkit(main, "add");

    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(git(join(root, "repo-wt1"), "branch", "--show-current"), "repo-wt1");
    assert.equal(readFileSync(join(root, "repo-wt1", ".setup"), "utf8"), `setup 1 ${main}\n`);
    assert.equal(git(join(root, "repo-wt3"), "branch", "--show-current"), "repo-wt3");
  });

  it("keeps install and setup output off JSON stdout and can repeat setup from a subdirectory", () => {
    const { main, root, tools, devkit, commit, git } = fixture();
    standIn(tools, "npm", ['echo "npm $*"; echo installed >> .installed']);
    commit(main, "package-lock.json", "{}");
    git(main, "branch", "base");
    const path = join(root, "repo-wt1");
    const added = devkit(main, "add", "--base", "base", "--json");
    assertStatus(added, 0);
    assert.deepEqual(JSON.parse(added.stdout), {
      number: 1,
      path,
      branch: "repo-wt1",
      base: "base",
    });
    assert.match(added.stderr, /→ npm ci\nnpm ci/);
    writeFileSync(join(path, ".setup"), "");
    mkdirSync(join(path, "sub"));
    assertStatus(devkit(join(path, "sub"), "setup"), 0);
    assert.equal(readFileSync(join(path, ".installed"), "utf8"), "installed\ninstalled\n");
    assert.equal(readFileSync(join(path, ".setup"), "utf8"), `setup 1 ${main}\n`);
    standIn(tools, "npm", ["exit 1"]);
    const failed = devkit(path, "setup");
    assertStatus(failed, 1);
    assert.match(failed.stderr, /rerun devkit worktree setup/);
    assert.equal(git(path, "branch", "--show-current"), "repo-wt1");
    assert.equal(readFileSync(join(path, ".setup"), "utf8"), `setup 1 ${main}\n`);
    assertStatus(devkit(main, "setup"), 1);
    assert.equal(existsSync(join(main, ".setup")), false);
    assert.equal(existsSync(join(main, ".installed")), false);
  });

  it("shows unlanded commits in a clean worktree and counts those beyond the preview", () => {
    const { main, root, env, devkit, commit, git } = fixture();
    assertStatus(devkit(main, "add"), 0);
    const path = join(root, "repo-wt1");
    const fresh = runDevkit(path, env, "status");
    assertStatus(fresh, 0);
    assert.doesNotMatch(fresh.stdout, /Unlanded commits|Inspect all/);

    for (let i = 1; i <= 12; i++) commit(path, `file-${i}`, "content");
    const result = runDevkit(path, env, "status");
    assertStatus(result, 0);
    assert.ok(result.stdout.includes("12 ahead, 0 behind  clean"));
    const short = git(path, "rev-parse", "--short", "HEAD");
    assert.ok(result.stdout.includes(`Unlanded commits (12):\n  ${short} feat: change file-12`));
    assert.equal(result.stdout.match(/feat: change file-/g)?.length, 10);
    assert.ok(
      result.stdout.includes("file-3\n  … and 2 more\n  Inspect all: git log --oneline main..HEAD"),
    );
  });

  it("lists local worktrees and reports changes, overlap and the shared land lock", () => {
    const { main, root, env, devkit, commit, git } = fixture();
    assertStatus(devkit(main, "add"), 0);
    const path = join(root, "repo-wt1");
    commit(path, "ours", "ours");
    commit(main, "shared", "theirs");
    writeFileSync(join(path, "shared"), "ours");
    const lock = join(main, ".git", "devkit-land.lock");
    const holder = { pid: 123, branch: "other", worktree: main };
    writeFileSync(lock, JSON.stringify(holder));
    const list = devkit(path, "list", "--json");
    assertStatus(list, 0);
    const row = { path, branch: "repo-wt1", ahead: 1, behind: 1, dirty: true };
    assert.deepEqual(JSON.parse(list.stdout), [
      { path: main, branch: "main", ahead: 0, behind: 0, dirty: false },
      row,
    ]);
    assert.match(devkit(main, "list").stdout, /repo-wt1.*1 ahead, 1 behind.*dirty/);
    const result = runDevkit(path, env, "status", "--json");
    assertStatus(result, 0);
    const sha = git(main, "rev-parse", "HEAD");
    assert.deepEqual(JSON.parse(result.stdout), {
      ...row,
      main: sha,
      changes: ["?? shared"],
      overlap: [{ commit: sha, subject: "feat: change shared", files: ["shared"] }],
      landLock: holder,
    });
    const status = runDevkit(path, env, "status");
    assertStatus(status, 0);
    assert.match(status.stdout, /Unlanded commits \(1\):\n +\w+ feat: change ours\n +Inspect all/);
    assert.match(status.stdout, /Overlap: 1\n.*shared\nLand lock: .*123/);
    assert.equal(readFileSync(lock, "utf8"), JSON.stringify(holder));
    writeFileSync(lock, "null");
    const invalid = runDevkit(path, env, "status", "--json");
    assertStatus(invalid, 0);
    assert.match(JSON.parse(invalid.stdout).landLock.error, /names no process/);
    assert.equal(readFileSync(lock, "utf8"), "null");
    renameSync(path, path + "-moved");
    const stale = devkit(main, "list", "--json");
    assertStatus(stale, 0);
    assert.deepEqual(JSON.parse(stale.stdout)[1], {
      ...row,
      dirty: null,
      ahead: null,
      behind: null,
    });
  });

  it("does not suggest forcing removal when main is missing", () => {
    const { main, devkit, git } = fixture();
    assertStatus(devkit(main, "add"), 0);
    git(main, "branch", "-m", "trunk");
    const before = git(main, "worktree", "list");
    const result = devkit(main, "remove", "1");
    assertStatus(result, 1);
    assert.match(result.stderr, /Cannot verify/);
    assert.equal(git(main, "worktree", "list"), before);
  });

  it("refuses a suffix match outside the sibling path, another branch and detached HEAD even with force", () => {
    const { root, main, git, devkit } = fixture();
    const path = join(root, "repo-wt1");
    const other = join(root, "other", "repo-wt1");
    git(main, "worktree", "add", "-b", "other", other);
    const refused = () => {
      const before = git(main, "worktree", "list");
      const result = devkit(main, "remove", "1", "--force");
      assertStatus(result, 1);
      assert.match(result.stderr, /Expected linked worktree/);
      assert.equal(git(main, "worktree", "list"), before);
      assert.equal(existsSync(join(root, "teardown.log")), false);
    };
    refused();
    git(main, "worktree", "add", "-b", "feature", path);
    refused();
    git(path, "switch", "--detach");
    refused();
  });

  it("never tears down a busy worktree or ignores lsof errors, even with force", () => {
    const { main, root, tools, git, devkit } = fixture();
    assertStatus(devkit(main, "add"), 0);
    const path = join(root, "repo-wt1");
    for (const script of [
      `printf 'p1\\ncsh\\nn${path}/sub\\n'`,
      "exit 1",
      "echo denied >&2; printf 'p1\\ncinit\\nn/\\n'",
      "exit 0",
    ]) {
      standIn(tools, "lsof", [script]);
      const result = devkit(main, "remove", "1", "--force");
      assertStatus(result, 1);
      assert.match(result.stderr, /Processes still work|lsof failed/);
      assert.equal(git(path, "branch", "--show-current"), "repo-wt1");
      assert.equal(existsSync(join(root, "teardown.log")), false);
    }
  });

  it("removes a landed worktree with its branch after teardown", () => {
    const { root, main, git, devkit } = fixture();
    devkit(main, "add");

    const result = devkit(main, "remove", "1");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(root, "repo-wt1")), false);
    assert.equal(git(main, "branch", "--list", "repo-wt1"), "");
    assert.equal(readFileSync(join(root, "teardown.log"), "utf8"), "teardown 1\n");
  });

  it("refuses to remove a worktree that is in use or holds work main lacks, unless forced", () => {
    const { root, main, commit, devkit } = fixture();
    devkit(main, "add");
    const worktree = join(root, "repo-wt1");

    const inside = devkit(worktree, "remove", "1");
    assert.match(inside.stderr, /Run this from another worktree/);

    writeFileSync(join(worktree, "new.txt"), "new\n");
    const dirty = devkit(main, "remove", "1");
    assert.match(dirty.stderr, /has uncommitted changes.*\n\?\? new\.txt/);

    commit(worktree, "new.txt", "new\n");
    const unlanded = devkit(main, "remove", "1");
    assert.match(unlanded.stderr, /repo-wt1 has commits that main does not contain/);
    assert.equal(existsSync(worktree), true);
    assert.equal(existsSync(join(root, "teardown.log")), false);

    const forced = devkit(main, "remove", "1", "--force");
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(existsSync(worktree), false);
  });

  it("warns with the first subjects when main has commits the branch lacks", () => {
    const { main, git, commit, devkit } = fixture();
    git(main, "switch", "-q", "-c", "feature");
    const current = devkit(main, "behind", "--fail");
    git(main, "switch", "-q", "main");
    for (let i = 1; i <= 12; i += 1) commit(main, `file${i}.txt`, `${i}\n`);
    git(main, "switch", "-q", "feature");

    const behind = devkit(main, "behind");
    const head = git(main, "rev-parse", "HEAD");
    const strict = devkit(main, "behind", "--fail");

    assert.equal(strict.status, 1, strict.stderr);
    assert.equal(strict.stdout, behind.stdout);
    assert.equal(git(main, "rev-parse", "HEAD"), head);

    assert.equal(current.status, 0, current.stderr);
    assert.equal(current.stdout, "");
    assert.equal(behind.status, 0, behind.stderr);
    const lines = behind.stdout.trimEnd().split("\n");
    assert.equal(
      lines[0],
      "! Local main has 12 commits that this branch lacks; no overlap: none of them changes a file this branch changes; rebase onto it (git rebase main) before you verify further or land:",
    );
    assert.match(lines[1], /^ {2}[0-9a-f]+ feat: change file12\.txt$/);
    assert.match(lines[10], /^ {2}[0-9a-f]+ feat: change file3\.txt$/);
    assert.equal(lines[11], "  … and 2 more");
    assert.equal(lines.length, 12);
  });

  it("lists first the commits that change files the branch changes, committed or not", () => {
    const { root, main, git, commit, devkit } = fixture();
    commit(main, "shared.txt", "base\n");
    commit(main, "moved.txt", "base\n");
    commit(main, "committed.txt", "base\n");
    devkit(main, "add");
    const worktree = join(root, "repo-wt1");
    commit(worktree, "committed.txt", "branch\n");
    commit(main, "committed.txt", "main\n");
    commit(main, "shared.txt", "main\n");
    commit(main, "other.txt", "main\n");
    commit(main, "moved.txt", "main\n");
    commit(main, "new.txt", "main\n");
    // Uncommitted, a rename, and untracked: the overlap #1141 met with no commit on the branch.
    writeFileSync(join(worktree, "shared.txt"), "branch\n");
    git(worktree, "mv", "moved.txt", "renamed.txt");
    writeFileSync(join(worktree, "new.txt"), "branch\n");
    mkdirSync(join(worktree, "sub"));

    // From a subdirectory, so paths must stay relative to the repository root.
    const text = devkit(join(worktree, "sub"), "behind");
    const json = devkit(worktree, "behind", "--json");
    const strict = devkit(worktree, "behind", "--fail", "--json");

    assert.equal(strict.status, 1, strict.stderr);
    assert.equal(strict.stdout, json.stdout);

    assert.equal(text.status, 0, text.stderr);
    const lines = text.stdout.trimEnd().split("\n");
    assert.equal(
      lines[0],
      "! Local main has 5 commits that this branch lacks; 4 of them change files this branch also changes; rebase onto it now (git rebase main):",
    );
    assert.match(lines[1], /^ {2}[0-9a-f]+ feat: change new\.txt$/);
    assert.equal(lines[2], "      new.txt");
    assert.match(lines[3], /^ {2}[0-9a-f]+ feat: change moved\.txt$/);
    assert.equal(lines[4], "      moved.txt");
    assert.match(lines[5], /^ {2}[0-9a-f]+ feat: change shared\.txt$/);
    assert.equal(lines[6], "      shared.txt");
    assert.match(lines[7], /^ {2}[0-9a-f]+ feat: change committed\.txt$/);
    assert.equal(lines[8], "      committed.txt");
    assert.match(lines[9], /^ {2}[0-9a-f]+ feat: change other\.txt$/);
    assert.equal(lines.length, 10);

    assert.equal(json.status, 0, json.stderr);
    const { behind, overlap } = JSON.parse(json.stdout);
    assert.equal(behind, 5);
    assert.deepEqual(
      overlap.map(({ subject, files }) => [subject, files]),
      [
        ["feat: change new.txt", ["new.txt"]],
        ["feat: change moved.txt", ["moved.txt"]],
        ["feat: change shared.txt", ["shared.txt"]],
        ["feat: change committed.txt", ["committed.txt"]],
      ],
    );
    assert.equal(overlap[0].commit, git(main, "rev-parse", "main"));
  });

  it("fails rather than reporting no overlap when a Git query fails", () => {
    const { main, git, tools, devkit, commit } = fixture();
    git(main, "branch", "feature");
    commit(main, "shared", "new");
    git(main, "switch", "feature");
    const head = git(main, "rev-parse", "HEAD");
    for (const query of ["rev-list", "merge-base", "diff", "ls-files", "log"]) {
      standIn(tools, "git", [
        `if [ "$1" = "${query}" ]; then echo "query failed" >&2; exit 1; fi`,
        'PATH=${PATH#*:} exec git "$@"',
      ]);
      const result = devkit(main, "behind", "--json");
      assertStatus(result, 1);
      assert.match(result.stderr, /query failed/);
      assert.equal(result.stdout, "");
      assert.equal(git(main, "rev-parse", "HEAD"), head);
    }
  });

  it("stays silent with --fail before the branch's first commit", () => {
    const { main, git, devkit } = fixture();
    git(main, "switch", "--orphan", "empty");

    const result = devkit(main, "behind", "--fail");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
  });

  it("stays silent without a local main, and reports nothing behind with --json", () => {
    const { main, git, devkit } = fixture();
    git(main, "branch", "-m", "main", "trunk");

    const result = devkit(main, "behind", "--fail");
    const json = devkit(main, "behind", "--json");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), { behind: 0, overlap: [] });
  });
});
