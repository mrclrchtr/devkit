/**
 * Check commit messages against the repository's own `commit-msg` hook, the
 * single source of its message rules. The local hook only covers commits made
 * with the hooks installed and without `--no-verify`; this covers a range, for
 * landing and for CI.
 *
 * In a repository with `hk.pkl` the hook runs as `hk run commit-msg` through
 * mise, so it needs no installed Git hooks; otherwise as `git hook run`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { git, runGit } from "../git.mjs";
import { indent, plural, tail } from "../text.mjs";

export const USAGE = "Usage: devkit commits check --from <commit> [--to <commit>]";

function runHook(file, hk) {
  if (!hk) return runGit(["hook", "run", "--ignore-missing", "commit-msg", "--", file]);
  const result = spawnSync("mise", ["exec", "--", "hk", "run", "commit-msg", file], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`mise could not start: ${result.error.message}`);
  return result;
}

/** The non-merge commits of `revisions` (rev-list arguments) whose message the hook rejects. */
export function rejectedMessages(revisions) {
  const shas = git(["rev-list", "--reverse", "--no-merges", ...revisions])
    .split("\n")
    .filter(Boolean);
  const hk = existsSync(join(git(["rev-parse", "--show-toplevel"]), "hk.pkl"));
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
  // rewritten history may lack it; then only the tip can be checked.
  let revisions = [`${values.from}..${values.to}`];
  if (!isCommit(values.from)) {
    log(`! ${values.from || "--from"} is not a commit here; checking only ${values.to}.`);
    revisions = ["-1", values.to];
  }
  const { count, rejected } = rejectedMessages(revisions);
  if (rejected.length > 0) {
    throw new Error(
      `The commit-msg hook rejects ${rejected.length} of ${plural(count, "commit message")}:\n${rejected.join("\n")}`,
    );
  }
  log(`✓ The commit-msg hook accepts ${plural(count, "commit message")}.`);
}
