/**
 * The rules of a Release Commit: its subject, stable versions, and the
 * sections of `CHANGELOG.md`.
 */

/** A stable SemVer version without a `v` prefix; releases have no prereleases. */
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const RELEASE_SUBJECT = /^chore: release (\S+)$/;

/** Negative, zero, or positive as stable version `a` sorts before, with, or after `b`. */
export function compareVersions(a, b) {
  const left = STABLE_VERSION.exec(a).slice(1).map(Number);
  const right = STABLE_VERSION.exec(b).slice(1).map(Number);
  return left.map((part, index) => part - right[index]).find((difference) => difference) ?? 0;
}

/** The version a `chore: release X.Y.Z` subject names, or "" for any other subject. */
export function releaseSubjectVersion(subject) {
  return RELEASE_SUBJECT.exec(subject)?.[1] ?? "";
}

/** The version of the first `## X.Y.Z` or `## [X.Y.Z](…)` section of a changelog, or "". */
export function firstSectionVersion(changelog) {
  const heading = changelog.split(/^## /m)[1]?.split("\n")[0] ?? "";
  const match = /^(?:\[([^\]]+)\]|(\S+))/.exec(heading);
  return match?.[1] ?? match?.[2] ?? "";
}

/** The changelog with `section` before its first `## ` section, so a title stays on top. */
export function insertSection(changelog, section) {
  const index = changelog.search(/^## /m);
  const head = (index === -1 ? changelog : changelog.slice(0, index)).trimEnd();
  const rest = index === -1 ? "" : changelog.slice(index);
  return `${head ? `${head}\n\n` : ""}${section.trim()}\n\n${rest}`.replace(/\n*$/, "\n");
}

/** Whether a git-cliff draft lists at least one commit, as a `*` or `-` bullet. */
export const hasNotes = (draft) => /^[*-] /m.test(draft);
