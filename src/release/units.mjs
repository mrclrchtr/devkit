/**
 * The Release Units of a repository and what prepare, plan, create, and
 * publish need to know of each: its tag, its Release Commit subject, its
 * changelog, the git-cliff arguments that select its commits and tags, and
 * how a tree carries its version.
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

export const NPM_SUBJECT = releaseSubject("chore: release");
export const PKL_SUBJECT = releaseSubject("chore(pkl): release");

function npmUnit(release, pklDirectory) {
  return {
    name: "npm",
    tagPrefix: "v",
    tag: (version) => `v${version}`,
    changelog: "CHANGELOG.md",
    ...NPM_SUBJECT,
    // With a pkl unit, its tags and the commits that change only its directory
    // belong to it alone; a commit that also changes other files counts for both.
    cliffArgs: pklDirectory
      ? ["--exclude-path", `${pklDirectory}/**`, "--tag-pattern", tagPattern("v")]
      : [],
    cliffEnv: {},
    label: (version) => version,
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
  const tagPrefix = "pkl-v";
  const changelog = `${directory}/CHANGELOG.md`;
  return {
    name: "pkl",
    tagPrefix,
    tag: (version) => `${tagPrefix}${version}`,
    changelog,
    directory,
    ...PKL_SUBJECT,
    cliffArgs: ["--include-path", `${directory}/**`, "--tag-pattern", tagPattern(tagPrefix)],
    // git-cliff's first version must match the tag pattern, or it fails.
    cliffEnv: { GIT_CLIFF__BUMP__INITIAL_TAG: `${tagPrefix}0.1.0` },
    label: (version) => `pkl ${version}`,
    /** No file carries the version; the first changelog section is the current one. */
    read(tree) {
      if (tree.readText(`${directory}/PklProject`) === null) {
        throw new Error(
          `${directory}/PklProject is missing; release.pkl names the directory of the PklProject.`,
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

export const UNIT_NAMES = ["npm", "pkl"];

/**
 * The unit `name` of the `[release]` table `release`; an error names an
 * unknown unit or a pkl unit that the table does not enable.
 */
export function releaseUnit(release, name) {
  const pklDirectory = release.pkl?.replace(/\/+$/, "");
  if (name === "npm") return npmUnit(release, pklDirectory);
  if (name !== "pkl") {
    throw new Error(`Unknown unit ${name}; give ${UNIT_NAMES.join(" or ")}.`);
  }
  if (!pklDirectory) {
    throw new Error(
      `release.pkl in ${CONFIG_FILE} names no directory, so there is no pkl unit; set it to the directory of the PklProject.`,
    );
  }
  return pklUnit(pklDirectory);
}

/** The name of the unit whose Release Commit `subject` resembles, valid or not, or "". */
export function shapedUnitName(subject) {
  if (NPM_SUBJECT.isShaped(subject)) return "npm";
  if (PKL_SUBJECT.isShaped(subject)) return "pkl";
  return "";
}
