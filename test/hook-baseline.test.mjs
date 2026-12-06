import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

// The commitlint step's own `tests` cover its version check (`hk test`, hk step
// `hook-baseline-tests`); this keeps the reference in step with its minimum.
it("names the minimum devkit version of the Hook Baseline in its reference", () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  // The pattern of the pkl release check in .github/workflows/ci.yml.
  const minimum = /^local minimumDevkitVersion = "(\d+\.\d+\.\d+)"$/m.exec(
    read("../pkl/hk.pkl"),
  )?.[1];

  assert.ok(minimum, "pkl/hk.pkl sets no minimumDevkitVersion");
  assert.match(
    read("../docs/reference/hook-baseline.md"),
    new RegExp(`\`@mrclrchtr/devkit\` ${minimum.replaceAll(".", "\\.")}\\s`),
  );
});
