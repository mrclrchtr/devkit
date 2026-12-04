/**
 * The packages that share the release version, read from the working tree or
 * from a commit through the same tree interface: `readText(path)` returns a
 * file's text or null, `subdirectories(path)` the names of its directories or
 * null when it is missing.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_FILE } from "../config.mjs";
import { runGit } from "../git.mjs";

export function workingTree(root) {
  return {
    readText: (path) =>
      existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null,
    subdirectories: (path) =>
      existsSync(join(root, path))
        ? readdirSync(join(root, path), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
        : null,
  };
}

export function commitTree(sha) {
  return {
    readText: (path) => {
      const result = runGit(["show", `${sha}:${path}`]);
      return result.status === 0 ? result.stdout : null;
    },
    subdirectories: (path) => {
      if (runGit(["cat-file", "-e", `${sha}:${path}`]).status !== 0) return null;
      return runGit(["ls-tree", "-d", "--name-only", `${sha}:${path}`])
        .stdout.split("\n")
        .filter(Boolean);
    },
  };
}

/** The parsed JSON of `path` in `tree`; an error names a missing or broken file. */
export function readJson(tree, path) {
  const text = tree.readText(path);
  if (text === null) throw new Error(`${path} is missing.`);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not readable JSON: ${error.message}.`, { cause: error });
  }
}

/**
 * The public packages of `patterns` (`packages` in the `[release]` table) as
 * `{ directory, manifest }`. An entry is a directory, or `dir/*` for each
 * subdirectory with a `package.json`.
 */
export function releasePackages(tree, patterns) {
  const directories = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) {
      if (tree.readText(`${pattern}/package.json`) === null) {
        throw new Error(
          `${CONFIG_FILE}: release.packages names ${pattern}, which has no package.json.`,
        );
      }
      return [pattern];
    }
    const parent = pattern.slice(0, -2);
    const names = tree.subdirectories(parent);
    if (names === null) {
      throw new Error(
        `${CONFIG_FILE}: release.packages names ${pattern}, but ${parent} is missing.`,
      );
    }
    return names
      .map((name) => `${parent}/${name}`)
      .filter((directory) => tree.readText(`${directory}/package.json`) !== null)
      .sort();
  });
  return directories
    .map((directory) => ({ directory, manifest: readJson(tree, `${directory}/package.json`) }))
    .filter(({ manifest }) => manifest.private !== true);
}
