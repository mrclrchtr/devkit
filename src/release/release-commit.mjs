/**
 * The rules of a Release Commit: its subject, stable versions, and the
 * sections of `CHANGELOG.md`.
 */

/** A stable SemVer version without a `v` prefix; releases have no prereleases. */
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const RELEASE_SUBJECT = /^chore: release (\S+)$/;
// Any subject a Release Commit could be meant by, such as a squash title
// `chore: release 1.2.0 (#7)`: CI fails it instead of treating it as ordinary.
const RELEASE_SHAPED = /^chore: release\b/;

/** Negative, zero, or positive as stable version `a` sorts before, with, or after `b`. */
export function compareVersions(a, b) {
  const left = STABLE_VERSION.exec(a).slice(1).map(Number);
  const right = STABLE_VERSION.exec(b).slice(1).map(Number);
  return left.map((part, index) => part - right[index]).find((difference) => difference) ?? 0;
}

/** Whether a subject starts with `chore: release`, valid or not. */
export const isReleaseShaped = (subject) => RELEASE_SHAPED.test(subject);

/** The version a `chore: release X.Y.Z` subject names, or "" for any other subject. */
export function releaseSubjectVersion(subject) {
  return RELEASE_SUBJECT.exec(subject)?.[1] ?? "";
}

/**
 * Every `## ` section of a changelog as `{ heading, version, notes }`:
 * `version` is the bracketed text of `## [X.Y.Z](…)` or the first word of the
 * heading, which callers check against STABLE_VERSION.
 */
export function changelogSections(changelog) {
  return changelog
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [heading, ...body] = section.split("\n");
      const match = /^(?:\[([^\]]+)\]|(\S+))/.exec(heading);
      return { heading, version: match?.[1] ?? match?.[2] ?? "", notes: body.join("\n").trim() };
    });
}

/** The version and notes of a changelog's first section; an empty version when it has none. */
export function firstSection(changelog) {
  const { version = "", notes = "" } = changelogSections(changelog)[0] ?? {};
  return { version, notes };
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
