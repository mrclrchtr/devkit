import { spawn } from "node:child_process";
import { once } from "node:events";

import { git, runGit } from "../git.mjs";
import { tail } from "../text.mjs";

export function currentMain() {
  const ref = runGit(["rev-parse", "--verify", "refs/heads/main"]);
  if (ref.status !== 0) {
    throw new Error(
      "Cannot resolve local main. Nothing landed. Restore and check out main, then rerun verification.",
    );
  }
  return ref.stdout.trim();
}

export class MainMovedError extends Error {}

export function assertMain(expected) {
  const actual = currentMain();
  if (actual !== expected) {
    throw new MainMovedError(
      `main moved: expected ${expected}, found ${actual}. Nothing landed. Run git rebase main, rerun verification, then run land again.`,
    );
  }
}

/** Plumbing does not enforce the policy and operation checks of git merge. */
export function assertMergeReady(target) {
  for (const ref of ["MERGE_HEAD", "CHERRY_PICK_HEAD"]) {
    if (runGit(["-C", target, "rev-parse", "--verify", "-q", ref]).status === 0) {
      throw Object.assign(
        new Error(
          `${ref} exists in ${target}; main unchanged. Finish or abort the operation before landing.`,
        ),
        { failure: { code: "merge-in-progress" } },
      );
    }
  }
  if (
    git([
      "-C",
      target,
      "config",
      "--type=bool",
      "--default=false",
      "--get",
      "merge.verifySignatures",
    ]) !== "false"
  ) {
    throw Object.assign(
      new Error(
        "Guarded landing cannot enforce merge.verifySignatures; main unchanged. Rebase manually to remove any copies, then run all checks inside land without --no-rebase for Git signature verification.",
      ),
      { failure: { code: "merge-signatures" } },
    );
  }
}

/**
 * merge --ff-only accepts a different ancestor. Prepare a conditional ref update
 * instead: Git locks main and verifies its old value before we touch the checkout.
 * A two-tree read carries unrelated local edits forward, like a fast-forward merge.
 */
export async function fastForward(target, base, checked, log) {
  const transaction = spawn("git", ["update-ref", "-m", "devkit land: fast-forward", "--stdin"], {
    cwd: target,
  });
  const closed = once(transaction, "close");
  let stderr = "";
  let stdout = "";
  let checkout;
  let refusal;
  // Git can close the pipe on a failed prepare. Report its diagnostic below.
  transaction.stdin.on("error", (error) => (stderr += error.message));
  transaction.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  transaction.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
    if (!stdout.endsWith("prepare: ok\n")) return;
    try {
      if (
        runGit(["-C", target, "symbolic-ref", "-q", "HEAD"]).stdout?.trim() !== "refs/heads/main"
      ) {
        throw new Error(
          `The checkout in ${target} changed; main unchanged. Restore the main checkout and run land again.`,
        );
      }
      assertMergeReady(target);
      // Refresh stat-only changes without staging edits. Dirty paths give exit 1.
      runGit(["-C", target, "update-index", "-q", "--refresh"]);
    } catch (error) {
      refusal = error;
      transaction.stdin.end("abort\n");
      return;
    }
    checkout = runGit(["-C", target, "read-tree", "-u", "-m", base, checked]);
    transaction.stdin.end(checkout.status === 0 ? "commit\n" : "abort\n");
  });
  transaction.stdin.write(
    `start\nupdate refs/heads/main ${checked} ${base}\nupdate ORIG_HEAD ${base}\nprepare\n`,
  );
  await closed;
  if (refusal) throw refusal;
  if (!checkout) {
    assertMain(base);
    throw new Error(`Could not lock main; main unchanged. Run land again.\n${tail(stderr, 20)}`);
  }
  if (checkout.status !== 0) return checkout;
  if (!stdout.endsWith("commit: ok\n")) {
    throw new Error(
      `Could not confirm the update of main after updating its checkout. Inspect git status and git log in ${target} before retrying.\n${tail(stderr, 20)}`,
    );
  }
  const hook = runGit(["-C", target, "hook", "run", "--ignore-missing", "post-merge", "--", "0"]);
  if (hook.status !== 0) {
    log(
      `! main landed but post-merge failed. Rerun the hook in ${target}.\n${tail(hook.stderr, 20)}`,
    );
  }
  return checkout;
}
