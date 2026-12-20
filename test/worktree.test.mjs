import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  bin,
  devkit as runDevkit,
  events,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
  waitFor,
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

  for (const interrupt of [false, true]) {
    const action = interrupt ? "stops setup on SIGTERM" : "frames noisy output on merged streams";
    it(`streams creation before setup finishes and ${action}`, async () => {
      const { main, root, env, tools, commit } = fixture();
      const path = join(root, "repo-wt1");
      const fake = '{"v":1,"type":"result","outcome":"failed"}';
      standIn(tools, "mise", ['if test "$1" = trust; then exit 0; fi', 'shift 4; exec "$@"']);
      standIn(tools, "npm", [`echo '${fake}'`, "printf '%10000s' x >&2"]);
      standIn(tools, "gate", [
        `trap 'touch stopped; exit 1' TERM`,
        "touch ready",
        "i=0; until test -f release; do i=$((i+1)); test $i -lt 400 || exit 1; sleep 0.05; done",
      ]);
      commit(main, "mise.toml", "");
      commit(main, "package-lock.json", "{}");
      commit(main, "devkit.toml", `[worktree]\nsetup = ['gate']\n`);
      const child = spawn(
        "sh",
        ["-c", 'exec "$@" 2>&1', "sh", process.execPath, bin, "worktree", "add", "--jsonl"],
        { cwd: main, env },
      );
      const done = once(child, "close");
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (text) => {
        output += text;
      });
      try {
        await waitFor(
          () => existsSync(join(path, "ready")) && /"phase"\s*:\s*"setup".*\n/.test(output),
          "No live setup phase",
        );
        const live = output
          .slice(0, output.lastIndexOf("\n"))
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.deepEqual(
          live
            .filter((row) => row.type !== "log")
            .map((row) => (row.type === "phase" ? row.phase : row.type)),
          ["preflight", "create", "created", "trust", "install", "setup"],
        );
        assert.equal(live.find((row) => row.type === "created").path, path);
        if (interrupt) {
          child.kill("SIGTERM");
          await waitFor(() => existsSync(join(path, "stopped")), "Setup did not receive SIGTERM");
        }
      } finally {
        if (existsSync(path)) writeFileSync(join(path, "release"), "");
        await done;
      }
      if (interrupt) {
        assert.equal(child.exitCode, 1, output);
        const { result } = events(output, "failed");
        assert.equal(result.signal, "SIGTERM");
        assert.equal(result.path, path);
        return;
      }
      assert.equal(child.exitCode, 0, output);
      const { rows, result } = events(output, "created");
      assert.equal(result.path, path);
      const logs = (stream) =>
        rows
          .filter((row) => row.type === "log" && row.stream === stream)
          .map((row) => row.text)
          .join("");
      assert.ok(logs("stdout").includes(fake));
      assert.ok(logs("stderr").includes("x".padStart(10000)));
    });
  }

  it("reports preflight failures without creating a checkout or branch", () => {
    const { main, devkit, git } = fixture();
    const before = git(main, "worktree", "list");
    const conflict = devkit(main, "add", "--json", "--jsonl");
    assertStatus(conflict, 1);
    assert.equal(JSON.parse(conflict.stdout).code, "invalid-options");
    const noValue = devkit(main, "add", "--jsonl", "--base");
    assertStatus(noValue, 1);
    assert.match(events(noValue.stdout, "failed").result.message, /--base/);
    const missing = devkit(main, "add", "--jsonl", "--base", "missing");
    assertStatus(missing, 1);
    const { result } = events(missing.stdout, "failed");
    assert.equal(result.code, "unknown-base");
    assert.equal(result.path, null);
    assert.equal(result.recovery, null);
    assert.equal(git(main, "worktree", "list"), before);
    assert.equal(git(main, "branch", "--list", "repo-wt1"), "");
  });

  it("reports a checkout left by a failing post-checkout hook without running setup", () => {
    const { main, devkit, git, tools } = fixture();
    standIn(tools, "post-checkout", ["exit 1"]);
    git(main, "config", "core.hooksPath", tools);
    const run = devkit(main, "add", "--jsonl");
    assertStatus(run, 1);
    const { result } = events(run.stdout, "failed");
    assert.equal(result.code, "create-failed");
    assert.equal(result.path, `${main}-wt1`);
    assert.equal(result.recovery, null);
    assert.equal(existsSync(join(result.path, ".setup")), false);
  });

  it("streams only text on log failure and warns without changing success", () => {
    const { main, devkit, tools, commit } = fixture();
    commit(main, "package-lock.json", "{}");
    standIn(tools, "npm", ["echo private-detail"]);
    standIn(tools, "git", [
      'if test "$*" = "rev-parse --path-format=absolute --git-common-dir"; then echo /dev/null; exit 0; fi',
      'PATH=${PATH#*:} exec git "$@"',
    ]);
    const run = devkit(main, "add", "--jsonl", "--compact");
    assertStatus(run, 0);
    const { rows, result } = events(run.stdout, "created");
    assert.ok(rows.some((row) => row.type === "warning" && row.code === "log-unavailable"));
    assert.doesNotMatch(run.stdout + run.stderr, /private-detail/);
    const retry = devkit(result.path, "setup", "--compact");
    assertStatus(retry, 0);
    assert.match(retry.stdout, /private-detail/);
    assert.match(retry.stderr, /Cannot open setup log/);
  });

  it("keeps recovery actionable in JSON and saves only failed compact logs", () => {
    const { main, tools, devkit, commit, git } = fixture();
    commit(main, "package-lock.json", "{}");
    standIn(tools, "npm", ["echo private-detail >&2", "exit 7"]);
    for (const [number, format] of [
      [1, "--json"],
      [2, "--jsonl"],
    ]) {
      const run = devkit(main, "add", format, "--compact");
      assertStatus(run, 1);
      assert.doesNotMatch(run.stdout + run.stderr, /private-detail/);
      const { rows, result } =
        format === "--json" ? { result: JSON.parse(run.stdout) } : events(run.stdout, "failed");
      if (rows) {
        assert.ok(rows.every((row) => row.type !== "log"));
        assert.ok(rows.some((row) => row.type === "phase" && row.phase === "install"));
      }
      assert.equal(result.outcome, "failed");
      const path = `${main}-wt${number}`;
      assert.equal(result.code, "install-failed");
      assert.equal(result.path, path);
      assert.equal(git(path, "branch", "--show-current"), `repo-wt${number}`);
      assert.deepEqual(result.recovery, {
        retry: { cwd: path, command: "devkit worktree setup" },
        remove: { cwd: main, command: `devkit worktree remove ${number} --force` },
      });
      assert.match(result.log, /^devkit-worktree-[^/]+\/setup\.log$/);
      const log = join(main, ".git", result.log);
      assert.equal(statSync(log).mode & 0o077, 0);
      assert.match(readFileSync(log, "utf8"), /private-detail/);
    }
    const logs = () =>
      readdirSync(join(main, ".git")).filter((name) => name.startsWith("devkit-worktree-"));
    const before = logs();
    standIn(tools, "npm", ["echo private-detail"]);
    const retry = devkit(`${main}-wt2`, "setup", "--compact");
    assertStatus(retry, 0);
    assert.doesNotMatch(retry.stdout + retry.stderr, /private-detail/);
    assert.equal(readFileSync(`${main}-wt2/.setup`, "utf8"), `setup 2 ${main}\n`);
    assert.deepEqual(logs(), before);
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

  it("compares both checkout states before landing without refreshing either index", () => {
    const { main, root, git, commit, env } = fixture();
    commit(main, "old", "base");
    const a = join(root, "first");
    const b = join(root, "second\ncheckout");
    git(main, "worktree", "add", "-b", "first", a);
    git(main, "worktree", "add", "-b", "second", b);
    git(a, "mv", "old", "new");
    writeFileSync(join(b, "old"), "edited");
    for (const dir of [a, b]) {
      writeFileSync(join(dir, ".setup"), "ignored");
      writeFileSync(join(dir, "shared"), "new");
    }
    writeFileSync(join(b, "new"), "untracked");
    for (const dir of [a, b]) writeFileSync(join(dir, "index-only"), "new");
    git(a, "add", "index-only");
    unlinkSync(join(a, "index-only"));
    const index = (dir) =>
      readFileSync(git(dir, "rev-parse", "--path-format=absolute", "--git-path", "index"));
    const before = [index(a), index(b)];
    const result = runDevkit(a, env, "status", "--json");
    assertStatus(result, 0);
    assert.deepEqual(
      JSON.parse(result.stdout).siblings.warnings,
      ["index-only", "new", "old", "shared"].map((path) => ({
        severity: "high",
        worktree: b,
        branch: "second",
        path,
      })),
    );
    assert.deepEqual([index(a), index(b)], before);
    assert.match(runDevkit(b, env, "status").stdout, /HIGH .*first: shared/);
  });

  it("uses each branch's own base and isolates missing and unrelated checkouts", () => {
    const { main, root, git, commit, env } = fixture();
    const a = join(root, "first");
    git(main, "worktree", "add", a);
    commit(main, "upstream", "new");
    const b = join(root, "second");
    git(main, "worktree", "add", b);
    commit(a, "both", "first");
    commit(b, "both", "second");
    writeFileSync(join(b, "upstream"), "edited");
    const missing = join(root, "missing");
    git(main, "worktree", "add", missing);
    renameSync(missing, missing + "-moved");
    const other = join(root, "other");
    git(main, "worktree", "add", other);
    git(other, "switch", "--orphan", "unrelated");
    const unborn = runDevkit(other, env, "status", "--json");
    assertStatus(unborn, 0);
    assert.deepEqual(JSON.parse(unborn.stdout).siblings.limitations, [
      { worktree: other, reason: "no-merge-base" },
    ]);
    commit(other, "both", "unrelated");
    const result = runDevkit(a, env, "status", "--json");
    assertStatus(result, 0);
    const { siblings, behind } = JSON.parse(result.stdout);
    assert.equal(behind, 1);
    assert.deepEqual(
      siblings.warnings.map((row) => row.path),
      ["both"],
    );
    assert.deepEqual(siblings.skipped, [
      { worktree: missing, reason: "missing-checkout" },
      { worktree: other, reason: "no-merge-base" },
    ]);
  });

  it("uses declared private workspaces, prioritizes paths and tolerates invalid metadata", () => {
    const { main, root, git, env } = fixture();
    const b = join(root, "second");
    writeFileSync(join(main, "bun.lock"), "{}");
    writeFileSync(
      join(main, "package.json"),
      JSON.stringify({ name: "root", workspaces: ["packages/*", "!packages/excluded"] }),
    );
    for (const name of ["api", "excluded", "left", "right", "api/fixture"]) {
      const pkg = join(main, "packages", name);
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, private: true }));
    }
    git(main, "add", ".");
    git(main, "commit", "-qm", "feat: configure workspaces");
    git(main, "worktree", "add", b);
    for (const [dir, file, side] of [
      [main, "ours", "left"],
      [b, "theirs", "right"],
    ]) {
      writeFileSync(join(dir, "shared"), "new");
      for (const name of [dir === main ? "api/fixture" : "api", "excluded", side])
        writeFileSync(join(dir, "packages", name, file), "new");
    }
    const status = () => {
      const result = runDevkit(main, env, "status", "--json");
      assertStatus(result, 0);
      return JSON.parse(result.stdout).siblings;
    };
    const warnings = status().warnings;
    assert.equal(warnings.length, 2);
    assert.deepEqual(warnings.at(-1), {
      severity: "low",
      worktree: b,
      branch: "second",
      package: "packages/api",
      ours: "packages/api/fixture/ours",
      theirs: "packages/api/theirs",
    });
    writeFileSync(join(b, "package.json"), "{");
    const partial = status();
    assert.deepEqual(partial.limitations, [{ worktree: b, reason: "packages-unavailable" }]);
    assert.deepEqual(partial.warnings, warnings.slice(0, -1));
    for (const dir of [main, b])
      for (let i = 0; i < 12; i++) writeFileSync(join(dir, String(i)), "new");
    const bounded = status();
    assert.equal(bounded.warnings.length, 10);
    assert.equal(bounded.omittedWarnings, 3);
  });

  it("lists checkouts when older Git rejects NUL-delimited output", () => {
    const { main, root, git, tools, devkit } = fixture();
    const sibling = join(root, "second checkout");
    git(main, "worktree", "add", "-b", "second", sibling);
    standIn(tools, "git", [
      'if [ "$*" = "worktree list --porcelain -z" ]; then exit 129; fi',
      'PATH=${PATH#*:} exec git "$@"',
    ]);
    const result = devkit(main, "list", "--json");
    assertStatus(result, 0);
    assert.deepEqual(
      JSON.parse(result.stdout).map((row) => row.path),
      [main, sibling],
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
      siblings: {
        compared: 1,
        warnings: [],
        skipped: [],
        limitations: [],
        omittedWarnings: 0,
        omittedSkipped: 0,
        omittedLimitations: 0,
      },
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
