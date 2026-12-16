import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

import { CONFIG_FILE, loadConfig, SCHEMA } from "../src/config.mjs";
import { temporaryDirectory } from "./helpers.mjs";

it("documents every devkit.toml key in the reference example, and the example is valid", () => {
  const reference = readFileSync(
    fileURLToPath(new URL("../docs/reference/configuration.md", import.meta.url)),
    "utf8",
  );
  const example = /^```toml\n([\s\S]*?)^```/m.exec(reference)[1];
  const directory = temporaryDirectory("devkit-reference-test-");
  writeFileSync(join(directory, CONFIG_FILE), example);

  const config = loadConfig(directory);

  assert.deepEqual(Object.keys(config.capacity.phases["app-tests"]), ["cpu"]);
  for (const [table, keys] of Object.entries(SCHEMA)) {
    assert.deepEqual(Object.keys(config[table]).sort(), Object.keys(keys).sort(), table);
  }
});
