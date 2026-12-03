// A branch built on a main that moved, for example squashed with
// `git reset --soft main`, carries the reverse of main's new commits; it
// rebases cleanly and would revert them on main. The share of a commit's
// added lines that the branch deletes from the same files finds it.
import { git } from "../git.mjs";

const UNDO_MIN_LINES = 10;
const UNDO_SHARE = 0.8;
const RECENT_COMMITS = 30;

function changedLines(patch, sign) {
  const byFile = new Map();
  let file = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) file = null;
    else if (line.startsWith("--- ")) {
      if (sign === "-") file = line.slice(4).replace(/^a\//, "");
    } else if (line.startsWith("+++ ")) {
      if (sign === "+") file = line.slice(4).replace(/^b\//, "");
    } else if (file && file !== "/dev/null" && line.startsWith(sign)) {
      const text = line.slice(1).trim();
      if (text === "") continue;
      if (!byFile.has(file)) byFile.set(file, new Map());
      const counts = byFile.get(file);
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
  }
  return byFile;
}

/**
 * How many of the lines a commit added the branch deletes again, per file.
 * Both arguments are unified diffs; blank lines do not count.
 */
export function undoneLines(commitPatch, branchPatch) {
  const deleted = changedLines(branchPatch, "-");
  let added = 0;
  let undone = 0;
  for (const [file, lines] of changedLines(commitPatch, "+")) {
    const removed = deleted.get(file) ?? new Map();
    for (const [text, count] of lines) {
      added += count;
      undone += Math.min(count, removed.get(text) ?? 0);
    }
  }
  return { added, undone };
}

/** Whether the branch reverts most of a commit's added lines. */
export function undoesCommit({ added, undone }) {
  return added >= UNDO_MIN_LINES && undone / added >= UNDO_SHARE;
}

/** Recent commits on `base` that HEAD would revert, as "<sha> <subject>" lines. */
export function undoneBaseCommits(base) {
  const branchPatch = git(["diff", base, "HEAD"]);
  if (branchPatch === "") return [];
  return git(["log", base, "-n", String(RECENT_COMMITS), "--no-merges", "--format=%H %s"])
    .split("\n")
    .filter(Boolean)
    .filter((entry) => {
      const sha = entry.slice(0, entry.indexOf(" "));
      const patch = git(["show", "--format=", sha]);
      return undoesCommit(undoneLines(patch, branchPatch));
    });
}
