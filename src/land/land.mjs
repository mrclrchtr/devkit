/**
 * Land the current worktree branch on `main`: verify the base, run the
 * given check on the final commits, then fast-forward `main` in the worktree
 * that has it checked out. Every step must pass, so `main` only receives
 * checked commits. With --plan the default rebase is real, but
 * land stops after the pre-commit steps, before the check and fast-forward.
 * --dry-run inspects the worktrees and previews reversals from the merge base.
 *
 * A worktree with uncommitted or untracked files is refused, except for the
 * local-only files that `allow-dirty` in the `[land]` table of `devkit.toml`
 * names: untracked files and unstaged changes to tracked files. Land names them,
 * keeps them out of the landed commits with `git rebase --autostash`, and
 * refuses a landing whose rebase would change them.
 *
 * Before it looks for `main`'s worktree it refuses a shared Git config with
 * `core.bare = true` or a `core.worktree` that is not the checkout of the Git
 * directory, and names the repair.
 * Before the rebase it lists the commits to land, reconciles `--expect <n>`
 * mismatches only for verified copies of commits on `main`,
 * runs the repository's own `commit-msg` hook on every message (commits made
 * with `--no-verify` skipped it), and runs its hk `pre-push` hook over the
 * commits, where the Hook Baseline scans them for secrets. It also
 * stops when uncommitted or untracked files in `main`'s checkout overlap the
 * files the branch changes,
 * because the fast-forward would fail on them after the checks. A failed rebase
 * (a conflict or a failed `--each` command) is aborted, so the branch is left
 * as it was.
 * `--each` runs without the repository-local Git variables, such as `GIT_DIR`,
 * that `git rebase --exec` exports in a linked worktree. After
 * the rebase it refuses a branch that reverts recent commits on `main`, and
 * names small ones it reverts completely, except those approved individually
 * with `--allow-undo-commit` or together with `--allow-undo`, and
 * runs the read-only steps of the repository's hk `pre-commit` hook on the
 * files the branch changes (commits made with `--no-verify` skipped them too).
 *
 * The check defaults to land.check in devkit.toml. It runs as a shell command for a single argument
 * (`-- "a && b"`), as with `--each`; several arguments run as one program with
 * its arguments, without a shell. A failed check's error summarizes failures
 * and shows how to diagnose the check at the verified revision.
 * The check runs on every landing; land keeps no results to skip it, because
 * only the check knows what it reads besides the tree, so reuse belongs in the
 * check (an hk step with `cache = true`, or a retry script).
 *
 * `--each` and `--timeout` default to `each` and `timeout` in the `[land]` table of the repository's
 * `devkit.toml`.
 *
 * From the rebase to the fast-forward it holds the Land Lock of the
 * repository, so a second land waits instead of moving `main` under the
 * checks. With --no-rebase the branch must contain the starting main and
 * main must not move. Otherwise land rebases onto new commits and checks
 * again, `--retries <n>` times (default 1), and reports the commits that
 * arrived on `main`. Each step under the lock (the rebase with `--each`, the
 * pre-commit steps, the check) stops after `--timeout <min>` minutes (default
 * 15), so a hung step cannot hold the lock forever.
 *
 * After the fast-forward, in a Numbered Worktree that landed another branch, it
 * moves the Worktree Branch `<repository>-wtN` to the landed commit, switches
 * to it, and deletes the landed branch, so the next change does not start on a
 * branch named after the landed one. It leaves a Worktree Branch with commits
 * that `main` lacks, or one checked out elsewhere, and says why; a missing one
 * it creates.
 *
 * It then prints the `gh` commands that close the issues the
 * closing keywords of the landed messages name, removing the labels of
 * `remove-labels` in the `[land]` table, and the commands that list the open
 * issues they block; it does not run them.
 */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { PROGRESS_ENV } from "../capacity/progress.mjs";
import { breakingAcrossUnits, prePushResult, rejectedMessages } from "../commits/check.mjs";
import { CONFIG_FILE, loadConfig } from "../config.mjs";
import { git, listWorktrees, runGit, worktreeOf } from "../git.mjs";
import { indent, plural, tail } from "../text.mjs";
import { worktreeBranch } from "../worktree/worktree.mjs";
import {
  blockedCommand,
  closeCommand,
  closedIssues,
  issueName,
  openDependents,
} from "./closing-refs.mjs";
import { dirtyLines, statusEntries } from "./dirty.mjs";
import { reconcile, verifyReplay } from "./expected.mjs";
import { checkEvidence } from "./failures.mjs";
import {
  assertMain,
  assertMergeReady,
  currentMain,
  fastForward,
  MainMovedError,
} from "./fast-forward.mjs";
import { hostSnapshot, loadSampler } from "./host-snapshot.mjs";
import { acquireLandLock } from "./lock.mjs";
import { collectMetrics, openMetrics, startRound } from "./metrics.mjs";
import { landOutput } from "./output.mjs";
import { closeLandProgress, openLandProgress, relayLandProgress } from "./progress.mjs";
import { undoneBaseCommits } from "./revert-guard.mjs";
import { recordLand } from "./stats.mjs";
import { runStep, stopReason } from "./step.mjs";

const MAIN = "main";
const DEFAULT_TIMEOUT_MINUTES = 15;
const MAX_REVERSED_FILES = 20;

export const USAGE =
  'Usage: devkit land [--plan | --dry-run] [--expect <n>] [--no-rebase] [--each "<command>"] [--allow-undo | --allow-undo-commit <sha>...] [--json | --jsonl] [--compact] [--retries <n>] [--timeout <min>] [-- <check command...>]';

function parse(argv) {
  const separator = argv.indexOf("--");
  const check = separator === -1 ? undefined : argv.slice(separator + 1);
  let values;
  try {
    ({ values } = parseArgs({
      args: separator === -1 ? argv : argv.slice(0, separator),
      options: {
        plan: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "no-rebase": { type: "boolean", default: false },
        expect: { type: "string" },
        each: { type: "string" },
        "allow-undo-commit": { type: "string", multiple: true, default: [] },
        "allow-undo": { type: "boolean", default: false },
        json: { type: "boolean" },
        jsonl: { type: "boolean" },
        compact: { type: "boolean" },
        retries: { type: "string", default: "1" },
        timeout: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  if (values.json && values.jsonl) {
    const message = "Choose either --json or --jsonl; main unchanged.";
    throw Object.assign(new Error(message), { failure: { message } });
  }
  if (values["allow-undo"] && values["allow-undo-commit"].length) {
    throw new Error(`Choose either --allow-undo or --allow-undo-commit; main unchanged.\n${USAGE}`);
  }
  if (values.plan && values["dry-run"]) {
    throw new Error(`Choose either --plan or --dry-run; ${MAIN} unchanged.\n${USAGE}`);
  }
  if (values.expect !== undefined && !/^[1-9]\d*$/.test(values.expect)) {
    throw new Error(`--expect needs a positive number.\n${USAGE}`);
  }
  if (!/^\d+$/.test(values.retries)) {
    throw new Error(`--retries needs a number of 0 or more.\n${USAGE}`);
  }
  if (
    values.timeout !== undefined &&
    !(/^\d+(\.\d+)?$/.test(values.timeout) && Number(values.timeout) > 0)
  ) {
    throw new Error(`--timeout needs a positive number of minutes.\n${USAGE}`);
  }
  if (values.each !== undefined && !values.each.trim()) {
    throw new Error(`--each needs a command.\n${USAGE}`);
  }
  return {
    check,
    noRebase: values["no-rebase"],
    plan: values.plan,
    dryRun: values["dry-run"],
    expect: values.expect === undefined ? undefined : Number(values.expect),
    each: values.each,
    undoIds: values["allow-undo-commit"],
    allowUndo: values["allow-undo"],
    retries: Number(values.retries),
    timeout: values.timeout === undefined ? undefined : Number(values.timeout),
    compact: values.compact,
    json: values.json,
    jsonl: values.jsonl,
  };
}

/**
 * The uncommitted and untracked entries of the worktree at `target`, with
 * untracked files listed as `-u<untracked>` selects. An explicit mode
 * overrides `status.showUntrackedFiles = no`, which would hide them.
 */
function statusOf(target, untracked, pathspecs = []) {
  // Untrimmed: the status of a path changed only in the work tree starts with a space.
  const status = runGit([
    "-C",
    target,
    "--no-optional-locks",
    "status",
    "--porcelain",
    "-z",
    `-u${untracked}`,
    "--no-renames",
    "--",
    ...pathspecs,
  ]);
  if (status.error || status.status !== 0) {
    throw new Error(
      `git status failed in ${target}; ${MAIN} unchanged. Repair that worktree, then run land again.\n${tail(status.stderr || status.error?.message || "", 20)}`,
    );
  }
  return statusEntries(status.stdout);
}

/** The status lines of `entries` in the worktree at `root`, untracked ones dated. */
function entryLines(root, entries) {
  const mtimeOf = (path) => {
    try {
      return lstatSync(join(root, path)).mtimeMs;
    } catch {
      return undefined;
    }
  };
  return dirtyLines(entries, mtimeOf, Date.now()).join("\n");
}

/**
 * The status entries of the current worktree, split into the local-only files
 * that the `allow` patterns (Git glob pathspecs) name and the rest. A local-only
 * file is untracked or changed only in the work tree; a staged change to it is
 * on its way into a commit and blocks like any other. Git applies the patterns,
 * so an untracked directory that holds other files besides allowed ones stays
 * one blocking entry.
 */
function worktreeChanges(root, allow) {
  if (allow.length === 0) return { blocking: statusOf(root, "normal"), kept: [] };
  const allowed = statusOf(
    root,
    "all",
    allow.map((pattern) => `:(glob)${pattern}`),
  );
  const localOnly = ({ code }) => code === "??" || code[0] === " ";
  const others = statusOf(root, "normal", [
    ".",
    ...allow.map((pattern) => `:(exclude,glob)${pattern}`),
  ]);
  return {
    blocking: [...others, ...allowed.filter((entry) => !localOnly(entry))],
    kept: allowed.filter(localOnly),
  };
}

/**
 * Refuse a worktree with uncommitted or untracked files, other than the
 * local-only files that `allow` names, and name them. An untracked directory is
 * one entry, whose age is that of its own modification time, so a large
 * untracked tree does not fill the list. Returns the local-only files.
 */
function assertClean(when, allow, root) {
  const { blocking, kept } = worktreeChanges(root, allow);
  if (blocking.length === 0) return kept;
  const scope =
    allow.length > 0
      ? ` besides unstaged local-only files of land.allow-dirty in ${CONFIG_FILE}`
      : "";
  const unstage = allow.length > 0 ? ", unstage," : "";
  throw Object.assign(
    new Error(
      `The worktree has uncommitted or untracked files ${when}${scope}; commit${unstage} or remove them first (they may belong to another session). ${MAIN} unchanged.\n${indent(entryLines(root, blocking))}`,
    ),
    { failure: { code: "dirty-worktree" } },
  );
}

/** Match repository-relative status paths even with diff.relative set in a subdirectory. */
function changedPaths(...revisions) {
  // Keep both sides of renames and any leading whitespace in the first path.
  const diff = runGit([
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--no-relative",
    ...revisions,
    "--",
  ]);
  if (diff.error || diff.status !== 0) {
    throw new Error(
      `git diff failed; ${MAIN} unchanged. Check the revisions and run land again.\n${tail(diff.stderr || diff.error?.message || "", 20)}`,
    );
  }
  return diff.stdout.split("\0").filter(Boolean);
}

/**
 * Refuse a rebase that would change a local-only file: `git rebase --autostash`
 * could not apply its change again, or would overwrite the untracked file. Every
 * path the rebase can change differs between `HEAD` and `main`; the check also
 * refuses a path that only the branch changed, which the rebase keeps, because
 * telling the two apart is not worth the risk to the user's file.
 */
function assertKeptUntouched(allow, root) {
  if (allow.length === 0) return;
  const kept = worktreeChanges(root, allow).kept.map((entry) => entry.path);
  if (kept.length === 0) return;
  const changed = changedPaths("HEAD", MAIN);
  const touched = kept.filter((path) => changed.some((other) => overlaps(path, other)));
  if (touched.length > 0) {
    throw new Error(
      `The branch or ${MAIN} changes local-only files of land.allow-dirty in ${CONFIG_FILE}, so the rebase cannot keep them; ${MAIN} unchanged. Commit, move, or reset them, then run land again:\n${indent(touched.join("\n"))}`,
    );
  }
}

/** Whether one path is the other or lies inside it. */
const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/**
 * The uncommitted and untracked paths in `target` that the diff of `revisions`
 * also touches: these make `git merge --ff-only` refuse, other local changes do
 * not. `-uall` lists the files inside untracked directories, and `--no-renames`
 * lists both paths of a rename. A file where the other side has a directory
 * (`x` and `x/y`) blocks as well.
 */
function blockingChanges(target, ...revisions) {
  const changed = changedPaths(...revisions);
  return statusOf(target, "all")
    .map((entry) => entry.path)
    .filter((path) => changed.some((other) => overlaps(path, other)));
}

/** The advice and path list that end both errors about blocking changes. */
function blockingAdvice(paths) {
  return `Commit or move them there (they may belong to another session), then run land again:\n${indent(paths.join("\n"))}`;
}

/** The next step after a step that ran out of time. */
const TIMEOUT_ADVICE = `Find what hangs, or raise --timeout or land.timeout in ${CONFIG_FILE}, then run land again.`;

/**
 * Run the check commands of the hk `pre-commit` hook on the files that differ
 * from `main`. A repository without `hk.pkl` has no such steps.
 */
async function runPreCommit(timeout, log, env, root) {
  if (!existsSync(join(root, "hk.pkl"))) return;
  const args = ["exec", "--", "hk", "run", "pre-commit", "--check"];
  args.push("--from-ref", MAIN, "--to-ref", "HEAD");
  log(`→ pre-commit steps: mise ${args.join(" ")}`);
  const result = await runStep("mise", args, {
    timeoutMs: timeout * 60_000,
    env,
  });
  if (result.error) {
    throw new Error(`mise could not start: ${result.error.message}; ${MAIN} unchanged.`);
  }
  const stopped = stopReason(result, `${timeout} min`);
  if (stopped) {
    throw new Error(
      `The pre-commit steps were stopped: ${stopped}; ${MAIN} unchanged. ${result.timedOut ? TIMEOUT_ADVICE : "Run land again."}\n${tail(result.output, 40)}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `The pre-commit steps fail on the changed files; fix them, commit, and run land again. ${MAIN} unchanged.\n${tail(result.output, 40)}`,
    );
  }
}

/** Whether a rebase is stopped in this worktree. */
function rebaseInProgress() {
  return ["rebase-merge", "rebase-apply"].some((name) =>
    existsSync(git(["rev-parse", "--path-format=absolute", "--git-path", name])),
  );
}

/**
 * The repository-local variables to unset before `--each`, as git does before it
 * runs a command in another repository: config overrides stay.
 */
function repositoryVariables() {
  const kept = new Set(["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"]);
  return git(["rev-parse", "--local-env-vars"])
    .split("\n")
    .filter((name) => name && !kept.has(name));
}

/**
 * Rebase onto `main`; on failure abort the rebase and throw what stopped it.
 * `--each` runs once per commit, so the rebase may take the time limit once per
 * commit.
 */
async function rebase(each, timeout, onto, env) {
  // In a linked worktree `git rebase --exec` exports GIT_DIR, which sends the git
  // calls of the command, such as a test's `git init` of a fixture, to this
  // repository. The command runs in the worktree root, so git finds this
  // repository by discovery without the variables.
  const exec = each ? ["--exec", `unset ${repositoryVariables().join(" ")}; ${each}`] : [];
  const limit = each ? timeout * Number(git(["rev-list", "--count", `${MAIN}..HEAD`])) : timeout;
  // The worktree is clean but for local-only files. --autostash sets their
  // changes aside in a commit of its own, not on the stash stack that all
  // worktrees share, and applies them again after the rebase and its abort.
  const result = await runStep("git", ["rebase", "--autostash", onto, ...exec], {
    timeoutMs: limit * 60_000,
    env,
  });
  if (result.error) {
    throw new Error(`git could not start: ${result.error.message}; ${MAIN} unchanged.`);
  }
  const stopped = stopReason(result, each ? `${timeout} min per commit` : `${timeout} min`);
  if (result.status === 0) {
    if (!result.interrupted) return;
    throw new Error(
      `Land stopped: ${stopped}; ${MAIN} unchanged, this branch is rebased onto ${MAIN}. Run land again.`,
    );
  }
  const { output } = result;
  if (!rebaseInProgress()) {
    const command = `git rebase ${MAIN}${each ? ` --exec ${each}` : ""}`;
    const advice = stopped && result.timedOut ? TIMEOUT_ADVICE : "Run land again.";
    throw new Error(
      `${command} ${stopped ? `was stopped: ${stopped}` : "failed"}; ${MAIN} and this branch unchanged. ${advice}\n${tail(output, 40)}`,
    );
  }
  const conflicts = git(["diff", "--name-only", "--no-relative", "--diff-filter=U"]);
  const stoppedAt = git(["log", "-1", "--format=%h %s"]);
  let cause;
  let advice;
  if (stopped) {
    cause = `${each ? `\`${each}\` after ${stoppedAt}` : "The rebase"} was stopped: ${stopped}.`;
    advice = result.timedOut ? TIMEOUT_ADVICE : "Run land again.";
  } else if (conflicts) {
    cause = `Rebase conflicts in:\n${indent(conflicts)}`;
    advice = `Rebase onto ${MAIN} by hand, resolve them, and run land again.`;
  } else if (each) {
    cause = `\`${each}\` failed after ${stoppedAt}.`;
    advice = "Fix the failing check and run land again.";
  } else {
    cause = `Rebase onto ${MAIN} failed.`;
    advice = "Fix the cause and run land again.";
  }
  // Git's advice to continue is stale after an abort. End with the actual state.
  const failure = `${tail(output, 40)}\n${cause}`;
  try {
    git(["rebase", "--abort"]);
  } catch (error) {
    throw new Error(
      `${failure}\n${tail(error.message, 40)}\nCould not abort the rebase; ${MAIN} unchanged. Run git status before retrying land.`,
      { cause: error },
    );
  }
  throw new Error(
    `${failure}\nRebase onto ${MAIN} aborted; ${MAIN} and this branch unchanged. No rebase is pending. ${advice}`,
  );
}

function checkDiagnosis(args, { checked, mainBase, cwd }, contextLines) {
  const lines = [`Checked HEAD: ${checked}`, `Main base: ${mainBase}`, ...contextLines];
  // A diagnostic must not replace the original failure if Git cannot start.
  const directory = runGit(["rev-parse", "--sq-quote", cwd]);
  const command = runGit(["rev-parse", "--sq-quote", ...args]);
  if (directory.status !== 0 || command.status !== 0) {
    return [...lines, "Could not quote the command. Inspect the check output above."];
  }
  return [
    ...lines,
    "Diagnose only at this HEAD (local files and environment may differ):",
    `(cd ${directory.stdout.trim()} || exit 1; test "$(git rev-parse HEAD)" = ${checked} || { echo 'HEAD differs; check not run.' >&2; exit 1; }; exec ${command.stdout.trim()})`,
  ];
}

// The pipes hide the terminal from the check, so a terminal run keeps
// its colors through FORCE_COLOR.
async function runCheck({ check, compact, timeout, metrics, reporter }, context, log, env) {
  const shell = check.length === 1;
  if (process.stdout.isTTY) env.FORCE_COLOR = "1";
  if (metrics) env.DEVKIT_LAND_METRICS_FILE = metrics.path;
  // Do not let an inherited path hide the check's notices from land.
  delete env[PROGRESS_ENV];
  const progress = openLandProgress(context.common, log, reporter);
  if (progress) env[PROGRESS_ENV] = progress.path;
  // Windows reports zeroes rather than a load average.
  const load = process.platform === "win32" ? null : loadSampler();
  const timer = load ? setInterval(load.sample, 5_000).unref() : undefined;
  const relay = progress ? setInterval(() => relayLandProgress(progress), 100).unref() : undefined;
  const evidence = checkEvidence(context.common, env, compact, reporter);
  let result;
  let summary;
  try {
    result = await runStep(check[0], check.slice(1), {
      shell,
      timeoutMs: timeout * 60_000,
      stdin: "inherit",
      env,
      onOutput: evidence.output,
      streamLogs: reporter?.logs,
    });
  } finally {
    summary = evidence.finish(
      !result || result.error || result.timedOut || result.interrupted || result.status !== 0,
    );
    clearInterval(timer);
    clearInterval(relay);
    closeLandProgress(progress);
  }
  const stopped = stopReason(result, `${timeout} min`);
  if (result.error || stopped || result.status !== 0) {
    if (reporter) {
      const code = result.error
        ? "check-start"
        : result.timedOut
          ? "check-timeout"
          : stopped
            ? "check-interrupted"
            : "check-failed";
      throw Object.assign(new Error(code), {
        failure: { code, exitCode: result.status, signal: result.signal, ...summary },
      });
    }
    const headline = result.error
      ? `Check could not start: ${result.error.message}; ${MAIN} unchanged.`
      : stopped
        ? `Check stopped: ${stopped}; ${MAIN} unchanged. ${result.timedOut ? TIMEOUT_ADVICE : "Run land again."}`
        : `Check failed (exit ${result.status ?? result.signal}); ${MAIN} unchanged.`;
    const snapshot = result.error || result.interrupted ? [] : hostSnapshot(load);
    const args = shell ? ["/bin/sh", "-c", check[0]] : check;
    const diagnosis = checkDiagnosis(args, context, [...snapshot, ...summary]);
    throw new Error([headline, ...diagnosis].join("\n  "));
  }
}

function invalidApproval(id, message) {
  return Object.assign(new Error(message), {
    failure: { code: "invalid-undo-approval", approval: id, message },
  });
}

function approvedCommits(ids, base) {
  const approved = new Set();
  for (const id of ids) {
    // Resolve once across all object types. A tag must not authorize its target.
    const commit =
      id.length <= base.length && /^[a-f0-9]{4,}$/i.test(id)
        ? git(["rev-parse", `--disambiguate=${id.toLowerCase()}`])
        : "";
    if (!commit || commit.includes("\n") || git(["cat-file", "-t", commit]) !== "commit") {
      throw invalidApproval(
        id,
        `Invalid --allow-undo-commit ${id}; main unchanged. Use a unique hexadecimal commit ID from main (at least four digits).`,
      );
    }
    approved.add(commit);
  }
  assertApprovedOnMain(approved, base);
  return approved;
}

function assertApprovedOnMain(approved, base) {
  for (const commit of approved) {
    if (runGit(["merge-base", "--is-ancestor", commit, base]).status !== 0) {
      throw invalidApproval(
        commit,
        `Cannot verify --allow-undo-commit ${commit} on main. Nothing landed. Review main and remove stale approvals.`,
      );
    }
  }
}

const short = ({ commit, subject }) => `${commit.slice(0, 9)} ${subject}`;

function refusalEvidence({ commit, files, total, side }) {
  // Shared moves can give a commit a fractional count. Round only for reporting, after the guard has decided.
  const count = (value) => ({ ...value, undone: Number(value.undone.toFixed(2)) });
  return {
    commit,
    files: files.slice(0, MAX_REVERSED_FILES),
    omittedFiles: Math.max(0, files.length - MAX_REVERSED_FILES),
    total: count(total),
    ...(side && { side: count(side) }),
  };
}

function reversalLines(refused) {
  const { files, omittedFiles, total, side } = refusalEvidence(refused);
  const count = ({ undone, lines, name = "countable" }) =>
    `    ${undone}/${lines} ${name} lines reversed`;
  const output = [`  ${short(refused)}`, count(total)];
  if (side) output.push(count(side));
  for (const file of files) output.push(`    ${file}`);
  if (omittedFiles) output.push(`    … and ${omittedFiles} more`);
  return output;
}

function previewReversals(base, head, exclude, reporter, log) {
  let matches;
  let ancestor;
  try {
    ancestor = git(["merge-base", "--all", base, head]);
    // With criss-cross merges Git can pick either ancestor for a three-dot diff.
    if (ancestor && !ancestor.includes("\n")) matches = undoneBaseCommits(ancestor, exclude, head);
  } catch {
    // Failure of the advisory check must not change the result of a dry run.
  }
  if (!matches) {
    reporter?.warn("revert-preview-unavailable");
    log("! Revert preview unavailable. Check the common ancestor and Git history before landing.");
    return;
  }
  if (matches.length || base !== ancestor) {
    reporter?.warn("revert-preview", {
      behind: base !== ancestor,
      reverts: matches.map((match) => ({ ...refusalEvidence(match), kind: match.kind })),
    });
    if (matches.length) log("! Revert preview before approvals:");
    for (const match of matches) {
      log(
        [
          match.kind === "refused" ? "  Likely refusal:" : "  Small reversal:",
          ...reversalLines(match),
        ].join("\n"),
      );
    }
    log(
      base !== ancestor
        ? "  A rebase may change the result. Land checks again before landing."
        : "  Preview only. Land checks again before landing.",
    );
  }
}

function enforceReversals({ approved, revertExclude, reporter, unused }, noticed, log) {
  const base = currentMain();
  assertApprovedOnMain(approved, base);
  // Even an approved reversal can affect the move calculation for another commit.
  const matches = undoneBaseCommits(base, revertExclude);
  const unmatched = [...approved].filter(
    (commit) => !unused.has(commit) && !matches.some((match) => match.commit === commit),
  );
  if (unmatched.length) {
    for (const commit of unmatched) {
      unused.add(commit);
      log(
        `! Unused --allow-undo-commit ${commit}: no matching reversal. Review the approval before retrying.`,
      );
    }
  }
  const pending = matches.filter(({ commit }) => !approved.has(commit));
  const fresh = pending.filter(({ kind, commit }) => kind === "noticed" && !noticed.has(commit));
  if (fresh.length) {
    reporter?.warn("possible-revert");
    log(
      [
        `! The branch reverses all lines of these recent commits on ${MAIN}; read why they were made (git show <sha>) and keep the revert only if it is intended:`,
        ...fresh.map((entry) => `  ${short(entry)}\n    ${entry.files.join(", ")}`),
      ].join("\n"),
    );
    for (const { commit } of fresh) noticed.add(commit);
  }
  const refused = pending.filter(({ kind }) => kind === "refused");
  if (refused.length) {
    const message = [
      `The branch reverts most of these commits on ${MAIN}; ${MAIN} unchanged:`,
      ...refused.flatMap((entry) => [
        ...reversalLines(entry),
        `    If intentional: --allow-undo-commit ${entry.commit}`,
      ]),
      `A squash or amend onto a ${MAIN} that moved carries their reverse. Review with git show <sha>. Rebuild the branch on git merge-base HEAD ${MAIN} or approve only intentional reversals.`,
    ].join("\n");
    throw Object.assign(new Error(message), {
      failure: { code: "revert-guard", reverts: refused.map(refusalEvidence) },
    });
  }
}

/** The error of a failed fast-forward onto a `main` that did not move. */
function fastForwardError(target, checked, merge) {
  const blocking = blockingChanges(target, MAIN, checked);
  if (blocking.length > 0) {
    return new Error(
      `${MAIN} did not fast-forward: local changes in ${target} block the merge; ${MAIN} unchanged. ${blockingAdvice(blocking)}`,
    );
  }
  return new Error(
    `${MAIN} did not fast-forward; ${MAIN} unchanged. Run land again.\n${tail(`${merge.stdout}\n${merge.stderr}`, 20)}`,
  );
}

// Only measure opportunities. A matching path cannot prove that the omitted
// steps have no new readers on main, so never return a command to execute.
function shadowComparison(checked, policy) {
  try {
    const base = currentMain();
    const range = `${base.slice(0, 8)}..${checked.slice(0, 8)}`;
    if (runGit(["merge-base", "--is-ancestor", base, checked]).status !== 0) {
      return `${range}: main moved; no candidate`;
    }
    const diff = runGit([
      "diff",
      "--raw",
      "-z",
      "--no-renames",
      "--no-relative",
      "--no-ext-diff",
      "--ignore-submodules=none",
      base,
      checked,
      "--",
    ]);
    if (diff.status !== 0 || diff.error) return `${range}: diff unavailable; no candidate`;
    // A rename becomes two records. Require exactly one ordinary modification.
    const fields = diff.stdout.split("\0", 4);
    const [record, path] = fields;
    if (
      fields.length !== 3 ||
      fields[2] !== "" ||
      !/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(record)
    ) {
      return `${range}: not a single regular file edit; no candidate`;
    }
    const steps = policy["shadow-steps"];
    if (path === CONFIG_FILE) return `${range}: configuration changed; no candidate`;
    if (path !== policy["shadow-path"]) {
      return `${range}: outside pilot; no candidate`;
    }
    return `${range}: only ${JSON.stringify(path)} changed; would omit ${JSON.stringify(steps)}`;
  } catch (error) {
    return `main..${checked.slice(0, 8)}: comparison failed; no candidate. Check Git: ${error.message.split("\n")[0].slice(0, 160)}`;
  }
}

/**
 * Rebase onto `main`, check the result, and fast-forward `main` to it; repeat
 * while `main` moved during the check and retries are left. Returns the issues
 * the landed messages close, or null for a plan.
 */
async function rebaseCheckAndFastForward(options, log, attemptStats) {
  const { check, each, allowUndo, retries, timeout, branch, target, allow, worktree } = options;
  function begin(phase) {
    attemptStats.outcome = phase;
    options.phase(phase);
    options.reporter?.event("phase", { phase, attempt: attempt + 1 });
  }
  // A retry rebases again; name each small reverted commit only once.
  const noticed = new Set();
  const { base, expected } = options;
  let tip = expected?.head;
  // A failed command can itself have moved main. Keep its failure details
  // without claiming that the base stayed put.
  let guardedBase;
  function checkFailure(error) {
    if (guardedBase) {
      try {
        assertMain(guardedBase);
      } catch (moved) {
        const detail = error.message.replace(/main( and this branch)? unchanged/, "nothing landed");
        throw Object.assign(new Error(`${moved.message}\n${detail}`, { cause: moved }), {
          failure: error.failure,
        });
      }
    }
    throw error;
  }
  let attempt = 0;
  for (; ; attempt++) {
    const phaseEnv = startRound(options.metrics, attempt + 1);
    attemptStats.outcome = "validate";
    options.reporter?.event("phase", { phase: "validate", attempt: attempt + 1 });
    if (base) assertMain(base);
    guardedBase = base ?? (expected ? currentMain() : undefined);
    if (expected) {
      assertMergeReady(target);
      if (runGit(["merge-base", "--is-ancestor", expected.base, guardedBase]).status !== 0) {
        throw new MainMovedError(
          "main was rewritten again. Nothing landed. Review the branch and run land again.",
        );
      }
      if (git(["rev-parse", "HEAD"]) !== tip) {
        throw new Error(
          "HEAD moved before rebase; main unchanged. Review the branch and run land again.",
        );
      }
    }
    if (!base) {
      begin("rebase");
      const incoming = git(["rev-list", "--count", `HEAD..${MAIN}`]);
      assertKeptUntouched(allow, worktree);
      log(
        `→ rebase ${branch} onto ${MAIN} (${plural(Number(incoming), "new commit")} on ${MAIN})${each ? `, running \`${each}\` after each commit` : ""}`,
      );
      await rebase(each, timeout, guardedBase ?? MAIN, phaseEnv("rebase"));
      if (expected) {
        tip = git(["rev-parse", "HEAD"]);
        verifyReplay(guardedBase, tip, expected);
      }
    }

    if (!allowUndo) {
      begin("revert-guard");
      enforceReversals(options, noticed, log);
    }

    begin("pre-commit");
    await runPreCommit(timeout, log, phaseEnv("pre-commit"), worktree).catch(checkFailure);
    assertClean("after the pre-commit steps", allow, worktree);
    if (base) assertMain(base);
    const checked = git(["rev-parse", "HEAD"]);
    if (expected && checked !== tip) {
      throw new Error(
        "HEAD moved during pre-commit; main unchanged. Review the branch and run land again.",
      );
    }
    if (options.shadow)
      log(`→ shadow (check unchanged): ${shadowComparison(checked, options.shadow)}`);
    if (options.plan) return null;

    const mainBase = guardedBase ?? git(["merge-base", checked, "refs/heads/main"]);
    log(`→ check: ${check.join(" ")}`);
    begin("check");
    const started = performance.now();
    try {
      await runCheck(
        options,
        { checked, mainBase, cwd: process.cwd(), common: options.common },
        log,
        phaseEnv("check"),
      ).catch(checkFailure);
    } finally {
      attemptStats.checksMs.push(Math.round(performance.now() - started));
    }
    begin("post-check");
    if (base) assertMain(base);
    if (git(["rev-parse", "HEAD"]) !== checked) {
      throw new Error(`HEAD moved during the check; ${MAIN} unchanged. Run land again.`);
    }
    assertClean("after the check", allow, worktree);
    // Read before the fast-forward, which empties the range.
    const messages = git([
      "log",
      "-z",
      "--reverse",
      "--format=%B",
      `${guardedBase ?? MAIN}..${checked}`,
    ]);

    // A check can switch the target to a different branch at the same commit.
    if (
      worktreeOf(MAIN) !== target ||
      runGit(["-C", target, "symbolic-ref", "-q", "HEAD"]).stdout?.trim() !== `refs/heads/${MAIN}`
    ) {
      throw new Error(
        `${target} no longer has ${MAIN} checked out; ${MAIN} unchanged. Restore the checkout and run land again.`,
      );
    }
    begin("fast-forward");
    log(`→ fast-forward ${MAIN} in ${target}`);
    if (base && runGit(["merge-base", "--is-ancestor", base, checked]).status !== 0) {
      throw new Error(
        "Checked commit does not contain main; main unchanged. Run git rebase main and rerun verification.",
      );
    }
    let merge;
    try {
      merge = guardedBase
        ? await fastForward(
            target,
            guardedBase,
            checked,
            options.reporter ? () => options.reporter.warn("post-merge-failed") : log,
          )
        : runGit(["-C", target, "merge", "--ff-only", checked]);
    } catch (error) {
      if (!expected || !(error instanceof MainMovedError)) throw error;
    }
    if (merge?.status === 0) {
      attemptStats.outcome = "landed";
      if (options.reporter) options.reporter.commit = checked;
      return closedIssues(messages.split("\0"));
    }
    if (
      merge &&
      (guardedBase || runGit(["merge-base", "--is-ancestor", MAIN, checked]).status === 0)
    ) {
      throw fastForwardError(target, checked, merge);
    }
    attemptStats.mainMoved = true;
    attemptStats.outcome = "main-moved";
    const arrived = git(["log", "--oneline", "--reverse", `${checked}..${MAIN}`]);
    const moved = `${MAIN} moved during the check; these commits arrived:\n${indent(arrived)}`;
    if (attempt === retries) {
      throw new Error(
        `${MAIN} did not fast-forward: ${moved}\nThe checked commit lacks them, so this branch is not landed${retries > 0 ? ` after ${retries === 1 ? "1 retry" : `${retries} retries`}` : ""}. Run land again.`,
      );
    }
    options.reporter?.event("retry", { reason: "main-moved", attempt: attempt + 2 });
    log(`→ ${moved}\n→ retry ${attempt + 1} of ${retries}: rebase and check again`);
  }
}

/**
 * Move the Worktree Branch of this Numbered Worktree to the landed commit,
 * switch to it, and delete the landed branch. `main` is landed by now, so a
 * failure only warns. The Worktree Branch moves before the switch, so the switch
 * changes no file; a ref update that names the old commit leaves a branch that
 * moved meanwhile alone.
 */
function returnToWorktreeBranch(landed, log, reporter, worktree) {
  const stay = `the worktree stays on ${landed}`;
  /** @type {string | null} */
  let own = null;
  let old;
  let moved = false;
  try {
    const worktrees = listWorktrees();
    own = worktreeBranch(worktree, worktrees);
    if (!own || own === landed) return;
    const ref = `refs/heads/${own}`;
    old = runGit(["rev-parse", "--verify", "--quiet", ref]).stdout.trim();
    const landedCommit = git(["rev-parse", "HEAD"]);
    if (old) {
      const elsewhere = worktrees.find((worktree) => worktree.branch === own);
      if (elsewhere) {
        reporter?.warn("worktree-branch-busy");
        log(
          `! The Worktree Branch ${own} is checked out in ${elsewhere.path}; ${stay}. Switch that worktree to another branch, then run git switch ${own} here.`,
        );
        return;
      }
      if (runGit(["merge-base", "--is-ancestor", old, landedCommit]).status !== 0) {
        reporter?.warn("worktree-branch-diverged");
        log(
          `! The Worktree Branch ${own} has commits that ${MAIN} lacks, so land leaves it; ${stay}. Land or move them, then run git switch ${own}.`,
        );
        return;
      }
      git(["update-ref", "-m", `devkit land: ${landed}`, ref, landedCommit, old]);
      moved = true;
    }
    // A failing post-checkout hook sets the exit status of a switch that happened.
    const switched = runGit(["switch", ...(old ? [] : ["-c"]), own]);
    if (git(["branch", "--show-current"]) !== own) {
      throw new Error(tail(`${switched.stdout}\n${switched.stderr}`, 20));
    }
  } catch (error) {
    reporter?.warn("worktree-switch-failed");
    const name = own ?? "<repository>-wtN";
    log(
      `! Could not switch to the Worktree Branch ${name}${moved ? `, which now points at ${MAIN}` : ""}; ${MAIN} is landed, ${stay}. Fix the cause, then run git switch ${name}.\n${indent(error.message)}`,
    );
    return;
  }
  log(`→ ${old ? "switched to" : "created and switched to"} the Worktree Branch ${own} at ${MAIN}`);
  // `git branch -d` compares a branch that tracks a remote one with its
  // upstream, which lacks the rebased commits, so land checks `main` itself.
  if (runGit(["merge-base", "--is-ancestor", landed, MAIN]).status !== 0) {
    reporter?.warn("branch-kept");
    log(`! ${landed} has commits that ${MAIN} lacks, so land keeps it; land them, then delete it.`);
    return;
  }
  const deleted = runGit(["branch", "-D", landed]);
  if (deleted.status === 0) log(`→ deleted ${landed}, which ${MAIN} contains`);
  else {
    reporter?.warn("branch-delete-failed");
    log(
      `! Could not delete ${landed}; delete it with git branch -D ${landed}.\n${indent(tail(deleted.stderr, 20))}`,
    );
  }
}

const real = (path) => (existsSync(path) ? realpathSync(path) : path);

/**
 * The damage that a `git init` with a hook's inherited `GIT_DIR` leaves in the
 * config every worktree shares (jdx/hk#1888), one line each with its repair:
 * `core.bare = true` hides the main checkout, so no worktree has `main`, and a
 * `core.worktree` makes the main checkout, and so the fast-forward, work on the
 * files of another folder, often a linked worktree that is gone by now. Only a
 * Git directory `<dir>/.git` is checked, whose checkout is `<dir>`.
 */
function sharedConfigDamage(common) {
  if (basename(common) !== ".git") return [];
  const checkout = dirname(common);
  const config = join(common, "config");
  const get = (key) => runGit(["config", "--file", config, "--get", key]).stdout.trim();
  const damage = [];
  if (get("core.bare") === "true") {
    damage.push(
      `core.bare = true, though ${checkout} is a checkout: git config --file "${config}" core.bare false`,
    );
  }
  const worktree = get("core.worktree");
  if (worktree && real(resolve(common, worktree)) !== real(checkout)) {
    damage.push(
      `core.worktree = ${worktree}, not the checkout ${checkout}: git config --file "${config}" --unset core.worktree`,
    );
  }
  return damage;
}

function refusal(code, message) {
  return Object.assign(new Error(message), { failure: { code } });
}

function checkCommits(log, reporter, worktree) {
  const { rejected } = rejectedMessages([`${MAIN}..HEAD`], worktree);
  if (rejected.length > 0) {
    throw refusal(
      "commit-message",
      `The commit-msg hook rejects these messages; reword them (git rebase -i ${MAIN}) and run land again. ${MAIN} unchanged.\n${rejected.join("\n")}`,
    );
  }
  const prePush = prePushResult(MAIN, "HEAD", worktree);
  if (prePush.failure) {
    throw refusal(
      "pre-push",
      `The pre-push hook rejects the commits; fix the commits that it names (git rebase -i ${MAIN}), rotate a leaked secret, and run land again. ${MAIN} unchanged.\n${prePush.failure}`,
    );
  }
  if (prePush.skipped) {
    reporter?.warn("pre-push-skipped");
    log(`! ${prePush.skipped}`);
  }
  const unitWarning = breakingAcrossUnits(MAIN, "HEAD", worktree);
  if (unitWarning) {
    reporter?.warn("breaking-across-units");
    log(`! ${unitWarning}`);
  }
}

export async function land(argv, log = console.log) {
  const started = performance.now();
  let reporter;
  const stats = { outcome: "invalid-options" };
  try {
    const options = parse(argv);
    reporter = landOutput(options, log);
    stats.outcome = "preflight";
    reporter?.event("phase", { phase: "preflight" });
    const issueFollowUp = await execute(
      { ...options, reporter },
      reporter ? () => {} : log,
      stats,
      started,
    );
    reporter?.finish({
      outcome: options.dryRun ? "dry-run" : options.plan ? "planned" : "landed",
      commit: reporter.commit,
      issueFollowUp,
    });
  } catch (error) {
    if (stats.outcome === "invalid-options") {
      // Parsing failed before we had values. Only look at Land's own flags.
      const separator = argv.indexOf("--");
      const flags = separator < 0 ? argv : argv.slice(0, separator);
      reporter = landOutput(
        { json: flags.includes("--json"), jsonl: flags.includes("--jsonl"), compact: true },
        log,
      );
    }
    if (!reporter) throw error;
    process.exitCode = 1;
    reporter.fail(stats.outcome, error.failure, stats.mainMoved);
  }
}

async function execute(options, log, stats, started) {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  Object.assign(stats, {
    mainMoved: false,
    selection: options.check ? "override" : "configured",
    checksMs: [],
    lockMs: null,
  });
  try {
    return await runLand(options, log, common, stats);
  } catch (error) {
    if (error instanceof MainMovedError || error.cause instanceof MainMovedError) {
      stats.mainMoved = true;
      stats.outcome = "main-moved";
    }
    throw error;
  } finally {
    if (!options.plan && !options.dryRun) log(recordLand(common, stats, started, options.reporter));
  }
}

async function runLand(options, log, common, stats) {
  const worktree = git(["rev-parse", "--show-toplevel"]);
  const defaults = loadConfig(worktree).land;
  const check = options.check ?? [defaults.check];
  if (!check[0]?.trim()) {
    throw refusal(
      "check-required",
      `A non-empty check is required; ${MAIN} unchanged. Set land.check in ${CONFIG_FILE} or pass a command after --.\n${USAGE}`,
    );
  }
  const { dryRun, expect = dryRun ? undefined : 1 } = options;
  const each = options.each ?? defaults.each;
  const timeout = options.timeout ?? defaults.timeout ?? DEFAULT_TIMEOUT_MINUTES;
  const branch = git(["branch", "--show-current"]);
  if (!branch || branch === MAIN) {
    throw refusal(
      "invalid-branch",
      `Run land on a worktree branch other than ${MAIN}, not ${branch || "a detached HEAD"}.`,
    );
  }
  const damage = sharedConfigDamage(common);
  if (damage.length > 0) {
    throw refusal(
      "git-config",
      [
        `The Git config that all worktrees share is damaged, as by a git init that inherited a hook's GIT_DIR; repair it and run land again. ${MAIN} unchanged.`,
        ...damage,
      ].join("\n  "),
    );
  }
  const base = options.noRebase ? currentMain() : undefined;
  stats.worktree = basename(worktree);
  const target = worktreeOf(MAIN);
  if (!target) throw refusal("missing-main", `No worktree has ${MAIN} checked out.`);
  const allow = defaults["allow-dirty"] ?? [];
  const kept = assertClean("before landing", allow, worktree);
  if (kept.length > 0) {
    log(
      `→ keep local-only files of land.allow-dirty out of the landing:\n${indent(entryLines(worktree, kept))}`,
    );
  }

  const start = base ?? currentMain();
  const approved = approvedCommits(options.undoIds, start);
  const head = git(["rev-parse", "HEAD"]);
  const commits = git([
    "log",
    "--no-show-signature",
    "--oneline",
    "--reverse",
    `${start}..${head}`,
  ]);
  const count = commits ? commits.split("\n").length : 0;
  if (count === 0) throw refusal("no-commits", `${branch} has no commits ahead of ${MAIN}.`);
  if (options.plan && !base) {
    log(`→ plan: rebase ${branch} for real, but do not fast-forward ${MAIN}.`);
  }
  if (dryRun || options.plan) log(`→ check (will not run): ${check.join(" ")}`);
  const action = dryRun ? "dry-run" : options.plan ? "plan" : "land";
  const listing = `→ ${action} ${plural(count, "commit")}:\n${indent(commits)}`;
  let expected;
  if (expect !== undefined && count !== expect) {
    try {
      expected = reconcile(start, head, expect, count, options.noRebase);
    } catch (error) {
      log(listing);
      throw Object.assign(error, { failure: { code: "commit-count" } });
    }
    const labels = (entries) => indent(entries.map(({ label }) => label).join("\n"));
    log(
      `→ rebase would skip ${plural(expected.skipped.length, "commit")} already on main:\n${labels(expected.skipped)}`,
    );
    log(`→ ${action} ${plural(expect, "commit")}:\n${labels(expected.intended)}`);
  } else {
    log(listing);
  }

  if (base && runGit(["merge-base", "--is-ancestor", base, "HEAD"]).status !== 0) {
    stats.outcome = "behind-main";
    throw new Error(
      `${branch} does not contain main at ${base}; main and this branch unchanged. Run git rebase main, rerun verification, then run land again.`,
    );
  }
  if (base) {
    assertMergeReady(target);
    if (each) {
      throw refusal(
        "each-without-rebase",
        "--no-rebase cannot run --each or land.each; main and this branch unchanged. Run all checks inside land without --no-rebase.",
      );
    }
  }
  if (expected) assertMergeReady(target);
  if (dryRun) previewReversals(start, head, defaults["revert-exclude"], options.reporter, log);
  else checkCommits(log, options.reporter, worktree);

  // Checked before the rebase, so neither it nor the checks run for a landing
  // whose fast-forward would fail. The rebase can only drop paths whose change
  // main already has, so this check may refuse too often but never too rarely.
  const blocking = blockingChanges(target, `${base ?? MAIN}...HEAD`);
  if (blocking.length > 0) {
    throw refusal(
      "overlap",
      `Local changes in ${target} overlap files the branch changes, so ${MAIN} cannot fast-forward; ${MAIN} unchanged. ${blockingAdvice(blocking)}`,
    );
  }

  if (dryRun) {
    if (!base) assertKeptUntouched(allow, worktree);
    if (base) assertMain(base);
    log(
      `→ would ${base ? `verify ${branch}` : `rebase ${branch} onto ${MAIN}`}${each ? ` with --each "${each}"` : ""} and fast-forward ${MAIN} in ${target}.`,
    );
    log("✓ Dry run complete. No hooks or checks ran; both worktrees unchanged.");
    return;
  }

  if (process.env.DEVKIT_CAPACITY_ACTIVE === "1") {
    throw refusal(
      "capacity-active",
      `Cannot acquire the Land Lock while DEVKIT_CAPACITY_ACTIVE=1 (inside a capacity reservation); ${MAIN} and this branch unchanged. Run land outside the capacity reservation, then run land again.`,
    );
  }
  const lockPath = join(common, "devkit-land.lock");
  stats.outcome = "lock";
  options.reporter?.event("phase", { phase: "lock" });
  const waiting = performance.now();
  let lock;
  try {
    lock = await acquireLandLock(
      lockPath,
      {
        branch,
        worktree,
        timeout,
        onWait: () => options.reporter?.event("wait", { resource: "land-lock" }),
        onPosition: (position) => options.reporter?.event("queue", position),
      },
      log,
    );
  } finally {
    stats.lockMs = Math.round(performance.now() - waiting);
  }
  let issues;
  let metrics;
  const unused = new Set();
  try {
    if (!options.plan) metrics = openMetrics(common, options.reporter);
    issues = await rebaseCheckAndFastForward(
      {
        ...options,
        shadow:
          !options.check && defaults["shadow-path"] && defaults["shadow-steps"]?.length
            ? defaults
            : undefined,
        expected,
        base,
        check,
        each,
        timeout,
        branch,
        target,
        worktree,
        allow,
        approved,
        unused,
        revertExclude: defaults["revert-exclude"],
        metrics,
        common,
        phase: lock.phase,
      },
      log,
      stats,
    );
  } finally {
    lock.release();
    // Machine output emits each warning once, including approvals first unused on a retry.
    if (unused.size) options.reporter?.warn("unused-undo-approval", { commits: [...unused] });
    if (metrics) Object.assign(stats, collectMetrics(metrics));
  }
  if (issues === null) {
    log(`✓ Plan complete. Check skipped; ${MAIN} not fast-forwarded.`);
    return;
  }
  log(`✓ ${MAIN} is at ${git(["rev-parse", "--short", MAIN])}`);
  returnToWorktreeBranch(branch, log, options.reporter, worktree);
  const labels = defaults["remove-labels"] ?? [];
  if (options.reporter) return { issues, removeLabels: labels, openDependents };
  if (issues.length > 0) {
    log(
      [
        `→ landed commits close ${issues.map(issueName).join(", ")}; comment on each issue with the outcome and its impact, then close it:`,
        ...issues.map((issue) => `  ${closeCommand(issue, labels)}`),
        "→ list the open issues they block; for each, draft a comment on what shipped (ADR, release, consequences for consumers) and post it once the user agrees:",
        ...issues.map((issue) => `  ${blockedCommand(issue)}`),
      ].join("\n"),
    );
  }
}
