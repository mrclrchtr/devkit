import { fileURLToPath } from "node:url";

import { breakingAcrossUnits, prePushResult, rejectedMessages } from "../commits/check.mjs";
import { tail } from "../text.mjs";
import { runStep, stopReason, TIMEOUT_ADVICE } from "./step.mjs";

const MAIN = "main";

export function refusal(code, message, details = {}) {
  return Object.assign(new Error(message), { failure: { code, ...details } });
}

function requireMessages({ rejected, commits }) {
  if (rejected.length > 0) {
    throw refusal(
      "commit-message",
      `The commit-msg hook rejects these messages; inspect the hook failures and fix the commits or repository checks before retrying. Land did not update main.\n${rejected.join("\n")}`,
      { step: "commit-msg", commits },
    );
  }
}

function requirePrePush(prePush) {
  if (prePush.failure !== undefined) {
    throw refusal(
      "pre-push",
      `The pre-push hook rejects the commits; fix the commits that it names (git rebase -i ${MAIN}), rotate a leaked secret, and run land again. Land did not update main.\n${prePush.failure}`,
      { step: "pre-push" },
    );
  }
}

export function checkCommits(log, reporter, worktree) {
  requireMessages(rejectedMessages([`${MAIN}..HEAD`], worktree));
  const prePush = prePushResult(MAIN, "HEAD", worktree);
  requirePrePush(prePush);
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

export async function verifySelectedRange(base, tip, log, timeout) {
  const worker = fileURLToPath(new URL("./verify-range.mjs", import.meta.url));
  log(`→ commit messages and secret scan: ${base}..${tip}`);
  const result = await runStep(process.execPath, [worker, base, tip], {
    timeoutMs: timeout * 60_000,
  });
  const stopped = stopReason(result, `${timeout} min`);
  if (stopped) {
    const message = `Commit range check stopped: ${stopped}; Land did not update main. ${result.timedOut ? TIMEOUT_ADVICE : "Run land again."}`;
    throw refusal(result.timedOut ? "check-timeout" : "check-interrupted", message, {
      step: "commits",
      message,
    });
  }

  let report;
  try {
    report = JSON.parse(result.output);
  } catch {
    // A failed command or truncated report cannot establish coverage.
  }
  if (
    result.error ||
    result.status !== 0 ||
    report?.base !== base ||
    report.tip !== tip ||
    !report.messages ||
    !report.prePush
  ) {
    const message = `Could not verify the commit range. Run devkit commits check --from ${base} --to ${tip} --strict and inspect the hooks. Land did not update main.`;
    throw refusal(
      "check-failed",
      `${message}\n${tail(result.error?.message ?? result.output, 40).slice(-4096)}`,
      { step: "commits", message },
    );
  }
  requireMessages(report.messages);
  requirePrePush(report.prePush);
  if (report.prePush.skipped) {
    const message =
      "Land requires a secret scan. Restore the hk pre-push hook and run land again. Land did not update main.";
    throw refusal("pre-push", `${report.prePush.skipped} ${message}`, {
      step: "pre-push",
      message,
    });
  }
}
