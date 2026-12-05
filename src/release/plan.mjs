/**
 * Plan a CI run from its GitHub Actions event: `checks` for pull requests and
 * ordinary pushes, `release` for a valid Release Commit at the tip of a main
 * push, and the retries of a manual run, `release` for `release_sha` and
 * `publish` for `publish_tag`. It writes `mode`, `sha`, `version`, and the
 * Release Unit `unit` to GITHUB_OUTPUT, so later jobs check out the planned
 * commit and run the steps of its unit.
 *
 * A push whose tip subject starts like a Release Commit but breaks a rule
 * fails instead of running as an ordinary push, so a broken release does not
 * pass silently. A version is consumed by its tag: a tag at another commit
 * fails the plan. The pkl unit has nothing to publish after its release, so
 * `publish_tag` takes only npm tags.
 */
import { appendFileSync, readFileSync } from "node:fs";

import { git } from "../git.mjs";
import { STABLE_VERSION } from "./release-commit.mjs";
import {
  isReleaseShaped,
  releaseCommit,
  releaseOf,
  requireOnMain,
  requireReleasable,
  short,
  taggedCommit,
} from "./release-state.mjs";
import { NPM_UNIT, unitForTag } from "./units.mjs";

const MAIN_REF = "refs/heads/main";
const NOTHING = "Nothing was tagged or published.";

export const USAGE = "Usage: devkit release plan";

const isSha = (value) => /^[0-9a-f]{40}$/.test(value ?? "");

function releasePlan(repo, sha, head) {
  requireOnMain(sha, head);
  const { unit, version } = releaseCommit(sha);
  requireReleasable(repo, sha, unit, version, head);
  return { mode: "release", sha, version, unit: unit.name, tag: unit.tag(version) };
}

function publishPlan(repo, tag, head) {
  const unit = unitForTag(tag);
  if (unit?.pklPackage) {
    const sha = taggedCommit(repo, tag) ?? "<the full SHA of its Release Commit>";
    throw new Error(
      `publish_tag ${tag} names a ${unit.name} release, which has nothing to publish; finish its release with release_sha=${sha}.`,
    );
  }
  const version = unit ? tag.slice(unit.tagPrefix.length) : "";
  if (!unit || !STABLE_VERSION.test(version)) {
    throw new Error(
      `publish_tag ${tag} is not a release tag ${NPM_UNIT.tag("X.Y.Z")}; give a tag such as ${NPM_UNIT.tag("1.2.0")}.`,
    );
  }
  const sha = taggedCommit(repo, tag);
  if (!sha) throw new Error(`publish_tag ${tag} does not exist; release with release_sha instead.`);
  const release = releaseOf(repo, tag);
  if (!release || release.draft) {
    throw new Error(`${tag} has no published GitHub release; finish it with release_sha=${sha}.`);
  }
  requireOnMain(sha, head);
  releaseCommit(sha);
  return { mode: "publish", sha, version, unit: unit.name, tag };
}

function dispatchPlan(repo, inputs, checks) {
  const { release_sha: releaseSha = "", publish_tag: publishTag = "" } = inputs ?? {};
  if (!releaseSha && !publishTag) return checks;
  if (releaseSha && publishTag) throw new Error("Give release_sha or publish_tag, not both.");
  if (process.env.GITHUB_REF !== MAIN_REF) {
    throw new Error(
      `Release retries run on main, not ${process.env.GITHUB_REF}; dispatch on main.`,
    );
  }
  if (releaseSha) {
    if (!isSha(releaseSha)) {
      throw new Error(
        `release_sha ${releaseSha} is not a full commit SHA; give all 40 hex digits.`,
      );
    }
    return releasePlan(repo, releaseSha, checks.sha);
  }
  return publishPlan(repo, publishTag, checks.sha);
}

/** The plan of the current GitHub Actions event. */
export function planRun() {
  const {
    GITHUB_EVENT_NAME: event,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: head,
  } = process.env;
  if (!event || !eventPath || !repo || !isSha(head)) {
    throw new Error(
      "Run release plan in GitHub Actions: it reads GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REF, GITHUB_REPOSITORY, and GITHUB_SHA.",
    );
  }
  if (git(["rev-parse", "HEAD"]) !== head) {
    throw new Error(`The checkout is not the event commit ${short(head)}; check out GITHUB_SHA.`);
  }
  const checks = { mode: "checks", sha: head, version: "", unit: "" };
  const payload = JSON.parse(readFileSync(eventPath, "utf8"));
  if (event === "workflow_dispatch") return dispatchPlan(repo, payload.inputs, checks);
  if (event !== "push" || ref !== MAIN_REF || !isReleaseShaped(head)) return checks;
  return releasePlan(repo, head, head);
}

export function releasePlanCommand(argv, log = console.log) {
  let plan;
  try {
    if (argv.length > 0) throw new Error(USAGE);
    plan = planRun();
  } catch (error) {
    throw new Error(`${error.message}\n${NOTHING}`, { cause: error });
  }
  const output = `mode=${plan.mode}\nsha=${plan.sha}\nversion=${plan.version}\nunit=${plan.unit}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
  log(
    plan.mode === "checks"
      ? `✓ checks for ${short(plan.sha)}`
      : `✓ ${plan.mode} ${plan.tag} at ${short(plan.sha)}`,
  );
}
