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

import { git, runGit } from "../git.mjs";
import { indent, plural, tail } from "../text.mjs";

export const USAGE = "Usage: devkit commits check --from <commit> [--to <commit>]";

const hasHk = () => existsSync(join(git(["rev-parse", "--show-toplevel"]), "hk.pkl"));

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
export function rejectedMessages(revisions) {
  const shas = git(["rev-list", "--reverse", "--no-merges", ...revisions])
    .split("\n")
    .filter(Boolean);
  const hk = hasHk();
  const directory = mkdtempSync(join(tmpdir(), "devkit-commits-"));
  try {
    const rejected = shas.flatMap((sha) => {
      const file = join(directory, sha);
      writeFileSync(file, git(["log", "-1", "--format=%B", sha]));
      const result = runHook(file, hk);
      if (result.status === 0) return [];
      const subject = git(["log", "-1", "--format=%h %s", sha]);
      return [`${subject}\n${indent(tail(`${result.stdout}\n${result.stderr}`, 15))}`];
    });
    return { count: shas.length, rejected };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Run the hk `pre-push` hook over `from..to`, as a push of these commits would.
 * Returns `{ failure }` with the end of the hook's output when it rejects the
 * range, `{ skipped }` with the reason when no hook ran, or `{}`.
 */
export function prePushResult(from, to) {
  if (!hasHk()) return { skipped: "No hk.pkl, so no pre-push hook ran." };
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

const isCommit = (ref) =>
  runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0;

export function commitsCheck(argv, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { from: { type: "string" }, to: { type: "string", default: "HEAD" } },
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
  if (!isCommit(values.from)) {
    log(`! ${values.from || "--from"} is not a commit here; checking only ${values.to}.`);
    revisions = ["-1", values.to];
    from = isCommit(`${values.to}^`) ? `${values.to}^` : undefined;
  }
  const { count, rejected } = rejectedMessages(revisions);
  const prePush =
    from === undefined
      ? { skipped: `${values.to} is a root commit, so no pre-push hook ran.` }
      : prePushResult(from, values.to);
  const errors = [];
  if (rejected.length > 0) {
    errors.push(
      `The commit-msg hook rejects ${rejected.length} of ${plural(count, "commit message")}:\n${rejected.join("\n")}`,
    );
  } else {
    log(`✓ The commit-msg hook accepts ${plural(count, "commit message")}.`);
  }
  if (prePush.failure) {
    errors.push(
      `The pre-push hook rejects ${from}..${values.to}; remove what it names from these commits (git rebase -i ${from}) and rotate a leaked secret:\n${prePush.failure}`,
    );
  } else if (prePush.skipped) {
    log(`! ${prePush.skipped}`);
  } else {
    log(`✓ The pre-push hook accepts ${from}..${values.to}.`);
  }
  if (errors.length > 0) throw new Error(errors.join("\n"));
}
