/**
 * Check the commits of a range against the repository's own hooks, the single
 * source of their rules: every message against the `commit-msg` hook, and the
 * range against the hk `pre-push` hook, where the Hook Baseline scans every
 * commit for secrets. The local hooks only cover commits made with the hooks
 * installed and without `--no-verify`; this covers a range, for landing and
 * for CI.
 *
 * In a repository with `hk.pkl` the hooks run as `hk run` through mise, so they
 * need no installed Git hooks; otherwise the `commit-msg` hook runs as
 * `git hook run` and no `pre-push` hook runs, because Git's needs a remote and
 * the pushed refs.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { miseExec, outputTail } from "../mise.mjs";
import { releaseUnits } from "../release/units.mjs";
import { indent, plural, tail } from "../text.mjs";

export const USAGE =
  "Usage: devkit commits check --from <commit> [--to <commit>] [--strict] [--json]";

const hasHk = (root) => existsSync(join(root, "hk.pkl"));

function runHk(args) {
  const result = spawnSync("mise", ["exec", "--", "hk", "run", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // A pre-push hook reads the pushed refs from stdin; --from-ref and --to-ref replace them.
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw new Error(`mise could not start: ${result.error.message}`);
  return result;
}

function runHook(file, hk) {
  if (!hk) return runGit(["hook", "run", "--ignore-missing", "commit-msg", "--", file]);
  return runHk(["commit-msg", file]);
}

/** The non-merge commits of `revisions` (rev-list arguments) whose message the hook rejects. */
export function rejectedMessages(revisions, root) {
  const shas = git(["rev-list", "--reverse", "--no-merges", ...revisions])
    .split("\n")
    .filter(Boolean);
  const hk = hasHk(root);
  const directory = mkdtempSync(join(tmpdir(), "devkit-commits-"));
  try {
    const commits = [];
    const rejected = shas.flatMap((sha) => {
      const file = join(directory, sha);
      writeFileSync(file, git(["log", "-1", "--format=%B", sha]));
      const result = runHook(file, hk);
      if (result.status === 0) return [];
      commits.push(sha);
      const subject = git(["log", "-1", "--format=%h %s", sha]);
      return [`${subject}\n${indent(tail(`${result.stdout}\n${result.stderr}`, 15))}`];
    });
    return { count: shas.length, rejected, commits };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Run the hk `pre-push` hook over `from..to`, as a push of these commits would.
 * Returns `{ failure }` with the end of the hook's output when it rejects the
 * range, `{ skipped }` with the reason when no hook ran, or `{}`.
 */
export function prePushResult(from, to, root) {
  if (!hasHk(root)) return { skipped: "No hk.pkl, so no pre-push hook ran." };
  const result = runHk(["pre-push", "--from-ref", from, "--to-ref", to]);
  if (result.status === 0) return {};
  const output = `${result.stdout}\n${result.stderr}`;
  // A repository whose hk.pkl predates the Hook Baseline's pre-push hook.
  if (/Hook 'pre-push' not found/.test(output)) {
    return {
      skipped:
        "hk.pkl has no pre-push hook, so no secret scan ran; import a Hook Baseline that has one.",
    };
  }
  return { failure: indent(tail(output, 15)) };
}

/**
 * A warning about the commits of `from..to` that git-cliff counts as breaking
 * for more than one Release Unit, so each of those units gets a major release,
 * or undefined. git-cliff decides both what is breaking and which unit a
 * commit counts for, as the release preparation does. A repository with one
 * unit runs no git-cliff. The check only advises, so a failure of it, such as
 * an invalid devkit.toml or a git-cliff that fails, is a warning too.
 */
export function breakingAcrossUnits(from, to, root) {
  let unitsOf;
  try {
    unitsOf = breakingUnits(from, to, root);
  } catch (error) {
    return `No commit was checked for breaking more than one Release Unit:\n${indent(error.message)}`;
  }
  const commits = [...unitsOf]
    .filter(([, names]) => names.length > 1)
    .map(([sha, names]) => `${git(["log", "-1", "--format=%h %s", sha])} (${names.join(", ")})`);
  if (commits.length === 0) return undefined;
  return `These breaking commits count for several Release Units, and each of them gets a major release; split a commit that breaks only one unit (git rebase -i ${from}):\n${indent(commits.join("\n"))}`;
}

/** The names of the Release Units each breaking commit of `from..to` counts for, by SHA. */
function breakingUnits(from, to, root) {
  const units = releaseUnits(loadConfig(root).release);
  const unitsOf = new Map();
  if (units.length < 2) return unitsOf;
  for (const unit of units) {
    const result = miseExec(["git-cliff", `${from}..${to}`, "--context", ...unit.cliffArgs], {
      cwd: root,
      env: unit.cliffEnv,
    });
    if (result.status !== 0) throw new Error(`git-cliff failed:\n${outputTail(result)}`);
    let releases;
    try {
      releases = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`git-cliff printed no JSON context: ${error.message}`, { cause: error });
    }
    for (const release of releases) {
      for (const commit of release.commits ?? []) {
        if (commit.breaking) unitsOf.set(commit.id, [...(unitsOf.get(commit.id) ?? []), unit.name]);
      }
    }
  }
  return unitsOf;
}

const isCommit = (ref) =>
  runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0;

export function commitsCheck(argv, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        from: { type: "string" },
        to: { type: "string", default: "HEAD" },
        strict: { type: "boolean" },
        json: { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  if (values.from === undefined) throw new Error(USAGE);
  if (!isCommit(values.to)) throw new Error(`Unknown commit: ${values.to}`);
  // A new branch's push names no previous tip (all zeros), and a shallow or
  // rewritten history may lack it; then only the tip can be checked. A root
  // commit has no parent to start the pre-push range from.
  let revisions = [`${values.from}..${values.to}`];
  let from = values.from;
  const tipOnly = !isCommit(values.from);
  if (tipOnly) {
    const missing = `${values.from || "--from"} is not a commit here`;
    if (values.strict && !/^(?:0{40}|0{64})$/.test(values.from)) {
      throw new Error(`${missing}; no hooks ran. Fetch the missing history or correct --from.`);
    }
    if (!values.json) log(`! ${missing}; checking only ${values.to}.`);
    revisions = ["-1", values.to];
    from = isCommit(`${values.to}^`) ? `${values.to}^` : undefined;
  }
  const root = git(["rev-parse", "--show-toplevel"]);
  const { count, rejected } = rejectedMessages(revisions, root);
  const prePush =
    from === undefined
      ? { skipped: `${values.to} is a root commit, so no pre-push hook ran.` }
      : prePushResult(from, values.to, root);
  const unitWarning = from === undefined ? undefined : breakingAcrossUnits(from, values.to, root);
  if (values.json) {
    const ok = rejected.length === 0 && prePush.failure === undefined;
    log(
      JSON.stringify({
        ok,
        from: values.from,
        to: values.to,
        tipOnly,
        count,
        rejected,
        prePush,
        unitWarning: unitWarning ?? null,
      }),
    );
    if (!ok) process.exitCode = 1;
    return;
  }
  const errors = [];
  if (rejected.length > 0) {
    errors.push(
      `The commit-msg hook rejects ${rejected.length} of ${plural(count, "commit message")}:\n${rejected.join("\n")}`,
    );
  } else {
    log(`✓ The commit-msg hook accepts ${plural(count, "commit message")}.`);
  }
  if (prePush.failure !== undefined) {
    errors.push(
      `The pre-push hook rejects ${from}..${values.to}; remove what it names from these commits (git rebase -i ${from}) and rotate a leaked secret:\n${prePush.failure}`,
    );
  } else if (prePush.skipped) {
    log(`! ${prePush.skipped}`);
  } else {
    log(`✓ The pre-push hook accepts ${from}..${values.to}.`);
  }
  if (unitWarning) log(`! ${unitWarning}`);
  if (errors.length > 0) throw new Error(errors.join("\n"));
}
