import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { temporaryDirectory } from "./helpers.mjs";

/**
 * The breaking-type program of the Hook Baseline, read from pkl/hk.pkl so the
 * test runs the text hk runs. A `#"""` string has no escapes, and its closing
 * delimiter at column 0 strips no indentation, so the text between the
 * delimiters is the program.
 */
function breakingTypeProgram() {
  const module = readFileSync(new URL("../pkl/hk.pkl", import.meta.url), "utf8");
  const match = /^local breakingTypeProgram = #"""\n([\s\S]*?)\n"""#$/m.exec(module);
  assert.ok(match, 'pkl/hk.pkl defines breakingTypeProgram as a #""" string');
  return match[1];
}

const program = breakingTypeProgram();

/** Run the program on the commit message `message` like hk's commit-msg hook. */
function check(message) {
  const file = join(temporaryDirectory("devkit-breaking-type-test-"), "COMMIT_EDITMSG");
  writeFileSync(file, message);
  return spawnSync("awk", [program, file], { encoding: "utf8" });
}

const accepts = (message) => {
  const result = check(message);
  assert.equal(result.status, 0, `${JSON.stringify(message)}: ${result.stderr}`);
};

const rejects = (message, type) => {
  const result = check(message);
  assert.equal(result.status, 1, JSON.stringify(message));
  assert.match(result.stderr, new RegExp(`breaking change marker on type "${type}"`));
};

describe("the breaking-type commit-msg step", () => {
  it("accepts a commit without a breaking marker", () => {
    accepts("feat: x\n");
    accepts("docs: x\n\nThis mentions BREAKING CHANGE: y in the middle of a line.\n");
  });

  it("accepts a breaking marker on a type that changes installed behavior", () => {
    accepts("feat(api)!: x\n");
    accepts("fix: x\n\nBREAKING CHANGE: y\n");
  });

  it("rejects a breaking marker on any other type", () => {
    rejects("ci!: x\n", "ci");
    rejects("docs: x\n\nBREAKING CHANGE: y\n", "docs");
    rejects("docs: x\n\nBREAKING-CHANGE: y\n", "docs");
  });

  it("counts only a footer line, not a bullet, as a BREAKING CHANGE footer", () => {
    accepts("docs: x\n\n* BREAKING CHANGE: y\n");
  });

  it("skips the titles hk's check-conventional-commit skips", () => {
    accepts("fixup! ci!: x\n");
    accepts('Revert "ci!: x"\n\nThis reverts commit 0123456.\n');
  });

  it("ignores comment lines and everything below the scissors line", () => {
    accepts("# ci!: x\n\nfeat: x\n");
    accepts(
      "docs: x\n\n# ------------------------ >8 ------------------------\nBREAKING CHANGE: y\n",
    );
  });

  it("reads a message with CRLF line endings", () => {
    accepts("\r\nfix: x\r\n\r\nBREAKING CHANGE: y\r\n");
    rejects("ci!: x\r\n", "ci");
    rejects("docs: x\r\n\r\nBREAKING CHANGE: y\r\n", "docs");
  });
});
