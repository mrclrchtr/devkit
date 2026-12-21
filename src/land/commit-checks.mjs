import { breakingAcrossUnits, prePushResult, rejectedMessages } from "../commits/check.mjs";

const MAIN = "main";

export function refusal(code, message, details = {}) {
  return Object.assign(new Error(message), { failure: { code, ...details } });
}

export function checkCommits(log, reporter, worktree) {
  const { rejected, commits } = rejectedMessages([`${MAIN}..HEAD`], worktree);
  if (rejected.length > 0) {
    throw refusal(
      "commit-message",
      `The commit-msg hook rejects these messages; inspect the hook failures and fix the commits or repository checks before retrying. Land did not update main.\n${rejected.join("\n")}`,
      { step: "commit-msg", commits },
    );
  }
  const prePush = prePushResult(MAIN, "HEAD", worktree);
  if (prePush.failure !== undefined) {
    throw refusal(
      "pre-push",
      `The pre-push hook rejects the commits; fix the commits that it names (git rebase -i ${MAIN}), rotate a leaked secret, and run land again. Land did not update main.\n${prePush.failure}`,
      { step: "pre-push" },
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
