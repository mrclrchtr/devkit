/**
 * Create the tag and the GitHub release of a verified Release Commit, or
 * finish what an earlier run left: an existing tag must point at the commit
 * and is never moved. The release body is the first section of the unit's
 * changelog at the commit.
 *
 * The npm unit's release is created published, and an existing one must be
 * published. The pkl unit's release carries the Pkl package files, and an
 * import resolves only through them: the release is created as a draft, gets
 * the missing files, and is published last, so nobody sees it without them.
 * A draft of an earlier run is finished. It never becomes "Latest", which
 * stays with the npm releases.
 *
 * It needs a gh token that may create the tag; the `release tag creation`
 * ruleset lets only the release GitHub App do that.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { git, runGit } from "../git.mjs";
import { currentRepository, gh, ghJson, ghPost } from "../github/gh.mjs";
import { buildPackage } from "./pkl-package.mjs";
import { releaseCommit, releaseOf, requireReleasable, shaOption, short } from "./release-state.mjs";

const ORIGIN_MAIN = "origin/main";
const NOTHING = "Nothing was tagged or released.";

export const USAGE = "Usage: devkit release create --sha <commit>";

/** The state of `sha`'s release and what it still needs; it writes nothing but `out`. */
function planRelease(sha, out) {
  const { unit, version, notes } = releaseCommit(sha);
  const head = runGit([
    "rev-parse",
    "--verify",
    "--quiet",
    `${ORIGIN_MAIN}^{commit}`,
  ]).stdout.trim();
  if (!head) throw new Error(`${ORIGIN_MAIN} is missing; fetch it (git fetch origin main).`);
  const repo = currentRepository();
  const tagged = requireReleasable(repo, sha, unit, version, head);
  const tag = unit.tag(version);
  const release = releaseOf(repo, tag);
  const state = { repo, unit, tag, notes, tagged, release };
  if (!unit.pklPackage) {
    if (release?.draft) {
      throw new Error(
        `${tag} has a draft release; publish or delete it on GitHub, then run create again.`,
      );
    }
    return { ...state, files: [] };
  }
  // Built every time: pkl's publish check also compares a published release.
  const root = git(["rev-parse", "--show-toplevel"]);
  const files = buildPackage({ root, sha, unit, version, out });
  const attached = new Set((release?.assets ?? []).map((asset) => asset.name));
  return { ...state, files: files.filter((file) => !attached.has(basename(file))) };
}

/** Create the GitHub release of `tag` with `notes`; it is never a prerelease. */
function postRelease(repo, tag, notes, { draft, makeLatest }) {
  return ghPost(`repos/${repo}/releases`, {
    tag_name: tag,
    name: tag,
    body: notes,
    draft,
    prerelease: false,
    make_latest: makeLatest,
  });
}

/** Create or finish the draft release of the pkl unit with `files`; returns what it did. */
function finishPackageRelease({ repo, tag, notes, release, files }) {
  const done = [];
  let draft = release;
  if (!draft) {
    draft = postRelease(repo, tag, notes, { draft: true, makeLatest: "false" });
    done.push(`draft release ${tag}`);
  }
  if (files.length > 0) {
    gh(["release", "upload", tag, "--repo", repo, ...files]);
    done.push(`assets ${files.map((file) => basename(file)).join(", ")}`);
  }
  if (draft.draft !== false) {
    ghJson(["api", "--method", "PATCH", `repos/${repo}/releases/${draft.id}`, "--input", "-"], {
      input: JSON.stringify({ draft: false, make_latest: "false" }),
    });
    done.push(`published release ${tag}`);
  }
  return done;
}

/** Tag and release `sha`; returns what it created. */
export function createRelease(sha) {
  const out = mkdtempSync(join(tmpdir(), "devkit-create-"));
  try {
    let state;
    try {
      state = planRelease(sha, out);
    } catch (error) {
      throw new Error(`${error.message}\n${NOTHING}`, { cause: error });
    }
    const { repo, unit, tag, notes, tagged, release } = state;
    const created = [];
    if (!tagged) {
      ghPost(`repos/${repo}/git/refs`, { ref: `refs/tags/${tag}`, sha });
      created.push(`tag ${tag}`);
    }
    if (unit.pklPackage) {
      try {
        created.push(...finishPackageRelease(state));
      } catch (error) {
        throw new Error(
          `${error.message}\n${tag} exists at ${short(sha)}, but its release is not published with all package files; run create again, or dispatch CI with release_sha=${sha}.`,
          { cause: error },
        );
      }
    } else if (!release) {
      try {
        // "legacy" lets GitHub mark the highest version Latest, so a retry of an
        // older version does not take Latest from a newer one.
        postRelease(repo, tag, notes, { draft: false, makeLatest: "legacy" });
      } catch (error) {
        throw new Error(
          `${error.message}\n${tag} exists at ${short(sha)} without a release; run create again, or dispatch CI with release_sha=${sha}.`,
          { cause: error },
        );
      }
      created.push(`release ${tag}`);
    }
    return { tag, created };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

export function releaseCreate(argv, log = console.log) {
  const { sha } = shaOption(argv, USAGE, NOTHING);
  const { tag, created } = createRelease(sha);
  const list = [created.slice(0, -1).join(", "), created.at(-1)].filter(Boolean).join(" and ");
  log(
    created.length > 0
      ? `✓ created ${list} at ${short(sha)}`
      : `✓ ${tag} and its release exist at ${short(sha)}; nothing to do`,
  );
}
