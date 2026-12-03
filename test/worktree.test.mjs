import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

/** A repository `repo` on `main` whose devkit.toml records setup and teardown runs. */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-worktree-test-")));
  directories.push(root);
  const main = join(root, "repo");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LC_ALL: "C",
  };
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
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
  const devkit = (cwd, ...args) =>
    spawnSync(process.execPath, [bin, "worktree", ...args], { cwd, env, encoding: "utf8" });
  return { root, main, git, commit, devkit };
}

describe("devkit worktree", () => {
  it("names the cause when it runs outside a Git repository", () => {
    const { root, main, git } = fixture();
    const outside = join(root, "outside");
    mkdirSync(outside);
    const worktreesBefore = git(main, "worktree", "list");

    // The ceiling keeps git from finding a repository above the temporary directory.
    const result = spawnSync(process.execPath, [bin, "worktree", "remove", "1"], {
      cwd: outside,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: root, LC_ALL: "C" },
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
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
});
