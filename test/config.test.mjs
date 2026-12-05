import assert from "node:assert/strict";
import { it } from "node:test";

import { parseConfig } from "../src/config.mjs";

it("accepts a boolean key only as true or false", () => {
  assert.equal(
    parseConfig("[release]\npackage-changelogs = true\n").release["package-changelogs"],
    true,
  );
  assert.throws(
    () => parseConfig('[release]\npackage-changelogs = "yes"\n', "devkit.toml at abc"),
    /^Error: devkit\.toml at abc: release\.package-changelogs must be true or false\.$/,
  );
});

it("accepts a timeout only as a positive number of minutes", () => {
  assert.equal(parseConfig("[land]\ntimeout = 0.5\n").land.timeout, 0.5);
  for (const value of ["0", "-5", '"15"']) {
    assert.throws(
      () => parseConfig(`[land]\ntimeout = ${value}\n`),
      /^Error: devkit\.toml: land\.timeout must be a positive number of minutes\.$/,
    );
  }
});
