/**
 * The structural rules of a package changelog, which `package-changelogs` in
 * the `[release]` table turns on: whether a change deserves a note stays an
 * editorial decision, but a broken file blocks the release.
 */
import { changelogSections, compareVersions, STABLE_VERSION } from "./release-commit.mjs";

/**
 * The broken rules of a package changelog released as `version`: every `## `
 * section is `## X.Y.Z` or `## [X.Y.Z](…)` with notes, at least one exists,
 * versions are unique and descend, and none is newer than `version`.
 */
export function packageChangelogProblems(changelog, version) {
  const sections = changelogSections(changelog);
  if (sections.length === 0) return ["it has no `## X.Y.Z` section"];
  const problems = [];
  const seen = new Set();
  let previous = "";
  for (const section of sections) {
    if (!STABLE_VERSION.test(section.version)) {
      problems.push(`"## ${section.heading}" is not a version heading`);
      continue;
    }
    if (!section.notes) problems.push(`${section.version} has no notes`);
    if (seen.has(section.version)) problems.push(`${section.version} appears twice`);
    if (previous && compareVersions(section.version, previous) >= 0 && !seen.has(section.version)) {
      problems.push(`${section.version} follows ${previous}; newest comes first`);
    }
    if (compareVersions(section.version, version) > 0) {
      problems.push(`${section.version} is newer than the release ${version}`);
    }
    seen.add(section.version);
    previous = section.version;
  }
  return problems;
}
