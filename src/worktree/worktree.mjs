/**
 * Create and remove Numbered Worktrees: a linked worktree in the sibling
 * directory `<repository>-wtN` on a branch of the same name, its Worktree
 * Branch. `setup` repeats initialization. `list` summarizes the checkouts;
 * `status` adds changes, overlap and the recorded Land Lock holder.
 *
 * `add` takes the next free number, trusts the worktree's mise configuration,
 * installs the dependencies its lockfile names, and runs the `setup` commands
 * of the `[worktree]` table in `devkit.toml`. `remove` refuses while the
 * worktree is in use or holds work that `main` lacks, runs the `teardown`
 * commands, and deletes the worktree and its branch. `behind` warns when local
 * `main` has commits that the current branch lacks and names the files they
 * share with the branch: other worktrees land on `main` while an agent works,
 * and the agent otherwise learns it only at landing time.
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
import { readHolder } from "../land/lock.mjs";
import { plural, tail } from "../text.mjs";
import { compareSiblings, printSiblings } from "./siblings.mjs";

const MAIN = "main";
const MISE_CONFIGS = ["mise.toml", ".mise.toml"];
// Lockfile → the install that never rewrites it.
const INSTALLS = [
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
  ["bun.lock", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun install --frozen-lockfile"],
  ["package-lock.json", "npm ci"],
];

export const ADD_USAGE = "Usage: devkit worktree add [--base <ref>] [--json]";
export const SETUP_USAGE = "Usage: devkit worktree setup";
export const LIST_USAGE = "Usage: devkit worktree list [--json]";
export const STATUS_USAGE = "Usage: devkit status [--json]";
export const REMOVE_USAGE = "Usage: devkit worktree remove <N> [--force]";
export const BEHIND_USAGE = "Usage: devkit worktree behind [--fail] [--json]";

const SUBJECT_LIMIT = 10;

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

function worktreeEnvironment() {
  const env = { ...process.env };
  for (const key of git(["rev-parse", "--local-env-vars"]).split("\n")) delete env[key];
  return env;
}

function run(program, args, cwd, env, json = false) {
  const result = spawnSync(program, args, {
    cwd,
    stdio: ["inherit", json ? 2 : 1, 2],
    env,
  });
  if (result.error) throw new Error(`${program}: ${result.error.message}`);
  return result.status === 0;
}

/** Run a shell command in the worktree, through mise when the worktree configures it. */
function runIn(root, command, env, json = false) {
  const mise = MISE_CONFIGS.some((file) => existsSync(join(root, file)));
  const ok = mise
    ? run("mise", ["-C", root, "exec", "--", "sh", "-c", command], root, env, json)
    : run("sh", ["-c", command], root, env, json);
  if (!ok) throw new Error(`\`${command}\` failed in ${root}.`);
}

const hookEnvironment = (mainRoot, number) => ({
  ...worktreeEnvironment(),
  DEVKIT_MAIN_WORKTREE: mainRoot,
  DEVKIT_WORKTREE_NUMBER: String(number),
});

export function installCommand(root) {
  return INSTALLS.find(([lockfile]) => existsSync(join(root, lockfile)))?.[1];
}

function setup(root, mainRoot, number, log, json = false) {
  const commands = loadConfig(root).worktree.setup ?? [];
  const env = hookEnvironment(mainRoot, number);
  for (const file of MISE_CONFIGS.filter((file) => existsSync(join(root, file)))) {
    if (!run("mise", ["trust", join(root, file)], root, env, json)) {
      throw new Error(`mise trust ${file} failed.`);
    }
  }
  const install = installCommand(root);
  for (const command of install ? [install, ...commands] : commands) {
    log(`→ ${command}`);
    runIn(root, command, env, json);
  }
}

export function setupWorktree(argv, log = console.log) {
  options(argv, {}, SETUP_USAGE);
  const root = git(["rev-parse", "--show-toplevel"]);
  const [main, ...linked] = listWorktrees();
  const number = worktreeNumber(basename(root));
  if (!number || root !== `${main.path}-wt${number}` || !linked.some((w) => w.path === root)) {
    throw new Error("Nothing changed. Run devkit worktree setup in a Numbered Worktree.");
  }
  try {
    setup(root, main.path, number, log);
  } catch (error) {
    throw new Error(
      `${error.message}\nThe worktree remains at ${root}; fix the cause and rerun devkit worktree setup there.`,
      { cause: error },
    );
  }
  log(`✓ Set up ${root}`);
}

export function addWorktree(argv, log = console.log) {
  const { values } = options(
    argv,
    { options: { base: { type: "string", default: MAIN }, json: { type: "boolean" } } },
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
  const rest = `${root} exists on branch ${name}; fix the cause and run \`devkit worktree setup\` there, or run \`devkit worktree remove ${number} --force\`.`;
  try {
    setup(root, mainRoot, number, values.json ? console.error : log, Boolean(values.json));
  } catch (error) {
    throw new Error(`${error.message}\n${rest}`, { cause: error });
  }
  if (values.json) {
    log(JSON.stringify({ number, path: root, branch: name, base: values.base }));
    return;
  }
  log(`✓ Created ${root} on branch ${name} (from ${values.base})`);
}

// Keep raw NUL-delimited paths, including leading spaces. Only probes for a
// missing ref or an absent merge base may interpret a quiet exit 1 as absence.
function readGit(args, options = {}, allowMissing = false) {
  const result = runGit(args, options);
  if (allowMissing && result.status === 1 && !result.stderr && !result.error) return "";
  if (result.error || result.status !== 0) {
    const reason = result.error?.message || tail(result.stderr || result.stdout || "", 8);
    throw new Error(
      `git ${args[0]} failed: ${reason}; nothing changed. Check the repository and retry.`,
    );
  }
  return result.stdout;
}

const nulSeparated = (output) => output.split("\0").filter(Boolean);

/**
 * The files the branch changes since it forked from `main`, in its commits or
 * in the working tree, untracked files included. Both sides of a rename count,
 * so a file `main` edits still overlaps when the branch moved it.
 */
function branchFiles(main) {
  // Unrelated histories have no merge base; the working tree still counts against HEAD.
  const from = readGit(["merge-base", "HEAD", main], {}, true).trim() || "HEAD";
  return changedFiles(from, { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
}

function changedFiles(from, options) {
  // A harness runs this before each prompt, beside the agent's own git commands:
  // without optional locks, diff never takes index.lock to refresh the index.
  const changed = nulSeparated(
    readGit(["diff", "-z", "--name-only", "--no-renames", from, "--"], options),
  );
  // `:/` and --full-name list the whole repository with root-relative paths from any directory.
  const untracked = nulSeparated(
    readGit(
      ["ls-files", "-z", "--others", "--exclude-standard", "--full-name", "--", ":/"],
      options,
    ),
  );
  return new Set([...changed, ...untracked]);
}

/** The commits of `range`, newest first, as `{ commit, short, subject, files }`. */
function commitsWithFiles(range) {
  // \x1e starts a commit and \x1f separates its fields; -z ends the subject and each file with NUL.
  return readGit(["log", "-z", "--format=%x1e%H%x1f%h%x1f%s", "--name-only", "--no-renames", range])
    .split("\x1e")
    .filter(Boolean)
    .map((entry) => {
      const [header, ...files] = entry.split("\0");
      const [commit, short, subject] = header.split("\x1f");
      // git puts a newline between the subject and the first file.
      const names = files.map((file) => file.replace(/^\n/, "")).filter(Boolean);
      return { commit, short, subject, files: names };
    });
}

function resolveCommit(ref, options = {}) {
  return readGit(["rev-parse", "--verify", "--quiet", ref], options, true).trim() || null;
}

function compareWithMain(main, options = {}) {
  const head = resolveCommit("HEAD", options);
  if (!main || !head) return { head, ahead: 0, behind: 0 };
  const counts = readGit(["rev-list", "--left-right", "--count", `${head}...${main}`], options);
  const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
  return { head, ahead, behind };
}

/** The missing commits that change files this branch also changes. */
function collectBehind(main, behind) {
  if (behind === 0) return { commits: [], overlap: [] };
  const ours = branchFiles(main);
  const commits = commitsWithFiles(`HEAD..${main}`);
  const overlap = commits
    .map((entry) => ({ ...entry, files: entry.files.filter((file) => ours.has(file)) }))
    .filter(({ files }) => files.length > 0);
  return { commits, overlap };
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
  const main = resolveCommit(`refs/heads/${MAIN}`);
  const { behind } = compareWithMain(main);
  const { commits, overlap } = collectBehind(main, behind);
  if (values.fail && behind > 0) process.exitCode = 1;
  if (values.json) {
    log(JSON.stringify({ behind, overlap: overlapEntries(overlap) }, null, 2));
    return;
  }
  if (behind === 0) return;
  const overlapping = new Set(overlap.map(({ commit }) => commit));
  const rest = commits
    .filter(({ commit }) => !overlapping.has(commit))
    .map((entry) => ({ ...entry, files: [] }));
  // Every overlapping commit, even beyond the limit: each one is a reason to rebase now.
  const shown = [...overlap, ...rest]
    .slice(0, Math.max(SUBJECT_LIMIT, overlap.length))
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

function overlapEntries(overlap) {
  return overlap.map(({ commit, subject, files }) => ({ commit, subject, files }));
}

function inspectWorktree(worktree, main, env) {
  const options = { cwd: worktree.path, env: { ...env, GIT_OPTIONAL_LOCKS: "0" } };
  const changes = nulSeparated(
    readGit(
      ["status", "--porcelain=v1", "--no-renames", "--untracked-files=normal", "-z"],
      options,
    ),
  );
  const { head, ahead, behind } = compareWithMain(main, options);
  const summary = { ...worktree, ahead, behind, dirty: changes.length > 0 };
  return { summary, changes, head };
}

function describeWorktree({ path, branch, ahead, behind, dirty }) {
  if (dirty === null) return `${path}  ${branch ?? "detached HEAD"}  missing checkout`;
  return `${path}  ${branch ?? "detached HEAD"}  ${ahead} ahead, ${behind} behind  ${dirty ? "dirty" : "clean"}`;
}

export function listCommand(argv, log = console.log) {
  const { values } = options(argv, { options: { json: { type: "boolean" } } }, LIST_USAGE);
  const main = resolveCommit(`refs/heads/${MAIN}`);
  const env = worktreeEnvironment();
  const rows = listWorktrees().map((worktree) =>
    existsSync(join(worktree.path, ".git"))
      ? inspectWorktree(worktree, main, env).summary
      : { ...worktree, ahead: null, behind: null, dirty: null },
  );
  log(values.json ? JSON.stringify(rows, null, 2) : rows.map(describeWorktree).join("\n"));
}

function siblingStatus(path, main) {
  return compareSiblings(path, main, () => {
    const env = { ...worktreeEnvironment(), GIT_OPTIONAL_LOCKS: "0" };
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return (cwd) => {
      const options = { cwd, env };
      if (git(["rev-parse", "--path-format=absolute", "--git-common-dir"], options) !== common)
        throw new Error("Checkout belongs to another repository");
      const head = resolveCommit("HEAD", options);
      if (!head) return null;
      const base = readGit(["merge-base", head, main], options, true).trim();
      if (!base) return null;
      const files = changedFiles(base, options);
      // A staged change may have been undone only in the working tree.
      const staged = readGit(
        ["diff", "--cached", "-z", "--name-only", "--no-renames", base, "--"],
        options,
      );
      for (const file of nulSeparated(staged)) files.add(file);
      return files;
    };
  });
}

// Report the recorded holder without trying to acquire or clean up the lock.
function landLockHolder() {
  const directory = git(["rev-parse", "--git-common-dir"]);
  try {
    return readHolder(join(directory, "devkit-land.lock"));
  } catch (error) {
    return { error: error.message };
  }
}

export function statusCommand(argv, log = console.log) {
  const { values } = options(argv, { options: { json: { type: "boolean" } } }, STATUS_USAGE);
  const path = git(["rev-parse", "--show-toplevel"]);
  const branch = git(["branch", "--show-current"]) || null;
  const main = resolveCommit(`refs/heads/${MAIN}`);
  const { summary, changes, head } = inspectWorktree({ path, branch }, main, process.env);
  const { overlap } = collectBehind(main, summary.behind);
  const landLock = landLockHolder();
  const siblings = siblingStatus(path, main);
  if (values.json) {
    log(
      JSON.stringify(
        { ...summary, main, changes, overlap: overlapEntries(overlap), landLock, siblings },
        null,
        2,
      ),
    );
    return;
  }
  log(describeWorktree(summary));
  log(`main: ${main ?? "missing"}`);
  if (summary.ahead > 0) {
    const commits = readGit([
      "log",
      `--max-count=${SUBJECT_LIMIT}`,
      "--format=  %h %s",
      `${main}..${head}`,
    ]);
    log(`Unlanded commits (${summary.ahead}):`);
    log(commits.trimEnd());
    if (summary.ahead > SUBJECT_LIMIT) log(`  … and ${summary.ahead - SUBJECT_LIMIT} more`);
    log(`  Inspect all: git log --oneline ${MAIN}..HEAD`);
  }
  for (const change of changes) log(change);
  log(`Overlap: ${overlap.length || "none"}`);
  for (const { short, subject, files } of overlap)
    log(`  ${short} ${subject}: ${files.join(", ")}`);
  log(`Land lock: ${landLock ? JSON.stringify(landLock) : "none"}`);
  printSiblings(siblings, log);
}

/** Processes, other than this one, whose working directory is inside root. */
function processesInside(root) {
  const result = spawnSync("lsof", ["-d", "cwd", "-Fpcn"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const output = result.stdout;
  if (result.error || result.status !== 0 || result.stderr || !/^n\//m.test(output)) {
    const reason =
      result.error?.message || tail(result.stderr || "", 5) || "no reliable process list";
    throw new Error(`lsof failed: ${reason}; worktree unchanged. Fix lsof and retry removal.`);
  }
  const found = [];
  /** @type {{ pid?: number, command?: string }} */
  let current = {};
  for (const line of output.split("\n")) {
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
  const number = positionals[0];
  const [main, ...linked] = listWorktrees();
  const root = `${main.path}-wt${number}`;
  const target = linked.find((worktree) => worktree.path === root);
  if (!target || target.branch !== basename(root)) {
    throw new Error(
      `Expected linked worktree ${root} on branch ${basename(root)}, found ${target ? (target.branch ?? "detached HEAD") : "no matching worktree"}; nothing removed. Check git worktree list.`,
    );
  }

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
  const env = worktreeEnvironment();
  if (!values.force) {
    const changes = git(["-C", root, "status", "--porcelain", "--untracked-files=normal"], { env });
    if (changes) {
      throw new Error(`${root} has uncommitted changes; commit them or pass --force:\n${changes}`);
    }
    const ancestry = runGit([
      "merge-base",
      "--is-ancestor",
      `refs/heads/${target.branch}`,
      `refs/heads/${MAIN}`,
    ]);
    if (ancestry.status === 1) {
      throw new Error(
        `${target.branch} has commits that ${MAIN} does not contain; land them or pass --force.`,
      );
    }
    if (ancestry.status !== 0) {
      throw new Error(
        `Cannot verify ${target.branch} against ${MAIN}; nothing removed. Check git branch and the repository history.`,
      );
    }
  }

  for (const command of loadConfig(root).worktree.teardown ?? []) {
    log(`→ ${command}`);
    runIn(root, command, hookEnvironment(main.path, number));
  }
  git(["-C", main.path, "worktree", "remove", ...(values.force ? ["--force"] : []), root], { env });
  log(`✓ Removed worktree ${root}`);
  git(["-C", main.path, "branch", values.force ? "-D" : "-d", "--", target.branch], { env });
  log(`✓ Deleted branch ${target.branch}`);
}
