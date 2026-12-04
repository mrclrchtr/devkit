/**
 * Read a Release Commit at a commit, without the working tree, and the state
 * of its version on GitHub. CI planning and release creation share these
 * reads, so both apply the same rules to the same commit.
 */
import { parseArgs } from "node:util";

import { CONFIG_FILE, parseConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { ghFind, ghJson } from "../github/gh.mjs";
import { commitTree, readJson } from "./packages.mjs";
import { firstSection, STABLE_VERSION } from "./release-commit.mjs";
import { NPM_SUBJECT, PKL_SUBJECT, releaseUnit, shapedUnitName } from "./units.mjs";

export const short = (sha) => sha.slice(0, 9);

/**
 * The full SHA of `--sha` and the boolean `flags` of a release command's
 * arguments; `nothing` ends the error of an unknown commit.
 */
export function shaOption(argv, usage, nothing, flags = []) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sha: { type: "string" },
        ...Object.fromEntries(flags.map((flag) => [flag, { type: "boolean", default: false }])),
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${usage}\n${nothing}`, { cause: error });
  }
  if (!values.sha) throw new Error(`${usage}\n${nothing}`);
  const sha = runGit(["rev-parse", "--verify", "--quiet", `${values.sha}^{commit}`]).stdout.trim();
  if (!sha) throw new Error(`Unknown commit: ${values.sha}; fetch it first.\n${nothing}`);
  return { ...values, sha };
}
export const subjectOf = (sha) => git(["log", "-1", "--format=%s", sha]);

const configAt = (sha) =>
  parseConfig(commitTree(sha).readText(CONFIG_FILE) ?? "", `${CONFIG_FILE} at ${short(sha)}`);

/**
 * Whether the subject of `sha` starts like a Release Commit of a unit that the
 * commit's devkit.toml enables, valid or not. A `chore(pkl): release` subject
 * is ordinary in a repository without a pkl unit.
 */
export function isReleaseShaped(sha) {
  const name = shapedUnitName(subjectOf(sha));
  return name === "npm" || (name === "pkl" && Boolean(configAt(sha).release.pkl));
}

/**
 * The Release Unit, version, notes, and public packages of the Release Commit
 * `sha`: its subject is exactly `chore: release X.Y.Z` (npm unit) or
 * `chore(pkl): release X.Y.Z` (pkl unit), the files of the unit carry X.Y.Z
 * (for npm the root package.json and every public package of
 * `release.packages`; for pkl a PklProject in `release.pkl`), and the unit's
 * changelog starts with an X.Y.Z section with notes. Throws the first broken
 * rule.
 */
export function releaseCommit(sha) {
  const subject = subjectOf(sha);
  const name = shapedUnitName(subject) === "pkl" ? "pkl" : "npm";
  const rules = name === "pkl" ? PKL_SUBJECT : NPM_SUBJECT;
  const version = rules.subjectVersion(subject);
  if (!STABLE_VERSION.test(version)) {
    throw new Error(
      `${short(sha)} "${subject}" is not a Release Commit: its subject must be exactly "${rules.subject("X.Y.Z")}".`,
    );
  }
  const label = name === "pkl" ? `pkl ${version}` : version;
  const broken = (rule) =>
    new Error(
      `Release Commit ${short(sha)} for ${label}: ${rule} Prepare ${label} again and push a new Release Commit.`,
    );
  const tree = commitTree(sha);
  let unit;
  let packages;
  try {
    unit = releaseUnit(configAt(sha).release, name);
    let manifests;
    ({ manifests, packages } = unit.read(tree));
    for (const path of manifests) {
      const manifest = readJson(tree, path);
      if (manifest.version !== version) {
        throw new Error(`${path} has version ${manifest.version}, not ${version}.`);
      }
    }
  } catch (error) {
    throw Object.assign(broken(error.message), { cause: error });
  }
  const { version: section, notes } = firstSection(tree.readText(unit.changelog) ?? "");
  if (section !== version || !notes) {
    throw broken(
      `${unit.changelog} must start with a ${version} section with notes, not ${section || "no section"}.`,
    );
  }
  return { sha, unit, version, notes, packages };
}

/** Throw unless the checkout has `sha` and `head` contains it. */
export function requireOnMain(sha, head) {
  if (runGit(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
    throw new Error(`${short(sha)} is not in this checkout; check out the full history.`);
  }
  if (runGit(["merge-base", "--is-ancestor", sha, head]).status !== 0) {
    throw new Error(
      `${short(sha)} is not on main (${short(head)}); release a commit that main contains.`,
    );
  }
}

/** Throw if a later first-parent Release Commit of `unit` on `head` names `version`. */
export function requireNewest(sha, unit, version, head) {
  const later = git(["rev-list", "--first-parent", `${sha}..${head}`])
    .split("\n")
    .filter(Boolean)
    .find((commit) => unit.subjectVersion(subjectOf(commit)) === version);
  if (later) {
    throw new Error(
      `Release Commit ${short(sha)} is superseded by ${short(later)} for ${version}; release the newer one.`,
    );
  }
}

/** The commit `tag` points at on GitHub, or null without the tag. */
export function taggedCommit(repo, tag) {
  if (!ghFind(`repos/${repo}/git/ref/tags/${tag}`)) return null;
  // The commits endpoint peels an annotated tag; the tags/ prefix keeps a
  // branch of the same name out.
  return ghFind(`repos/${repo}/commits/tags/${tag}`).sha;
}

/**
 * Check that `sha` may release `version` of `unit` on `head` and return
 * whether its tag already exists. A tag at the commit decides: a later Release
 * Commit for the same version cannot take it over, so the tagged commit stays
 * releasable.
 */
export function requireReleasable(repo, sha, unit, version, head) {
  requireOnMain(sha, head);
  const tag = unit.tag(version);
  const tagged = taggedCommit(repo, tag);
  if (tagged && tagged !== sha) {
    throw new Error(
      `${tag} exists at ${short(tagged)}, not ${short(sha)}; a tagged version is consumed and a tag is never moved. Prepare a newer version.`,
    );
  }
  if (!tagged) requireNewest(sha, unit, version, head);
  return Boolean(tagged);
}

/**
 * The GitHub release of `tag`, draft or published, or null. GitHub's
 * release-by-tag endpoint answers only published releases, so drafts are found
 * in the list.
 */
export function releaseOf(repo, tag) {
  const pages = ghJson(["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`]);
  return pages.flat().find((release) => release.tag_name === tag) ?? null;
}
