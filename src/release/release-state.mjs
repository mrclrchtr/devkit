/**
 * Read a Release Commit at a commit, without the working tree, and the state
 * of its version on GitHub. CI planning and release creation share these
 * reads, so both apply the same rules to the same commit.
 */
import { parseArgs } from "node:util";

import { CONFIG_FILE, parseConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { ghFind, ghJson } from "../github/gh.mjs";
import { commitTree, readJson, releasePackages } from "./packages.mjs";
import { firstSection, releaseSubjectVersion, STABLE_VERSION } from "./release-commit.mjs";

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

/**
 * The version, notes, and public packages of the Release Commit `sha`: its
 * subject is exactly `chore: release X.Y.Z`, the root package.json and every
 * public package of `release.packages` carry X.Y.Z, and CHANGELOG.md starts
 * with an X.Y.Z section with notes. Throws the first broken rule.
 */
export function releaseCommit(sha) {
  const subject = subjectOf(sha);
  const version = releaseSubjectVersion(subject);
  if (!STABLE_VERSION.test(version)) {
    throw new Error(
      `${short(sha)} "${subject}" is not a Release Commit: its subject must be exactly "chore: release X.Y.Z".`,
    );
  }
  const broken = (rule) =>
    new Error(
      `Release Commit ${short(sha)} for ${version}: ${rule} Prepare ${version} again and push a new Release Commit.`,
    );
  const tree = commitTree(sha);
  let packages;
  try {
    const config = parseConfig(tree.readText(CONFIG_FILE) ?? "", `${CONFIG_FILE} at ${short(sha)}`);
    const root = readJson(tree, "package.json");
    if (root.version !== version) {
      throw new Error(`package.json has version ${root.version}, not ${version}.`);
    }
    packages = releasePackages(tree, config.release.packages ?? []);
    for (const { directory, manifest } of packages) {
      if (manifest.version !== version) {
        throw new Error(
          `${directory}/package.json has version ${manifest.version}, not ${version}.`,
        );
      }
    }
  } catch (error) {
    throw Object.assign(broken(error.message), { cause: error });
  }
  const { version: section, notes } = firstSection(tree.readText("CHANGELOG.md") ?? "");
  if (section !== version || !notes) {
    throw broken(
      `CHANGELOG.md must start with a ${version} section with notes, not ${section || "no section"}.`,
    );
  }
  return { sha, version, notes, packages };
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

/** Throw if a later first-parent Release Commit on `head` names `version`. */
export function requireNewest(sha, version, head) {
  const later = git(["rev-list", "--first-parent", `${sha}..${head}`])
    .split("\n")
    .filter(Boolean)
    .find((commit) => releaseSubjectVersion(subjectOf(commit)) === version);
  if (later) {
    throw new Error(
      `Release Commit ${short(sha)} is superseded by ${short(later)} for ${version}; release the newer one.`,
    );
  }
}

/** The commit the tag `vX.Y.Z` points at on GitHub, or null without the tag. */
export function taggedCommit(repo, version) {
  const tag = `v${version}`;
  if (!ghFind(`repos/${repo}/git/ref/tags/${tag}`)) return null;
  // The commits endpoint peels an annotated tag; the tags/ prefix keeps a
  // branch of the same name out.
  return ghFind(`repos/${repo}/commits/tags/${tag}`).sha;
}

/**
 * Check that `sha` may release `version` on `head` and return whether its tag
 * already exists. A tag at the commit decides: a later Release Commit for the
 * same version cannot take it over, so the tagged commit stays releasable.
 */
export function requireReleasable(repo, sha, version, head) {
  requireOnMain(sha, head);
  const tagged = taggedCommit(repo, version);
  if (tagged && tagged !== sha) {
    throw new Error(
      `v${version} exists at ${short(tagged)}, not ${short(sha)}; a tagged version is consumed and a tag is never moved. Prepare a newer version.`,
    );
  }
  if (!tagged) requireNewest(sha, version, head);
  return Boolean(tagged);
}

/**
 * The GitHub release of `vX.Y.Z`, draft or published, or null. GitHub's
 * release-by-tag endpoint answers only published releases, so drafts are found
 * in the list.
 */
export function releaseOf(repo, version) {
  const pages = ghJson(["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`]);
  return pages.flat().find((release) => release.tag_name === `v${version}`) ?? null;
}
