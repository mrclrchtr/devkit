/**
 * Create the `vX.Y.Z` tag and the GitHub release of a verified Release Commit,
 * or finish what an earlier run left: an existing tag must point at the commit
 * and is never moved, and an existing release must be published. The release
 * body is the first CHANGELOG.md section of the commit.
 *
 * It needs a gh token that may create the tag; the `release tag creation`
 * ruleset lets only the release GitHub App do that.
 */
import { parseArgs } from "node:util";

import { runGit } from "../git.mjs";
import { currentRepository, ghPost } from "../github/gh.mjs";
import { releaseCommit, releaseOf, requireReleasable, short } from "./release-state.mjs";

const ORIGIN_MAIN = "origin/main";
const NOTHING = "Nothing was tagged or released.";

export const USAGE = "Usage: devkit release create --sha <commit>";

/** The state of `sha`'s release and what it still needs; it writes nothing. */
function check(sha) {
  const { version, notes } = releaseCommit(sha);
  const head = runGit([
    "rev-parse",
    "--verify",
    "--quiet",
    `${ORIGIN_MAIN}^{commit}`,
  ]).stdout.trim();
  if (!head) throw new Error(`${ORIGIN_MAIN} is missing; fetch it (git fetch origin main).`);
  const repo = currentRepository();
  const tagged = requireReleasable(repo, sha, version, head);
  const release = releaseOf(repo, version);
  if (release?.draft) {
    throw new Error(
      `v${version} has a draft release; publish or delete it on GitHub, then run create again.`,
    );
  }
  return { repo, tag: `v${version}`, notes, tagged, released: Boolean(release) };
}

/** Tag and release `sha`; returns what it created. */
export function createRelease(sha) {
  let state;
  try {
    state = check(sha);
  } catch (error) {
    throw new Error(`${error.message}\n${NOTHING}`, { cause: error });
  }
  const { repo, tag, notes, tagged, released } = state;
  const created = [];
  if (!tagged) {
    ghPost(`repos/${repo}/git/refs`, { ref: `refs/tags/${tag}`, sha });
    created.push(`tag ${tag}`);
  }
  if (!released) {
    try {
      // "legacy" lets GitHub mark the highest version Latest, so a retry of an
      // older version does not take Latest from a newer one.
      ghPost(`repos/${repo}/releases`, {
        tag_name: tag,
        name: tag,
        body: notes,
        draft: false,
        prerelease: false,
        make_latest: "legacy",
      });
    } catch (error) {
      throw new Error(
        `${error.message}\n${tag} exists at ${short(sha)} without a release; run create again, or dispatch CI with release_sha=${sha}.`,
        { cause: error },
      );
    }
    created.push(`release ${tag}`);
  }
  return { tag, created };
}

export function releaseCreate(argv, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { sha: { type: "string" } } }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  if (!values.sha) throw new Error(USAGE);
  const sha = runGit(["rev-parse", "--verify", "--quiet", `${values.sha}^{commit}`]).stdout.trim();
  if (!sha) throw new Error(`Unknown commit: ${values.sha}; fetch it first.\n${NOTHING}`);
  const { tag, created } = createRelease(sha);
  log(
    created.length > 0
      ? `✓ created ${created.join(" and ")} at ${short(sha)}`
      : `✓ ${tag} and its release exist at ${short(sha)}; nothing to do`,
  );
}
