/**
 * Prepare a release of one Release Unit in the working tree for editing:
 * select the version, set it in the files that carry it (for the npm unit the
 * root manifest and every public package of `packages` in the `[release]`
 * table of `devkit.toml`), insert git-cliff's draft as the first section of
 * the unit's changelog, and refresh a `bun.lock`, which records workspace
 * versions. It never commits, tags, or pushes.
 *
 * A version is consumed only by its tag. Re-preparing an untagged version
 * keeps its curated notes and drafts only the commits after its last Release
 * Commit; package drafts always span the whole release.
 *
 * Every tool runs in the repository root: git-cliff drafts only the commits of
 * its working directory when that is a subdirectory.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { miseExec, outputTail } from "../mise.mjs";
import { workingTree } from "./packages.mjs";
import {
  compareVersions,
  firstSection,
  hasNotes,
  insertSection,
  STABLE_VERSION,
} from "./release-commit.mjs";
import { releaseUnit } from "./units.mjs";

const MAIN = "main";
const UNCHANGED = "Nothing changed.";

export const USAGE =
  "Usage: devkit release prepare [--version <X.Y.Z>] [--unit <npm|pkl>] [--dry-run]";

/** Run a tool through mise in `root` and return its stdout; `unchanged` ends the error. */
function runTool(root, args, unchanged, env) {
  let result;
  try {
    result = miseExec(args, { cwd: root, env });
  } catch (error) {
    throw new Error(`${error.message} ${unchanged}`, { cause: error });
  }
  if (result.status !== 0) {
    throw new Error(`${args.join(" ")} failed. ${unchanged}\n${outputTail(result)}`);
  }
  return result.stdout;
}

/** Run `read`; a failure states that nothing changed. */
function unchangedOnError(read) {
  try {
    return read();
  } catch (error) {
    throw new Error(`${error.message} ${UNCHANGED}`, { cause: error });
  }
}

function requireCleanMain() {
  if (git(["status", "--porcelain"])) {
    throw new Error(
      `The working tree has uncommitted or untracked files; commit or remove them first. ${UNCHANGED}`,
    );
  }
  const branch = git(["branch", "--show-current"]);
  if (branch !== MAIN) {
    throw new Error(
      `Prepare a release on ${MAIN}, not ${branch || "a detached HEAD"}. ${UNCHANGED}`,
    );
  }
  const upstream = runGit(["rev-parse", "--verify", "--quiet", `origin/${MAIN}^{commit}`]).stdout;
  if (!upstream.trim()) {
    throw new Error(`origin/${MAIN} is missing; run git fetch origin. ${UNCHANGED}`);
  }
  if (upstream.trim() !== git(["rev-parse", "HEAD"])) {
    throw new Error(`${MAIN} differs from origin/${MAIN}; pull or push first. ${UNCHANGED}`);
  }
}

/** The newest stable tag of `unit` that HEAD contains, as `X.Y.Z`, or "". */
function latestVersion(unit) {
  return (
    git(["tag", "--list", `${unit.tagPrefix}*.*.*`, "--merged", "HEAD"])
      .split("\n")
      .map((tag) => tag.slice(unit.tagPrefix.length))
      .filter((version) => STABLE_VERSION.test(version))
      .sort(compareVersions)
      .at(-1) ?? ""
  );
}

const isTagged = (unit, version) => git(["tag", "--list", unit.tag(version)]) !== "";

/** Whether `version` is prepared but not released: stable, untagged, and newer than `previous`. */
function isPending(unit, version, previous) {
  return (
    STABLE_VERSION.test(version ?? "") &&
    !isTagged(unit, version) &&
    (!previous || compareVersions(version, previous) > 0)
  );
}

function selectVersion(root, unit, requested, current, previous) {
  let version = requested;
  if (!version) {
    version = isPending(unit, current, previous)
      ? current
      : runTool(
          root,
          [
            "git-cliff",
            "--bumped-version",
            // Path filters can hide the tag on an empty Release Commit from git-cliff.
            // Keep its fallback base tag on the current branch, like latestVersion.
            ...(previous ? ["--use-branch-tags", `${unit.tag(previous)}..HEAD`] : []),
            ...unit.cliffArgs,
          ],
          UNCHANGED,
          unit.cliffEnv,
        )
          .trim()
          .replace(new RegExp(`^${unit.tagPrefix}`), "");
    // git-cliff answers with the latest tag when nothing since it is release-relevant.
    if (version === previous) {
      throw new Error(`No release-relevant commits since ${unit.tag(previous)}. ${UNCHANGED}`);
    }
  }
  if (!STABLE_VERSION.test(version)) {
    throw new Error(`${version} is not a stable version X.Y.Z. ${UNCHANGED}`);
  }
  if (isTagged(unit, version)) {
    throw new Error(
      `${unit.tag(version)} exists; a tagged version is consumed. Choose a newer version. ${UNCHANGED}`,
    );
  }
  if (previous && compareVersions(version, previous) <= 0) {
    throw new Error(
      `${version} must be newer than the latest tag ${unit.tag(previous)}. ${UNCHANGED}`,
    );
  }
  return version;
}

/** The newest Release Commit of `unit` for `version` on the first-parent history since `previous`, or "". */
function lastReleaseCommit(unit, version, previous) {
  const range = previous ? [`${unit.tag(previous)}..HEAD`] : ["HEAD"];
  for (const line of git(["log", "--first-parent", "--format=%H %s", ...range]).split("\n")) {
    const separator = line.indexOf(" ");
    if (unit.subjectVersion(line.slice(separator + 1)) === version) {
      return line.slice(0, separator);
    }
  }
  return "";
}

/** Return the updated manifest with its original key order and indentation, or null if unchanged. */
function updatedManifest(path, version) {
  const text = readFileSync(path, "utf8");
  const manifest = JSON.parse(text);
  if (manifest.version === version) return null;
  const indentation = /^[ \t]+/m.exec(text)?.[0] ?? "  ";
  return `${JSON.stringify({ ...manifest, version }, null, indentation)}\n`;
}

/** Collect every input and check every rule; it writes nothing. */
function plan(root, unitName, requested) {
  const unit = unchangedOnError(() => releaseUnit(loadConfig(root).release, unitName));
  requireCleanMain();
  const { current, manifests, packages } = unchangedOnError(() => unit.read(workingTree(root)));
  const changelogPath = join(root, unit.changelog);
  const changelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, "utf8")
    : "# Changelog\n";
  const previous = latestVersion(unit);
  const version = selectVersion(root, unit, requested, current, previous);
  const firstVersion = firstSection(changelog).version;
  if (firstVersion !== version && isPending(unit, firstVersion, previous)) {
    throw new Error(
      `${unit.changelog} starts with untagged ${firstVersion}; rename that heading to ${version} and commit, or prepare ${firstVersion}. ${UNCHANGED}`,
    );
  }
  const reprepared = firstVersion === version;
  // Only a re-prepare keeps the notes of the commits before its last Release Commit.
  const since =
    (reprepared && lastReleaseCommit(unit, version, previous)) || (previous && unit.tag(previous));
  const cliff = (range, ...args) =>
    runTool(
      root,
      [
        "git-cliff",
        ...(range ? [`${range}..HEAD`] : ["--unreleased"]),
        "--tag",
        unit.tag(version),
        "--strip",
        "all",
        ...unit.cliffArgs,
        ...args,
      ],
      UNCHANGED,
      unit.cliffEnv,
    );
  const draft = cliff(since).trim();
  if (!reprepared && !hasNotes(draft)) {
    throw new Error(
      `No release-relevant commits since ${since || "the first commit"}. ${UNCHANGED}`,
    );
  }
  const packageDrafts = packages.flatMap(({ directory }) => {
    // Drop the version heading; a package draft is a list under the release.
    const notes = cliff(previous && unit.tag(previous), "--include-path", `${directory}/**`)
      .replace(/^## .*\n?/m, "")
      .trim();
    return hasNotes(notes) ? [{ directory, notes }] : [];
  });
  const files = new Map();
  for (const path of manifests) {
    const content = updatedManifest(join(root, path), version);
    if (content !== null) files.set(path, content);
  }
  // bun.lock records the versions of workspace packages, not the root's.
  const workspaceChanged = [...files.keys()].some((path) => path.includes("/"));
  const refreshLock = workspaceChanged && existsSync(join(root, "bun.lock"));
  if (!reprepared) files.set(unit.changelog, insertSection(changelog, draft));
  return { unit, version, previous, since, reprepared, files, refreshLock, draft, packageDrafts };
}

/** Prepare the release in the working tree and return the files that changed. */
function prepareRelease(root, { files, refreshLock }) {
  const changed = [...files.keys()];
  for (const [path, content] of files) writeFileSync(join(root, path), content);
  if (refreshLock) {
    runTool(
      root,
      ["bun", "install", "--lockfile-only"],
      `Changed so far: ${changed.join(", ")}; update bun.lock by hand, or undo with git restore . and prepare again.`,
    );
    if (git(["status", "--porcelain", "--", "bun.lock"], { cwd: root })) changed.push("bun.lock");
  }
  return changed;
}

function report(prepared, changed) {
  const { unit, version, previous, since, reprepared, draft, packageDrafts } = prepared;
  const dryRun = changed === null;
  const notes = hasNotes(draft) ? draft : "(no new release-relevant commits)";
  const lines = [
    dryRun ? `# Dry run: ${unit.name} ${version}` : `# Prepared ${unit.label(version)}`,
    "",
    `- Previous tag: ${previous ? unit.tag(previous) : "none"}`,
    `- Commits: ${since ? `${since}..HEAD` : "all"}`,
  ];
  if (!dryRun) lines.push(`- Changed files: ${changed.join(", ") || "none"}`, "");
  if (dryRun) {
    lines.push(`- Would write: ${[...prepared.files.keys()].join(", ") || "none"}`);
    if (prepared.refreshLock) lines.push("- Would refresh: bun.lock");
    lines.push("", UNCHANGED, "", "## Changes", "", notes, "");
  } else if (reprepared) {
    lines.push(
      `## Re-prepared ${version}`,
      "",
      `${unit.changelog} already starts with ${version}; its notes stay. Work in these new commits where relevant:`,
      "",
      notes,
      "",
    );
  } else {
    lines.push("## Draft", "", `${unit.changelog} now starts with this draft:`, "", draft, "");
  }
  if (packageDrafts.length > 0) {
    lines.push(
      "## Package drafts",
      "",
      `Commits since ${previous ? unit.tag(previous) : "the first commit"} per package:`,
      "",
    );
    for (const { directory, notes: packageNotes } of packageDrafts) {
      lines.push(`### ${directory}`, "", packageNotes.replace(/^(#+) /gm, "$1# "), "");
    }
  }
  if (dryRun) return lines.join("\n");
  lines.push(
    "## Next steps",
    "",
    `1. Curate the first ${unit.changelog} section; it becomes the GitHub release body.`,
    `2. Review the diff, commit "${unit.subject(version)}" (--allow-empty when nothing changed), and push ${MAIN}.`,
  );
  return lines.join("\n");
}

export function releasePrepare(argv, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        version: { type: "string" },
        unit: { type: "string", default: "npm" },
        "dry-run": { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const root = git(["rev-parse", "--show-toplevel"]);
  const prepared = plan(root, values.unit, values.version);
  log(report(prepared, values["dry-run"] ? null : prepareRelease(root, prepared)));
}
