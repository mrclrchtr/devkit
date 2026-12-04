/**
 * Prepare a release in the working tree for editing: select the version, set it
 * in the root manifest and in every public package of `packages` in the
 * `[release]` table of `devkit.toml`, insert git-cliff's draft as the first
 * `CHANGELOG.md` section, and refresh a `bun.lock`, which records workspace
 * versions. It never commits, tags, or pushes.
 *
 * A version is consumed only by its `vX.Y.Z` tag. Re-preparing an untagged
 * version keeps its curated notes and drafts only the commits after its last
 * Release Commit; package drafts always span the whole release.
 *
 * Every tool runs in the repository root: git-cliff drafts only the commits of
 * its working directory when that is a subdirectory.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { tail } from "../text.mjs";
import { readJson, releasePackages, workingTree } from "./packages.mjs";
import {
  compareVersions,
  firstSection,
  hasNotes,
  insertSection,
  releaseSubjectVersion,
  STABLE_VERSION,
} from "./release-commit.mjs";

const MAIN = "main";
const CHANGELOG = "CHANGELOG.md";
const UNCHANGED = "Nothing changed.";

export const USAGE = "Usage: devkit release prepare [--version <X.Y.Z>]";

/** Run a tool through mise in `root` and return its stdout; `unchanged` ends the error. */
function runTool(root, args, unchanged) {
  const result = spawnSync("mise", ["exec", "--", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`mise could not start: ${result.error.message}. ${unchanged}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${args.join(" ")} failed. ${unchanged}\n${tail(`${result.stdout}\n${result.stderr}`, 20)}`,
    );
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

/** The newest stable `vX.Y.Z` tag that HEAD contains, as `X.Y.Z`, or "". */
function latestVersion() {
  return (
    git(["tag", "--list", "v*.*.*", "--merged", "HEAD"])
      .split("\n")
      .map((tag) => tag.slice(1))
      .filter((version) => STABLE_VERSION.test(version))
      .sort(compareVersions)
      .at(-1) ?? ""
  );
}

const isTagged = (version) => git(["tag", "--list", `v${version}`]) !== "";

/** Whether `version` is prepared but not released: stable, untagged, and newer than `previous`. */
function isPending(version, previous) {
  return (
    STABLE_VERSION.test(version ?? "") &&
    !isTagged(version) &&
    (!previous || compareVersions(version, previous) > 0)
  );
}

function selectVersion(root, requested, current, previous) {
  let version = requested;
  if (!version) {
    version = isPending(current, previous)
      ? current
      : runTool(root, ["git-cliff", "--bumped-version"], UNCHANGED).trim().replace(/^v/, "");
    // git-cliff answers with the latest tag when nothing since it is release-relevant.
    if (version === previous) {
      throw new Error(`No release-relevant commits since v${previous}. ${UNCHANGED}`);
    }
  }
  if (!STABLE_VERSION.test(version)) {
    throw new Error(`${version} is not a stable version X.Y.Z. ${UNCHANGED}`);
  }
  if (isTagged(version)) {
    throw new Error(
      `v${version} exists; a tagged version is consumed. Choose a newer version. ${UNCHANGED}`,
    );
  }
  if (previous && compareVersions(version, previous) <= 0) {
    throw new Error(`${version} must be newer than the latest tag v${previous}. ${UNCHANGED}`);
  }
  return version;
}

/** The newest Release Commit for `version` on the first-parent history since `previous`, or "". */
function lastReleaseCommit(version, previous) {
  const range = previous ? [`v${previous}..HEAD`] : ["HEAD"];
  for (const line of git(["log", "--first-parent", "--format=%H %s", ...range]).split("\n")) {
    const separator = line.indexOf(" ");
    if (releaseSubjectVersion(line.slice(separator + 1)) === version) {
      return line.slice(0, separator);
    }
  }
  return "";
}

/** Set `version` in a manifest, keeping its key order and indentation; false if it had it. */
function setVersion(path, version) {
  const text = readFileSync(path, "utf8");
  const manifest = JSON.parse(text);
  if (manifest.version === version) return false;
  const indentation = /^[ \t]+/m.exec(text)?.[0] ?? "  ";
  writeFileSync(path, `${JSON.stringify({ ...manifest, version }, null, indentation)}\n`);
  return true;
}

/** Collect every input and check every rule; it writes nothing. */
function plan(root, requested) {
  const config = loadConfig(root).release;
  requireCleanMain();
  const tree = workingTree(root);
  const packages = unchangedOnError(() =>
    releasePackages(tree, config.packages ?? []).map(({ directory }) => directory),
  );
  const changelogPath = join(root, CHANGELOG);
  const changelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, "utf8")
    : "# Changelog\n";
  const previous = latestVersion();
  const version = selectVersion(
    root,
    requested,
    unchangedOnError(() => readJson(tree, "package.json")).version,
    previous,
  );
  const firstVersion = firstSection(changelog).version;
  if (firstVersion !== version && isPending(firstVersion, previous)) {
    throw new Error(
      `${CHANGELOG} starts with untagged ${firstVersion}; rename that heading to ${version} and commit, or prepare ${firstVersion}. ${UNCHANGED}`,
    );
  }
  const reprepared = firstVersion === version;
  // Only a re-prepare keeps the notes of the commits before its last Release Commit.
  const since =
    (reprepared && lastReleaseCommit(version, previous)) || (previous && `v${previous}`);
  const cliff = (range, ...args) =>
    runTool(
      root,
      [
        "git-cliff",
        ...(range ? [`${range}..HEAD`] : ["--unreleased"]),
        "--tag",
        `v${version}`,
        "--strip",
        "all",
        ...args,
      ],
      UNCHANGED,
    );
  const draft = cliff(since).trim();
  if (!reprepared && !hasNotes(draft)) {
    throw new Error(
      `No release-relevant commits since ${since || "the first commit"}. ${UNCHANGED}`,
    );
  }
  const packageDrafts = packages.flatMap((directory) => {
    // Drop the version heading; a package draft is a list under the release.
    const notes = cliff(previous && `v${previous}`, "--include-path", `${directory}/**`)
      .replace(/^## .*\n?/m, "")
      .trim();
    return hasNotes(notes) ? [{ directory, notes }] : [];
  });
  return { version, previous, since, reprepared, changelog, packages, draft, packageDrafts };
}

/** Prepare the release in the working tree and return what the report shows. */
function prepareRelease(root, requested) {
  const prepared = plan(root, requested);
  const { version, reprepared, changelog, packages, draft } = prepared;
  const manifests = ["package.json", ...packages.map((directory) => `${directory}/package.json`)];
  const changed = manifests.filter((path) => setVersion(join(root, path), version));
  if (!reprepared) {
    writeFileSync(join(root, CHANGELOG), insertSection(changelog, draft));
    changed.push(CHANGELOG);
  }
  // bun.lock records the versions of workspace packages, not the root's.
  if (existsSync(join(root, "bun.lock")) && changed.some((path) => path.includes("/"))) {
    runTool(
      root,
      ["bun", "install", "--lockfile-only"],
      `Changed so far: ${changed.join(", ")}; update bun.lock by hand, or undo with git restore . and prepare again.`,
    );
    if (git(["status", "--porcelain", "--", "bun.lock"], { cwd: root })) changed.push("bun.lock");
  }
  return { ...prepared, changed };
}

function report({ version, previous, since, reprepared, changed, draft, packageDrafts }) {
  const lines = [
    `# Prepared ${version}`,
    "",
    `- Previous tag: ${previous ? `v${previous}` : "none"}`,
    `- Commits: ${since ? `${since}..HEAD` : "all"}`,
    `- Changed files: ${changed.join(", ") || "none"}`,
    "",
  ];
  if (reprepared) {
    lines.push(
      `## Re-prepared ${version}`,
      "",
      `${CHANGELOG} already starts with ${version}; its notes stay. Work in these new commits where relevant:`,
      "",
      hasNotes(draft) ? draft : "(no new release-relevant commits)",
      "",
    );
  } else {
    lines.push("## Draft", "", `${CHANGELOG} now starts with this draft:`, "", draft, "");
  }
  if (packageDrafts.length > 0) {
    lines.push(
      "## Package drafts",
      "",
      `Commits since ${previous ? `v${previous}` : "the first commit"} per package:`,
      "",
    );
    for (const { directory, notes } of packageDrafts) {
      lines.push(`### ${directory}`, "", notes.replace(/^(#+) /gm, "$1# "), "");
    }
  }
  lines.push(
    "## Next steps",
    "",
    `1. Curate the first ${CHANGELOG} section; it becomes the GitHub release body.`,
    `2. Review the diff, commit "chore: release ${version}" (--allow-empty when nothing changed), and push ${MAIN}.`,
  );
  return lines.join("\n");
}

export function releasePrepare(argv, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { version: { type: "string" } } }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const root = git(["rev-parse", "--show-toplevel"]);
  log(report(prepareRelease(root, values.version)));
}
