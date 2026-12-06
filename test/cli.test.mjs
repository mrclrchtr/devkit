import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { it } from "node:test";

import { devkit, isolatedEnv } from "./helpers.mjs";

it("prints the version from devkit's package.json and exits 0", () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  const result = devkit(tmpdir(), isolatedEnv(), "--version");

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${version}\n`);
  assert.equal(result.stderr, "");
});
