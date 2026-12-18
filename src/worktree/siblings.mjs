import { existsSync } from "node:fs";
import { join, posix, sep } from "node:path";

import { getPackagesSync } from "@manypkg/get-packages";

import { listWorktrees } from "../git.mjs";

const LIMIT = 10;

function packageRoots(worktree, limitations) {
  if (!existsSync(join(worktree, "package.json"))) return new Set();
  try {
    const { rootDir, packages } = getPackagesSync(worktree);
    // Discovery walks up the directory tree. Never borrow an enclosing project's packages.
    if (rootDir !== worktree) return new Set();
    return new Set(
      packages
        .map(({ relativeDir }) => relativeDir.split(sep).join("/"))
        .filter((dir) => dir && dir !== "." && !dir.startsWith("../")),
    );
  } catch {
    limitations.push({ worktree, reason: "packages-unavailable" });
    return new Set();
  }
}

// One example per package, excluding paths already reported as exact matches.
function examples(files, roots, other) {
  const result = new Map();
  for (const file of files) {
    if (other.has(file)) continue;
    for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) {
      if (!roots.has(dir)) continue;
      if (!result.has(dir)) result.set(dir, file);
      break;
    }
  }
  return result;
}

function scan(current, readFiles, result) {
  const siblings = listWorktrees()
    .filter((row) => row.path !== current)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!siblings.length) return;
  const ours = readFiles(current);
  if (!ours) {
    result.limitations.push({ worktree: current, reason: "no-merge-base" });
    return;
  }
  const files = [...ours].sort();
  let roots;
  const high = [];
  const low = [];
  for (const { path: worktree, branch } of siblings) {
    if (!existsSync(join(worktree, ".git"))) {
      result.skipped.push({ worktree, reason: "missing-checkout" });
      continue;
    }
    let theirs;
    try {
      theirs = readFiles(worktree);
    } catch {
      result.skipped.push({ worktree, reason: "git-failed" });
      continue;
    }
    if (!theirs) {
      result.skipped.push({ worktree, reason: "no-merge-base" });
      continue;
    }
    result.compared++;
    if (!ours.size || !theirs.size) continue;
    let shared = 0;
    for (const path of files) {
      if (!theirs.has(path)) continue;
      shared++;
      if (high.length < LIMIT) high.push({ severity: "high", worktree, branch, path });
      else result.omittedWarnings++;
    }
    if (shared === ours.size || shared === theirs.size) continue;
    roots ??= packageRoots(current, result.limitations);
    if (!roots.size) continue;
    const local = examples(files, roots, theirs);
    if (!local.size) continue;
    const remote = examples([...theirs].sort(), packageRoots(worktree, result.limitations), ours);
    for (const [name, file] of local) {
      if (!remote.has(name)) continue;
      if (low.length < LIMIT)
        low.push({
          severity: "low",
          worktree,
          branch,
          package: name,
          ours: file,
          theirs: remote.get(name),
        });
      else result.omittedWarnings++;
    }
  }
  result.warnings = [...high, ...low].slice(0, LIMIT);
  result.omittedWarnings += high.length + low.length - result.warnings.length;
}

export function compareSiblings(current, main, prepare) {
  const result = {
    compared: 0,
    warnings: [],
    skipped: [],
    limitations: /** @type {{worktree:string,reason:string}[]} */ ([]),
    omittedWarnings: 0,
    omittedSkipped: 0,
    omittedLimitations: 0,
  };
  try {
    if (!main) result.limitations.push({ worktree: current, reason: "missing-main" });
    else scan(current, prepare(), result);
  } catch {
    result.limitations.push({ worktree: current, reason: "git-failed" });
  }
  result.omittedSkipped = result.skipped.splice(LIMIT).length;
  result.omittedLimitations = result.limitations.splice(LIMIT).length;
  return result;
}

// A checkout or file name can itself contain line breaks or terminal controls.
function display(path) {
  return JSON.stringify(path).slice(1, -1);
}

const advice = {
  "missing-checkout": "checkout missing; check its location with git worktree list.",
  "no-merge-base": "no common commit with main; check the branch history.",
  "git-failed": "Git query failed; check repository access and retry.",
  "packages-unavailable":
    "package discovery failed; check workspace manifests. Paths still compared.",
  "missing-main": "local main missing; check local branches.",
};

export function printSiblings(result, log) {
  const { warnings, skipped, limitations, omittedWarnings, omittedSkipped, omittedLimitations } =
    result;
  if (!warnings.length && !skipped.length && !limitations.length) return;
  log("Sibling worktrees:");
  for (const warning of warnings) {
    if (warning.severity === "high")
      log(`  HIGH  ${display(warning.worktree)}: ${display(warning.path)}`);
    else
      log(
        `  LOW   ${display(warning.worktree)}: ${display(warning.package)}\n        ours: ${display(warning.ours)}\n        theirs: ${display(warning.theirs)}`,
      );
  }
  if (omittedWarnings) log(`  … and ${omittedWarnings} more warnings`);
  for (const { worktree, reason } of skipped)
    log(`  Skipped ${display(worktree)}: ${advice[reason]}`);
  for (const { worktree, reason } of limitations)
    log(`  Limited comparison in ${display(worktree)}: ${advice[reason]}`);
  if (omittedSkipped) log(`  … and ${omittedSkipped} more skipped worktrees`);
  if (omittedLimitations) log(`  … and ${omittedLimitations} more limitations`);
  if (warnings.length) log("  Coordinate overlapping edits with the other worktrees.");
  log("  Status did not modify any checkout or index.");
}
