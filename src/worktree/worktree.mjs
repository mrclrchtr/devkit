/**
 * Create and remove Numbered Worktrees: a linked worktree in the sibling
 * directory `<repository>-wtN` on a branch of the same name, its Worktree
 * Branch.
 *
 * `add` takes the next free number, trusts the worktree's mise configuration,
 * installs the dependencies its lockfile names, and runs the `setup` commands
 * of the `[worktree]` table in `devkit.toml`. `remove` refuses while the
 * worktree is in use or holds work that `main` lacks, runs the `teardown`
 * commands, and deletes the worktree and its branch. `behind` warns when local
 * `main` has commits that the current branch lacks and names the files they
 * share with the branch: other worktrees land on `main` while an agent works,
 * and the agent otherwise learns it only when `devkit land` rebases.
 *
 * Setup and teardown commands run through the shell in the worktree, with
 * `DEVKIT_MAIN_WORKTREE` (path of the main worktree) and
 * `DEVKIT_WORKTREE_NUMBER` set.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git, listWorktrees, runGit } from "../git.mjs";
import { plural } from "../text.mjs";

const MAIN = "main";
const MISE_CONFIGS = ["mise.toml", ".mise.toml"];
// Lockfile → the install that never rewrites it.
const INSTALLS = [
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
  ["bun.lock", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun install --frozen-lockfile"],
  ["package-lock.json", "npm ci"],
];

export const ADD_USAGE = "Usage: devkit worktree add [--base <ref>]";
export const REMOVE_USAGE = "Usage: devkit worktree remove <N> [--force]";
export const BEHIND_USAGE = "Usage: devkit worktree behind [--fail] [--json]";

// Enough subjects to show what moved, few enough to keep the warning short.
const BEHIND_SUBJECTS = 10;

/** The number of a `-wtN` name, or null. */
export function worktreeNumber(name) {
  const match = /-wt([1-9]\d*)$/.exec(name);
  return match ? Number(match[1]) : null;
}

/**
 * The Worktree Branch of the worktree at `root`, `<repository>-wtN`, when the
 * worktree is the Numbered Worktree of that name; null otherwise.
 */
export function worktreeBranch(root, worktrees) {
  const name = basename(root);
  const number = worktreeNumber(name);
  return number !== null && name === `${basename(worktrees[0].path)}-wt${number}` ? name : null;
}

function options(argv, config, usage) {
  try {
    return parseArgs({ args: argv, ...config });
  } catch (error) {
    throw new Error(`${error.message}\n${usage}`, { cause: error });
  }
}

function run(program, args, cwd, env = {}) {
  const result = spawnSync(program, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.error) throw new Error(`${program}: ${result.error.message}`);
  return result.status === 0;
}

/** Run a shell command in the worktree, through mise when the worktree configures it. */
function runIn(root, command, env) {
  const mise = MISE_CONFIGS.some((file) => existsSync(join(root, file)));
  const ok = mise
    ? run("mise", ["-C", root, "exec", "--", "sh", "-c", command], root, env)
    : run("sh", ["-c", command], root, env);
  if (!ok) throw new Error(`\`${command}\` failed in ${root}.`);
}

const hookEnvironment = (mainRoot, number) => ({
  DEVKIT_MAIN_WORKTREE: mainRoot,
  DEVKIT_WORKTREE_NUMBER: String(number),
});

export function addWorktree(argv, log = console.log) {
  const { values } = options(
    argv,
    { options: { base: { type: "string", default: MAIN } } },
    ADD_USAGE,
  );
  const worktrees = listWorktrees();
  const mainRoot = worktrees[0].path;
  const prefix = basename(mainRoot);
  if (runGit(["rev-parse", "--verify", "--quiet", `${values.base}^{commit}`]).status !== 0) {
    throw new Error(`Unknown base commit: ${values.base}`);
  }

  const taken = new Set(worktrees.map((worktree) => worktreeNumber(basename(worktree.path))));
  const free = (number) => {
    const name = `${prefix}-wt${number}`;
    return (
      !taken.has(number) &&
      runGit(["show-ref", "--verify", "--quiet", `refs/heads/${name}`]).status !== 0 &&
      !existsSync(join(dirname(mainRoot), name))
    );
  };
  let number = 1;
  while (!free(number)) number += 1;
  const name = `${prefix}-wt${number}`;
  const path = join(dirname(mainRoot), name);

  // Skip the hk hooks: a post-checkout hook would run before mise trusts the worktree.
  git(["worktree", "add", "-b", name, path, values.base], {
    env: { ...process.env, HK: "0" },
  });
  const root = realpathSync(path);
  const rest = `${root} exists on branch ${name}; fix the cause and finish by hand, or run \`devkit worktree remove ${number} --force\`.`;
  try {
    for (const file of MISE_CONFIGS.filter((file) => existsSync(join(root, file)))) {
      if (!run("mise", ["trust", join(root, file)], root)) {
        throw new Error(`mise trust ${file} failed.`);
      }
    }
    const install = INSTALLS.find(([lockfile]) => existsSync(join(root, lockfile)));
    if (install) {
      log(`→ ${install[1]}`);
      runIn(root, install[1]);
    }
    for (const command of loadConfig(root).worktree.setup ?? []) {
      log(`→ ${command}`);
      runIn(root, command, hookEnvironment(mainRoot, number));
    }
  } catch (error) {
    throw new Error(`${error.message}\n${rest}`, { cause: error });
  }
  log(`✓ Created ${root} on branch ${name} (from ${values.base})`);
}

const nulSeparated = (output) => output.split("\0").filter(Boolean);

/**
 * The files the branch changes since it forked from `main`, in its commits or
 * in the working tree, untracked files included. Both sides of a rename count,
 * so a file `main` edits still overlaps when the branch moved it.
 */
function branchFiles(main) {
  const base = runGit(["merge-base", "HEAD", main]);
  // Unrelated histories have no merge base; the working tree still counts against HEAD.
  const from = base.status === 0 ? base.stdout.trim() : "HEAD";
  // A harness runs this before each prompt, beside the agent's own git commands:
  // without optional locks, diff never takes index.lock to refresh the index.
  const changed = nulSeparated(
    runGit(["diff", "-z", "--name-only", "--no-renames", from], {
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    }).stdout,
  );
  // `:/` and --full-name list the whole repository with root-relative paths from any directory.
  const untracked = nulSeparated(
    runGit(["ls-files", "-z", "--others", "--exclude-standard", "--full-name", "--", ":/"]).stdout,
  );
  return new Set([...changed, ...untracked]);
}

/** The commits of `range`, newest first, as `{ commit, short, subject, files }`. */
function commitsWithFiles(range) {
  // \x1e starts a commit and \x1f separates its fields; -z ends the subject and each file with NUL.
  return runGit(["log", "-z", "--format=%x1e%H%x1f%h%x1f%s", "--name-only", "--no-renames", range])
    .stdout.split("\x1e")
    .filter(Boolean)
    .map((entry) => {
      const [header, ...files] = entry.split("\0");
      const [commit, short, subject] = header.split("\x1f");
      // git puts a newline between the subject and the first file.
      const names = files.map((file) => file.replace(/^\n/, "")).filter(Boolean);
      return { commit, short, subject, files: names };
    });
}

/**
 * The commits that local `main` has and HEAD lacks, and among them the overlap:
 * each commit that changes a file the branch also changes, with those files.
 */
function collectBehind() {
  const main = `refs/heads/${MAIN}`;
  const count = runGit(["rev-list", "--count", `HEAD..${main}`]);
  const behind = count.status === 0 ? Number(count.stdout.trim()) : 0;
  if (behind === 0) return { behind, commits: [], overlap: [] };
  const ours = branchFiles(main);
  const commits = commitsWithFiles(`HEAD..${main}`);
  const overlap = commits
    .map((entry) => ({ ...entry, files: entry.files.filter((file) => ours.has(file)) }))
    .filter(({ files }) => files.length > 0);
  return { behind, commits, overlap };
}

/**
 * Warn when local `main` has commits that HEAD lacks: first the commits that
 * change files the branch also changes, which call for a rebase now, then the
 * other subjects. Even unrelated commits can invalidate a verification run,
 * so --fail counts any missing commit. Without a local `main`, as in CI,
 * or without a commit on HEAD it prints nothing, or
 * `behind: 0` with --json. The Hook Baseline's `main-behind` step (pkl/hk.pkl)
 * prints the count and subjects in shell, without the overlap.
 */
export function behindMain(argv, log = console.log) {
  const { values } = options(
    argv,
    {
      options: {
        fail: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    },
    BEHIND_USAGE,
  );
  const { behind, commits, overlap } = collectBehind();
  if (values.fail && behind > 0) process.exitCode = 1;
  if (values.json) {
    const entries = overlap.map(({ commit, subject, files }) => ({ commit, subject, files }));
    log(JSON.stringify({ behind, overlap: entries }, null, 2));
    return;
  }
  if (behind === 0) return;
  const overlapping = new Set(overlap.map(({ commit }) => commit));
  const rest = commits
    .filter(({ commit }) => !overlapping.has(commit))
    .map((entry) => ({ ...entry, files: [] }));
  // Every overlapping commit, even beyond the limit: each one is a reason to rebase now.
  const shown = [...overlap, ...rest]
    .slice(0, Math.max(BEHIND_SUBJECTS, overlap.length))
    .map(({ short, subject, files }) =>
      [`  ${short} ${subject}`, ...files.map((file) => `      ${file}`)].join("\n"),
    );
  const more = behind > shown.length ? `\n  … and ${behind - shown.length} more` : "";
  const advice =
    overlap.length > 0
      ? `${overlap.length} of them change${overlap.length === 1 ? "s" : ""} files this branch also changes; rebase onto it now (git rebase ${MAIN})`
      : `no overlap: none of them changes a file this branch changes; rebase onto it (git rebase ${MAIN}) before you verify further or land`;
  log(
    `! Local ${MAIN} has ${plural(behind, "commit")} that this branch lacks; ${advice}:\n${shown.join("\n")}${more}`,
  );
}

/** Processes, other than this one, whose working directory is inside root. */
function processesInside(root) {
  const output = spawnSync("lsof", ["-w", "-d", "cwd", "-Fpcn"], { encoding: "utf8" }).stdout;
  const found = [];
  /** @type {{ pid?: number, command?: string }} */
  let current = {};
  for (const line of (output ?? "").split("\n")) {
    if (line.startsWith("p")) current = { pid: Number(line.slice(1)) };
    else if (line.startsWith("c")) current.command = line.slice(1);
    else if (line.startsWith("n")) {
      const path = line.slice(1);
      if (current.pid !== process.pid && (path === root || path.startsWith(`${root}${sep}`))) {
        found.push(current);
      }
    }
  }
  return found;
}

export function removeWorktree(argv, log = console.log) {
  const { values, positionals } = options(
    argv,
    { allowPositionals: true, options: { force: { type: "boolean", default: false } } },
    REMOVE_USAGE,
  );
  if (positionals.length !== 1 || !/^[1-9]\d*$/.test(positionals[0])) {
    throw new Error(REMOVE_USAGE);
  }
  const number = Number(positionals[0]);
  const [main, ...linked] = listWorktrees();
  const target = linked.find((worktree) => worktreeNumber(basename(worktree.path)) === number);
  if (!target) throw new Error(`No linked worktree ends in -wt${number}.`);
  const root = target.path;

  // Check everything before the first destructive step.
  const cwd = realpathSync(process.cwd());
  if (cwd === root || cwd.startsWith(`${root}${sep}`)) {
    throw new Error(`Run this from another worktree, not from ${root}.`);
  }
  const processes = processesInside(root);
  if (processes.length > 0) {
    throw new Error(
      `Processes still work in ${root}; stop them first:\n${processes
        .map((entry) => `  ${entry.pid} ${entry.command ?? ""}`)
        .join("\n")}`,
    );
  }
  if (!values.force) {
    const changes = git(["-C", root, "status", "--porcelain"]);
    if (changes) {
      throw new Error(`${root} has uncommitted changes; commit them or pass --force:\n${changes}`);
    }
    if (
      target.branch &&
      runGit(["merge-base", "--is-ancestor", target.branch, MAIN]).status !== 0
    ) {
      throw new Error(
        `${target.branch} has commits that ${MAIN} does not contain; land them or pass --force.`,
      );
    }
  }

  for (const command of loadConfig(root).worktree.teardown ?? []) {
    log(`→ ${command}`);
    runIn(root, command, hookEnvironment(main.path, number));
  }
  git(["-C", main.path, "worktree", "remove", ...(values.force ? ["--force"] : []), root]);
  log(`✓ Removed worktree ${root}`);
  if (target.branch) {
    git(["-C", main.path, "branch", values.force ? "-D" : "-d", target.branch]);
    log(`✓ Deleted branch ${target.branch}`);
  }
}
