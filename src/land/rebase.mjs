import { existsSync } from "node:fs";

import { git, runGit } from "../git.mjs";
import { indent, tail } from "../text.mjs";
import { rebaseFailure } from "./failures.mjs";
import { runStep, stopReason, TIMEOUT_ADVICE } from "./step.mjs";

const MAIN = "main";

// Git reports the same commit write error for other failures. With SSH signing
// it may forward only the signing agent's own diagnostic, without naming GPG.
function signingFailed(output) {
  return (
    /^error: failed to write commit object$/m.test(output) &&
    /^error: (?:gpg failed to sign the data|1Password:|Signing failed:|Load key |Couldn't load public key |.*agent refused operation)/im.test(
      output,
    ) &&
    // An --each command can print the same diagnostics. Only a stopped replay
    // has a REBASE_HEAD; an exec failure (including a dirty tree) does not.
    runGit(["rev-parse", "--verify", "--quiet", "REBASE_HEAD"]).status === 0
  );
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
export async function rebase(each, timeout, onto, env) {
  // In a linked worktree `git rebase --exec` exports GIT_DIR, which sends the git
  // calls of the command, such as a test's `git init` of a fixture, to this
  // repository. The command runs in the worktree root, so git finds this
  // repository by discovery without the variables.
  // Parse Git's diagnostics in English, but keep the caller's locale for checks.
  const locale =
    env.LC_ALL === undefined
      ? "unset LC_ALL"
      : `export LC_ALL='${env.LC_ALL.replaceAll("'", "'\\''")}'`;
  const eachCommand = each && `unset ${repositoryVariables().join(" ")}; ${locale}; ${each}`;
  const exec = eachCommand ? ["--reschedule-failed-exec", "--exec", eachCommand] : [];
  const limit = each ? timeout * Number(git(["rev-list", "--count", `${MAIN}..HEAD`])) : timeout;
  // The worktree is clean but for local-only files. --autostash sets their
  // changes aside in a commit of its own, not on the stash stack that all
  // worktrees share, and applies them again after the rebase and its abort.
  const result = await runStep("git", ["rebase", "--autostash", onto, ...exec], {
    timeoutMs: limit * 60_000,
    env: { ...env, LC_ALL: "C" },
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
    const advice = result.timedOut ? TIMEOUT_ADVICE : "Inspect git status and run land again.";
    const message = `Rebase ${stopped ? `was stopped: ${stopped}` : "failed"}; Land did not update main. ${advice}`;
    const step = result.interrupted ? "interrupted" : result.timedOut ? "timeout" : "rebase";
    throw Object.assign(new Error(`${message}\n${tail(output, 40)}`), {
      failure: { step, message, exitCode: result.status, signal: result.signal },
    });
  }
  const { details, conflicts } = rebaseFailure(result, eachCommand);
  const stoppedAt = git(["log", "-1", "--format=%h %s"]);
  let cause;
  let advice;
  let diagnosis = "";
  if (stopped) {
    cause = `${each ? `\`${each}\` after ${stoppedAt}` : "The rebase"} was stopped: ${stopped}.`;
    advice = result.timedOut ? TIMEOUT_ADVICE : "Run land again.";
  } else if (details.step === "each") {
    cause = `\`${each}\` failed after ${stoppedAt}.`;
    diagnosis = "The --each check failed. ";
    advice = "Fix the failing check and run land again.";
  } else if (conflicts) {
    cause = `Rebase conflicts in:\n${indent(conflicts)}`;
    advice = `Rebase onto ${MAIN} by hand, resolve them, and run land again.`;
  } else if (signingFailed(output)) {
    cause = "Commit signing failed.";
    advice =
      "Check your signing key and signing agent, then run land again and approve the signing request.";
    details.code = "signing-failed";
    diagnosis = "Commit signing failed. ";
  } else {
    cause = `Rebase onto ${MAIN} failed.`;
    advice = "Fix the cause and run land again.";
  }
  // Git's advice to continue is stale after an abort. End with the actual state.
  const failure = `${tail(output, 40)}\n${cause}`;
  try {
    git(["rebase", "--abort"]);
  } catch (error) {
    const message = "Could not abort the rebase. Run git status before retrying land.";
    throw Object.assign(
      new Error(`${failure}\n${tail(error.message, 40)}\n${message}`, { cause: error }),
      { failure: { ...details, aborted: false, message } },
    );
  }
  const message = `Rebase onto ${MAIN} aborted; Land did not update main, branch restored to its pre-rebase tip. No rebase is pending. ${advice}`;
  throw Object.assign(new Error(`${failure}\n${message}`), {
    failure: { ...details, aborted: true, message: diagnosis + message },
  });
}
