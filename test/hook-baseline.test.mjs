import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { temporaryDirectory } from "./helpers.mjs";

const baseline = readFileSync(fileURLToPath(new URL("../pkl/hk.pkl", import.meta.url)), "utf8");
// The pattern of the pkl release check in .github/workflows/ci.yml.
const minimum = /^local minimumDevkitVersion = "(\d+\.\d+\.\d+)"$/m.exec(baseline)?.[1];
// The script contains no backslash, so the Pkl string is its text as written.
const script = /\["DEVKIT_VERSION_CHECK"\] = """\n([\s\S]*?)\n\s*"""/.exec(baseline)?.[1];

/** Run the commitlint step's version check in a repository with `installed` devkit, or none. */
function versionCheck(installed) {
  const repo = temporaryDirectory("devkit-hook-baseline-test-");
  if (installed) {
    const devkit = join(repo, "node_modules", "@mrclrchtr", "devkit");
    mkdirSync(devkit, { recursive: true });
    writeFileSync(join(devkit, "package.json"), JSON.stringify({ version: installed }));
  }
  return spawnSync(process.execPath, ["-e", script, minimum], { cwd: repo, encoding: "utf8" });
}

describe("Hook Baseline devkit version check", () => {
  it("names the needed and the installed version when devkit is older", () => {
    for (const installed of ["1.2.0", "1.2.99", "0.9.9", "not-a-version"]) {
      const result = versionCheck(installed);

      assert.equal(result.status, 1, installed);
      assert.equal(
        result.stderr.trim(),
        `The Hook Baseline needs @mrclrchtr/devkit >= ${minimum} (installed: ${installed}); raise it in package.json and run the repository's install command.`,
      );
    }
  });

  it("names the install when node_modules lacks devkit", () => {
    const result = versionCheck(undefined);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /needs @mrclrchtr\/devkit >= \S+ in node_modules; add it/);
  });

  it("passes the minimum and newer versions, compared by number", () => {
    const [major, minor, patch] = minimum.split(".").map(Number);
    const newer = [
      `${major}.${minor + 7}.0`,
      `${major}.${minor}.${patch + 10}`,
      `${major + 1}.0.0`,
    ];
    for (const installed of [minimum, ...newer]) {
      const result = versionCheck(installed);

      assert.equal(result.status, 0, `${installed}: ${result.stderr}`);
    }
  });

  it("is the version the Hook Baseline reference names", () => {
    const reference = readFileSync(
      fileURLToPath(new URL("../docs/reference/hook-baseline.md", import.meta.url)),
      "utf8",
    );

    assert.match(
      reference,
      new RegExp(`\`@mrclrchtr/devkit\` ${minimum.replaceAll(".", "\\.")}\\s`),
    );
  });
});
