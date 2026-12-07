import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

// The commitlint step's own `tests` cover its version check (`hk test`, hk step
// `hook-baseline-tests`); this keeps the reference in step with its minimums.
it("names the minimum devkit versions of the Hook Baseline in its reference", () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  const baseline = read("../pkl/hk.pkl");
  const reference = read("../docs/reference/hook-baseline.md");
  // The same version format as the pkl release check in .github/workflows/ci.yml.
  const minimum = (name) =>
    new RegExp(`^local ${name} = "(\\d+\\.\\d+\\.\\d+)"$`, "m").exec(baseline)?.[1];
  const escaped = (version) => version.replaceAll(".", "\\.");

  const inNodeModules = minimum("minimumDevkitVersion");
  assert.ok(inNodeModules, "pkl/hk.pkl sets no minimumDevkitVersion");
  assert.match(reference, new RegExp(`\`@mrclrchtr/devkit\` ${escaped(inNodeModules)}\\s`));

  const onPath = minimum("minimumPathDevkitVersion");
  assert.ok(onPath, "pkl/hk.pkl sets no minimumPathDevkitVersion");
  assert.match(reference, new RegExp(`\`PATH\`, ${escaped(onPath)} or newer`));
});
