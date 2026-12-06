/**
 * The Release Units of a repository and what prepare, plan, create, and
 * publish need to know of each: its tag, its Release Commit subject, its
 * changelog, the git-cliff arguments that select its commits and tags, how a
 * tree carries its version, and what its release delivers. The commands ask
 * the unit instead of comparing unit names or tag prefixes.
 *
 * The npm unit always exists. The pkl unit exists when `pkl` in the
 * `[release]` table names the directory of a PklProject. Its version has no
 * literal in the tree: the release sets it when packaging, so the subject and
 * the first changelog section carry it.
 */
import { CONFIG_FILE } from "../config.mjs";
import { readJson, releasePackages } from "./packages.mjs";
import { firstSection } from "./release-commit.mjs";

/** The rules of a Release Commit subject that starts with `prefix`. */
function releaseSubject(prefix) {
  const escaped = prefix.replace(/[()]/g, "\\$&");
  const exact = new RegExp(`^${escaped} (\\S+)$`);
  // Any subject a Release Commit could be meant by, such as a squash title
  // `chore: release 1.2.0 (#7)`: CI fails it instead of treating it as ordinary.
  const shaped = new RegExp(`^${escaped}\\b`);
  return {
    subject: (version) => `${prefix} ${version}`,
    subjectVersion: (subject) => exact.exec(subject)?.[1] ?? "",
    isShaped: (subject) => shaped.test(subject),
  };
}

const tagPattern = (prefix) => `^${prefix}[0-9]+\\.[0-9]+\\.[0-9]+$`;

/**
 * What a unit is in every repository: its name, its tags, its Release Commit
 * subject, the label of its versions in messages, and `pklPackage`, whether
 * its GitHub release carries a Pkl package instead of npm publishing packages.
 * `enabledBy` is the key of the `[release]` table that enables the unit; a
 * unit without it always exists.
 * @param {{ name: string, tagPrefix: string, subjectPrefix: string, label: (version: string) => string, pklPackage: boolean, enabledBy?: string }} kind
 */
function unitKind({ name, tagPrefix, subjectPrefix, label, pklPackage, enabledBy }) {
  return {
    name,
    tagPrefix,
    tag: (version) => `${tagPrefix}${version}`,
    ...releaseSubject(subjectPrefix),
    label,
    pklPackage,
    enabledBy,
  };
}

export const NPM_UNIT = unitKind({
  name: "npm",
  tagPrefix: "v",
  subjectPrefix: "chore: release",
  label: (version) => version,
  pklPackage: false,
});

export const PKL_UNIT = unitKind({
  name: "pkl",
  tagPrefix: "pkl-v",
  subjectPrefix: "chore(pkl): release",
  label: (version) => `pkl ${version}`,
  pklPackage: true,
  enabledBy: "pkl",
});

const KINDS = [NPM_UNIT, PKL_UNIT];

/** The unit whose Release Commit `subject` resembles, valid or not, or null. */
export const unitForSubject = (subject) => KINDS.find((kind) => kind.isShaped(subject)) ?? null;

/** The unit whose tags start like `tag`, whether or not a version follows, or null. */
export const unitForTag = (tag) => KINDS.find((kind) => tag.startsWith(kind.tagPrefix)) ?? null;

function npmUnit(release, pklDirectory) {
  return {
    ...NPM_UNIT,
    changelog: "CHANGELOG.md",
    // With a pkl unit, its tags and the commits that change only its directory
    // belong to it alone; a commit that also changes other files counts for both.
    cliffArgs: pklDirectory
      ? ["--exclude-path", `${pklDirectory}/**`, "--tag-pattern", tagPattern(NPM_UNIT.tagPrefix)]
      : [],
    cliffEnv: {},
    /**
     * The version files of `tree`, the root package.json and the public
     * packages of `release.packages`, with the packages and the root version.
     */
    read(tree) {
      const packages = releasePackages(tree, release.packages ?? []);
      return {
        current: readJson(tree, "package.json").version,
        manifests: [
          "package.json",
          ...packages.map(({ directory }) => `${directory}/package.json`),
        ],
        packages,
      };
    },
  };
}

function pklUnit(directory) {
  const { tagPrefix } = PKL_UNIT;
  const changelog = `${directory}/CHANGELOG.md`;
  return {
    ...PKL_UNIT,
    changelog,
    directory,
    cliffArgs: ["--include-path", `${directory}/**`, "--tag-pattern", tagPattern(tagPrefix)],
    // git-cliff's first version must match the tag pattern, or it fails.
    cliffEnv: { GIT_CLIFF__BUMP__INITIAL_TAG: `${tagPrefix}0.1.0` },
    /** No file carries the version; the first changelog section is the current one. */
    read(tree) {
      if (tree.readText(`${directory}/PklProject`) === null) {
        throw new Error(
          `${directory}/PklProject is missing; add it, or set release.pkl in ${CONFIG_FILE} to the directory of the PklProject.`,
        );
      }
      return {
        current: firstSection(tree.readText(changelog) ?? "").version,
        manifests: [],
        packages: [],
      };
    },
  };
}

export const UNIT_NAMES = KINDS.map((kind) => kind.name);

/** Every unit that the `[release]` table `release` enables. */
export const releaseUnits = (release) =>
  KINDS.filter((kind) => !kind.enabledBy || release[kind.enabledBy]).map((kind) =>
    releaseUnit(release, kind.name),
  );

/**
 * The unit `name` of the `[release]` table `release`; an error names an
 * unknown unit or a pkl unit that the table does not enable.
 */
export function releaseUnit(release, name) {
  const pklDirectory = release.pkl?.replace(/\/+$/, "");
  if (name === NPM_UNIT.name) return npmUnit(release, pklDirectory);
  if (name !== PKL_UNIT.name) {
    throw new Error(`Unknown unit ${name}; give ${UNIT_NAMES.join(" or ")}.`);
  }
  if (!pklDirectory) {
    throw new Error(
      `release.pkl in ${CONFIG_FILE} names no directory, so there is no pkl unit; set it to the directory of the PklProject.`,
    );
  }
  return pklUnit(pklDirectory);
}
