import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

import { CONFIG_FILE, loadConfig, SCHEMA } from "../src/config.mjs";

it("documents every devkit.toml key in the README example, and the example is valid", () => {
  const readme = readFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "utf8");
  const example = /^```toml\n([\s\S]*?)^```/m.exec(readme)[1];
  const directory = mkdtempSync(join(tmpdir(), "devkit-readme-test-"));
  try {
    writeFileSync(join(directory, CONFIG_FILE), example);

    const config = loadConfig(directory);

    for (const [table, keys] of Object.entries(SCHEMA)) {
      assert.deepEqual(Object.keys(config[table]).sort(), Object.keys(keys).sort(), table);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
