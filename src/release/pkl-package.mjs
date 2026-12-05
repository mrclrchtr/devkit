/**
 * Build the Pkl package of a pkl Release Commit with `pkl project package`
 * from the commit's tree, not the working tree, so `release create` needs no
 * checkout of the commit. pkl's own publish check fails when the package URL
 * already serves different content for the version.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { runGit } from "../git.mjs";
import { miseExec, outputTail } from "../mise.mjs";
import { short } from "./release-state.mjs";

/**
 * The broken rules of the package files `names` in `directory` for `tag`:
 * exactly the metadata `<name>@X.Y.Z`, the zip, and a `.sha256` of each,
 * metadata of the version, and a zip URL on the release of `tag`, because
 * an import resolves only through the assets of that release.
 */
export function packageProblems(directory, names, tag, version) {
  const metadataName = names.find((name) => name.endsWith(`@${version}`));
  if (!metadataName)
    return [`no metadata file <name>@${version} among ${names.join(", ") || "none"}`];
  const expected = ["", ".sha256", ".zip", ".zip.sha256"].map((end) => `${metadataName}${end}`);
  const problems = [];
  const missing = expected.filter((name) => !names.includes(name));
  const extra = names.filter((name) => !expected.includes(name));
  if (missing.length > 0) problems.push(`missing ${missing.join(", ")}`);
  if (extra.length > 0) problems.push(`unexpected ${extra.join(", ")}`);
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(join(directory, metadataName), "utf8"));
  } catch (error) {
    return [...problems, `${metadataName} is not JSON: ${error.message}`];
  }
  if (metadata.version !== version) {
    problems.push(`${metadataName} has version ${metadata.version}, not ${version}`);
  }
  const zipUrl = `/${tag}/${metadataName}.zip`;
  if (!String(metadata.packageZipUrl ?? "").endsWith(zipUrl)) {
    problems.push(`packageZipUrl ${metadata.packageZipUrl} does not end with ${zipUrl}`);
  }
  return problems;
}

/**
 * Package the directory of the pkl `unit` at commit `sha` as `version` into
 * `out`, an empty temporary directory, and return the paths of the package
 * files for the release of the unit's tag. It runs pkl through mise in `root`.
 */
export function buildPackage({ root, sha, unit, version, out }) {
  const { directory } = unit;
  const tag = unit.tag(version);
  const archive = join(out, "source.tar");
  const source = join(out, "source");
  const files = join(out, "package");
  mkdirSync(source);
  const exported = runGit(["archive", "--output", archive, sha, "--", directory], { cwd: root });
  if (exported.status !== 0) {
    throw new Error(
      `git archive of ${directory} at ${short(sha)} failed:\n${outputTail(exported)}`,
    );
  }
  const extracted = spawnSync("tar", ["-xf", archive, "-C", source], { encoding: "utf8" });
  if (extracted.error || extracted.status !== 0) {
    throw new Error(
      `tar could not extract ${directory}: ${extracted.error?.message ?? extracted.stderr.trim()}`,
    );
  }
  const result = miseExec(
    [
      "pkl",
      "project",
      "package",
      join(source, directory),
      "-e",
      `VERSION=${version}`,
      "--output-path",
      files,
    ],
    { cwd: root },
  );
  if (result.status !== 0) {
    throw new Error(
      `pkl project package of ${directory} as ${version} failed:\n${outputTail(result)}`,
    );
  }
  const names = readdirSync(files).sort();
  const problems = packageProblems(files, names, tag, version);
  if (problems.length > 0) {
    throw new Error(
      `The Pkl package of ${directory} is broken:\n  ${problems.join("\n  ")}\nFix it, prepare pkl ${version} again, and push a new Release Commit.`,
    );
  }
  return names.map((name) => join(files, name));
}
