import { logChunks } from "../output.mjs";

// Only Land-owned descriptions belong in diagnostics. In particular, a thrown
// message can contain commands, commit subjects or arbitrary child output.
const advice = {
  "merge-in-progress":
    "Finish or abort the pending merge or cherry-pick in the main worktree before landing.",
  "merge-signatures":
    "Guarded landing cannot enforce merge.verifySignatures. Rebase manually to remove copies, then run Land without --no-rebase.",
  "invalid-options": "Invalid Land options. Nothing changed. Check devkit land --help.",
  selection:
    "Cannot establish trusted Land coverage. Check land.selection, runner inputs and overrides.",
  "check-required": "No check configured. Set land.check or pass a command after --.",
  "invalid-branch": "Switch to a worktree branch other than main before landing.",
  "git-config":
    "Shared Git configuration is damaged. Inspect core.bare and core.worktree before retrying.",
  "missing-main": "Check out main in a separate worktree before landing.",
  "commit-count": "Inspect git log main..HEAD and confirm the intended count with --expect.",
  "commit-message":
    "Commit-msg hook failed. Inspect the hook diagnostics or run devkit commits check --from main --strict.",
  "pre-push":
    "Pre-push rejected the commits. Check the hook locally and rotate any exposed credentials.",
  overlap: "Local changes block fast-forward. Inspect git status in the main worktree.",
  "capacity-active":
    "Land cannot take the lock inside a capacity reservation. Run it outside the reservation.",
  "each-without-rebase":
    "Per-commit checks require rebase. Remove --no-rebase or disable per-commit checks.",
  validate: "Worktree verification failed under the lock. Inspect both worktrees before retrying.",
  preflight: "Preflight failed. Check devkit status, configuration and commit requirements.",
  "no-commits": "No commits ahead of main. Check the branch and commit the intended changes.",
  "dirty-worktree": "Uncommitted changes block Land. Inspect git status before retrying.",
  "behind-main": "Rebase onto main and rerun verification before landing.",
  lock: "Cannot acquire the Land Lock. Check devkit status and Git directory permissions.",
  rebase: "Rebase failed. Inspect the diagnostics and git status before retrying.",
  "revert-guard":
    "The branch reverses recent commits. Land left main unchanged. Rebuild the branch on git merge-base HEAD main or retry with --allow-undo-commit <sha> for each intentional reversal.",
  "pre-commit": "Pre-commit failed. Run the pre-commit steps and inspect git status.",
  "check-failed": "Check failed. Inspect the check log or rerun the check locally.",
  "check-timeout": "Check timed out. Inspect the log and review --timeout.",
  "check-interrupted": "Check interrupted. Inspect git status before retrying.",
  "check-start": "Check could not start. Verify the check command and installed tools.",
  "post-check": "Verification failed after the check. Inspect both worktrees before retrying.",
  "fast-forward": "Could not confirm fast-forward. Check main and its worktree before retrying.",
  "main-moved": "Main moved. Review the new commits and run Land again.",
  landed: "Main was updated but finalization failed. Inspect both worktrees before continuing.",
};

const warningAdvice = {
  "log-unavailable": "Cannot create diagnostic log. Check Git directory permissions.",
  "log-incomplete": "Diagnostic log incomplete. Check free disk space.",
  "invalid-report": "Invalid failure report. Check the v1 format and size limit.",
  "diagnostics-unavailable": "Cannot finalize diagnostics. Inspect the Git common directory.",
  "metrics-unavailable":
    "Metrics unavailable or cleanup failed. Check file permissions and report size.",
  "progress-unavailable": "Cannot create progress file. Check Git directory permissions.",
  "progress-cleanup": "Cannot remove progress file. Inspect the Git common directory.",
  "shadow-unavailable": "Shadow comparison failed. Follow the Git instructions in comparisons.",
  "history-unavailable": "Cannot save history. Check Git directory permissions and free space.",
  "revert-preview":
    "Preview only. If main is ahead, rebasing can change the result. Land checks again.",
  "revert-preview-unavailable":
    "Cannot preview reversals. Check the common ancestor and Git history before landing.",
  "unused-undo-approval": "No reversal matched an approved commit. Review --allow-undo-commit.",
  "possible-revert": "Possible unintended revert. Review the changes against main.",
  "post-merge-failed": "Post-merge failed. Rerun the hook in the main worktree.",
  "worktree-branch-busy": "Worktree Branch in use. Inspect git worktree list.",
  "worktree-branch-diverged": "Worktree Branch has unlanded commits. Review them before switching.",
  "worktree-switch-failed": "Cannot switch branches. Inspect git status.",
  "branch-kept": "Branch still has unlanded commits. Review them before deletion.",
  "branch-delete-failed": "Cannot delete branch. Check that main contains it before deleting.",
  "pre-push-skipped": "Pre-push check skipped. Verify the hook locally.",
  "breaking-across-units": "Review breaking changes across Release Units.",
};

export function timeoutLines({ budgetMs, elapsedMs, activeSteps }) {
  const steps = activeSteps?.map((step) => `${step.name} (${step.elapsedMs} ms)`).join(", ");
  return [
    `Check elapsed: ${elapsedMs} ms (budget: ${budgetMs} ms).`,
    `Active hk steps: ${steps === undefined ? "unavailable" : steps || "none observed"}.`,
  ];
}

export function landWarning(reporter, code, text) {
  if (reporter) reporter.warn(code);
  else console.warn(text);
}

export function landOutput({ json, jsonl, compact }, write) {
  if (!json && !jsonl) return;
  const logs = !json && !compact;
  let phase = "preflight";
  let selection;
  const warnings = new Map();
  const send = (record) => write(JSON.stringify({ v: 1, ...record }));
  function event(type, fields) {
    if (type === "phase") phase = fields.phase;
    if (type === "retry") selection = undefined;
    if (!json) send({ type, ...fields });
  }
  return {
    logs,
    event,
    selection(fields) {
      selection = fields;
      event("selection", fields);
    },
    warn(code, details = {}) {
      if (warnings.has(code)) return;
      const warning = {
        code,
        ...details,
        message: `${warningAdvice[code]} Land result unchanged.`,
      };
      warnings.set(code, warning);
      event("warning", warning);
    },
    output(target, chunk) {
      if (!logs) return;
      const stream = target === process.stdout ? "stdout" : "stderr";
      logChunks(stream, chunk, send);
    },
    finish(fields) {
      send({
        type: "result",
        ...fields,
        ...(selection ? { selection } : {}),
        ...(json && warnings.size ? { warnings: [...warnings.values()] } : {}),
      });
    },
    fail(reason, details, mainMoved) {
      const code = details?.code ?? (reason === "check" ? "check-failed" : reason);
      this.finish({
        outcome: "failed",
        phase,
        code,
        message: advice[code] ?? advice[phase],
        ...(mainMoved ? { mainMoved: true } : {}),
        ...details,
      });
    },
  };
}
