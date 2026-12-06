/**
 * The rules of a Release Commit: stable versions and the sections of its
 * changelog. The subjects belong to the Release Units (`units.mjs`).
 */

/** A stable SemVer version without a `v` prefix; releases have no prereleases. */
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Negative, zero, or positive as stable version `a` sorts before, with, or after `b`. */
export function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  return left.map((part, index) => part - right[index]).find((difference) => difference) ?? 0;
}

function versionParts(version) {
  const match = STABLE_VERSION.exec(version);
  if (!match) {
    throw new Error(
      `compareVersions got ${version}, not a stable version X.Y.Z; check versions against STABLE_VERSION first.`,
    );
  }
  return match.slice(1).map(Number);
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
