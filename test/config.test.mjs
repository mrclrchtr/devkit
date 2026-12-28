import assert from "node:assert/strict";
import { it } from "node:test";

import { parseConfig } from "../src/config.mjs";

it("rejects inherited names as unknown tables and keys", () => {
  for (const name of ["constructor", "toString", "__proto__"]) {
    assert.throws(() => parseConfig(`[${name}]\n`), /unknown table/);
    assert.throws(() => parseConfig(`[land]\n${name} = true\n`), /unknown key/);
  }
});

it("rejects a blank or non-string land check", () => {
  for (const value of ['"  "', "true", '["test"]']) {
    assert.throws(
      () => parseConfig(`[land]\ncheck = ${value}\n`),
      /land\.check must be a non-empty string/,
    );
  }
});

it("rejects unsafe selection policies before running any commands", () => {
  const valid = `[land]
check = "verify"
[land.selection]
implementations = ["scripts/"]
inputs = []
covers = ["suite"]
[land.selection.checks.suite]
run = "test"
covers = ["lint"]
[land.selection.checks.lint]
paths = ["src/index.js"]
run = "lint"`;
  assert.doesNotThrow(() => parseConfig(valid));
  for (const [from, to, error] of [
    ['check = "verify"', "", /requires land.check/],
    ['"scripts/"', "", /must not be empty/],
    ['"scripts/"', '"devkit.toml"', /cannot include/],
    ["inputs", "input", /unknown key/],
    ["src/index.js", "../file", /literal/],
    ["src/index.js", "src/*", /literal/],
    ["checks.suite", "checks.full", /reserved/],
    ['run = "test"', 'run = " "', /non-empty/],
    ['covers = ["lint"]', 'covers = ["missing"]', /unknown check/],
    ['covers = ["lint"]', 'covers = ["suite"]', /cycle/],
    ['covers = ["lint"]', "", /path-selected/],
    ['run = "lint"', 'run = "lint"\ncovers = ["suite"]', /cycle/],
  ])
    assert.throws(() => parseConfig(valid.replace(from, to)), error);
});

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
