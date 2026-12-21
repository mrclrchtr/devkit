// A branch built on a main that moved, for example squashed with
// `git reset --soft main` or amended onto it, carries the reverse of main's new
// commits; it rebases cleanly and would revert them on main. The guard counts,
// per file, the lines a commit added that the branch deletes and the lines it
// deleted that the branch adds back.
//
// Moved content is no revert: a reversed line does not count when the branch
// adds (or deletes) the same text at another place that reverses no recent
// commit. That place must reverse none of the recent commits, so a move main
// spread over two commits still counts when the branch moves it back. Lines
// with fewer than three letters or digits, such as `}` or `],`, prove neither
// a revert nor a move and do not count, as blank lines do not; otherwise the
// braces of a branch's own new code would excuse a stale squash.
import { git } from "../git.mjs";

const UNDO_MIN_LINES = 10;
const UNDO_SHARE = 0.8;
const RECENT_COMMITS = 30;
const MIN_ALPHANUMERIC = 3;
// Absorbs the rounding of the evenly spread excuses.
const ROUNDING = 1e-9;
// The same output whatever diff settings, external diff tools, or textconv
// drivers the user configures; without rename detection a move shows as
// deleted and added lines.
const DIFF_OPTIONS = [
  "--no-renames",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

function bump(byFile, file, text, by) {
  if (!byFile.has(file)) byFile.set(file, new Map());
  const counts = byFile.get(file);
  counts.set(text, (counts.get(text) ?? 0) + by);
}

function countOf(byFile, file, text) {
  return byFile.get(file)?.get(text) ?? 0;
}

/** Calls `visit(file, text, count)` for every entry of a file → text → count map. */
function eachLine(byFile, visit) {
  for (const [file, lines] of byFile) for (const [text, count] of lines) visit(file, text, count);
}

/** The counts of a file → text → count map summed per text over all files. */
function perText(byFile) {
  const totals = new Map();
  eachLine(byFile, (_, text, count) => totals.set(text, (totals.get(text) ?? 0) + count));
  return totals;
}

/**
 * The lines a unified diff adds and deletes, as file → text → count. Lines are
 * trimmed and a line deleted and added in the same file cancels out, so
 * re-indenting or reordering is no change.
 */
function changedLines(patch) {
  const added = new Map();
  const deleted = new Map();
  let from = null;
  let to = null;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      from = to = null;
      inHunk = false;
    } else if (!inHunk) {
      // Header lines; a content line such as "--- x" only occurs in a hunk.
      if (line.startsWith("--- ")) from = line.slice(4).replace(/^a\//, "");
      else if (line.startsWith("+++ ")) to = line.slice(4).replace(/^b\//, "");
      else if (line.startsWith("@@")) inHunk = true;
    } else if (line.startsWith("+") || line.startsWith("-")) {
      const text = line.slice(1).trim();
      if (text.replace(/[^\p{L}\p{N}]/gu, "").length < MIN_ALPHANUMERIC) continue;
      if (line[0] === "+" && to !== "/dev/null") bump(added, to, text, 1);
      if (line[0] === "-" && from !== "/dev/null") bump(deleted, from, text, 1);
    }
  }
  eachLine(deleted, (file, text, count) => {
    const same = Math.min(count, countOf(added, file, text));
    if (same === 0) return;
    bump(deleted, file, text, -same);
    bump(added, file, text, -same);
  });
  return { added, deleted };
}

/**
 * For each commit and each side, the lines it added and the lines it deleted,
 * how many there are and how many the branch reverses, plus the files with
 * reversals after moves. The unified diffs are main's commits and main to HEAD.
 */
export function undoneLines(commitPatches, branchPatch) {
  const branch = changedLines(branchPatch);
  const commits = commitPatches.map(changedLines);

  // The branch deletes what a commit added, or adds back what it deleted.
  const directions = [
    { commitSide: "added", branchSide: "deleted" },
    { commitSide: "deleted", branchSide: "added" },
  ].map(({ commitSide, branchSide }) => {
    const hits = commits.map((commit) => {
      const reversed = new Map();
      eachLine(commit[commitSide], (file, text, count) => {
        const hit = Math.min(count, countOf(branch[branchSide], file, text));
        if (hit > 0) bump(reversed, file, text, hit);
      });
      return reversed;
    });
    // Branch lines that reverse any recent commit; one line can reverse several.
    const sum = new Map();
    for (const reversed of hits)
      eachLine(reversed, (file, text, hit) => bump(sum, file, text, hit));
    const bound = new Map();
    eachLine(sum, (file, text, total) =>
      bump(bound, file, text, Math.min(total, countOf(branch[branchSide], file, text))),
    );
    return { commitSide, branchSide, hits, bound };
  });

  // Each free line of the opposite side excuses one bound line of the same
  // text. The excuse is spread evenly over the bound lines of that text, so
  // the result does not depend on the order of files or commits.
  const kept = directions.map((direction, index) => {
    const opposite = directions[1 - index];
    const all = perText(branch[opposite.branchSide]);
    const taken = perText(opposite.bound);
    const bound = perText(direction.bound);
    return (text) => {
      const free = (all.get(text) ?? 0) - (taken.get(text) ?? 0);
      return 1 - Math.min(1, free / bound.get(text));
    };
  });

  const total = (byFile) => [...perText(byFile).values()].reduce((sum, count) => sum + count, 0);
  return commits.map((commit, index) => {
    const files = new Set();
    const [added, deleted] = directions.map(({ commitSide, hits }, side) => {
      let undone = 0;
      eachLine(hits[index], (file, text, hit) => {
        const contribution = hit * kept[side](text);
        undone += contribution;
        if (contribution > 0) files.add(file);
      });
      return { lines: total(commit[commitSide]), undone };
    });
    return { added, deleted, files: [...files].sort() };
  });
}

function undoes({ lines, undone }) {
  return lines >= UNDO_MIN_LINES && undone >= UNDO_SHARE * lines - ROUNDING;
}

/**
 * Whether the branch reverses most of a commit's changed lines. Each side is
 * also judged alone: a stale branch cannot add back lines that an earlier
 * recent commit introduced, and their deletion would otherwise hide the revert
 * of the lines the commit added.
 */
export function undoesCommit(result) {
  return refusal(result) !== null;
}

// Name the decisive side only when the total alone would not block the landing.
function refusal({ added, deleted }) {
  const total = { lines: added.lines + deleted.lines, undone: added.undone + deleted.undone };
  if (undoes(total)) return { total };
  if (undoes(added)) return { total, side: { name: "added", ...added } };
  if (undoes(deleted)) return { total, side: { name: "deleted", ...deleted } };
  return null;
}

/**
 * Whether the branch reverses every countable line of a commit the guard does
 * not refuse, that is a small one. A deliberate one-line fix is what a later
 * branch undoes without knowing, but a few common lines must not block a
 * landing, so such a commit only gets a notice.
 */
export function fullyUndoesSmallCommit(result) {
  const { added, deleted } = result;
  const lines = added.lines + deleted.lines;
  return lines > 0 && added.undone + deleted.undone >= lines - ROUNDING && !undoesCommit(result);
}

/** Compare the branch patch and recent history from the same base. */
export function undoneBaseCommits(base, exclude = [], tip = "HEAD") {
  // Filter both patches so excluded lines cannot dilute a revert or count as moves.
  const paths = exclude.map((pattern) => `:(top,exclude,glob)${pattern}`);
  const branchPatch = git(["diff", ...DIFF_OPTIONS, base, tip, "--", ...paths]);
  if (!branchPatch) return [];
  const entries = git([
    "log",
    base,
    "-n",
    String(RECENT_COMMITS),
    "--no-merges",
    "--no-show-signature",
    "--format=%H%x00%s",
  ])
    .split("\n")
    .filter(Boolean)
    .map((entry) => {
      const [commit, subject] = entry.split("\0");
      return { commit, subject };
    });
  const patches = entries.map(({ commit }) =>
    git(["show", "--format=", ...DIFF_OPTIONS, commit, "--", ...paths]),
  );
  const results = undoneLines(patches, branchPatch);
  const reversals = [];
  for (const [index, result] of results.entries()) {
    const reason = refusal(result);
    const entry = { ...entries[index], files: result.files };
    if (reason) reversals.push({ ...entry, kind: "refused", ...reason });
    else if (fullyUndoesSmallCommit(result)) {
      const { added, deleted } = result;
      const total = { lines: added.lines + deleted.lines, undone: added.undone + deleted.undone };
      reversals.push({ ...entry, kind: "noticed", total });
    }
  }
  return reversals;
}
