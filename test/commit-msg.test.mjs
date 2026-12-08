import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, gitIn, isolatedEnv, temporaryDirectory } from "./helpers.mjs";

/** Run `devkit commit-msg` on the message `message` in a Git repository, as hk's commit-msg hook does. */
function check(message) {
  const root = temporaryDirectory("devkit-commit-msg-test-");
  const env = isolatedEnv();
  gitIn(root, env)("init", "-q");
  const file = join(root, ".git", "COMMIT_EDITMSG");
  writeFileSync(file, message);
  return devkit(root, env, "commit-msg", file);
}

const accepts = (message) => {
  const result = check(message);
  assert.equal(result.status, 0, `${JSON.stringify(message)}: ${result.stdout}${result.stderr}`);
};

const rejects = (message, rule) => {
  const result = check(message);
  assert.equal(result.status, 1, JSON.stringify(message));
  assert.match(result.stdout, new RegExp(`\\[${rule}\\]`));
  assert.match(result.stderr, /commitlint rejects the commit message in .*COMMIT_EDITMSG/);
};

const BREAKING = "breaking-type-enum";

describe("devkit commit-msg", () => {
  it("accepts a Conventional Commit", () => {
    accepts("feat: x\n");
    accepts("fix(api): handle `Owner` names\n\nA body.\n");
  });

  it("rejects what config-conventional rejects", () => {
    rejects("wip\n", "type-empty");
    rejects("feat: Add x\n", "subject-case");
    rejects("feat: x.\n", "subject-full-stop");
    rejects(`feat: ${"x".repeat(100)}\n`, "header-max-length");
    rejects(`feat: x\n\n${"x".repeat(101)}\n`, "body-max-line-length");
  });

  it("rejects a body without a blank line after the title", () => {
    rejects("feat: x\nbody\n", "body-leading-blank");
  });

  it("allows a breaking marker only on a type that changes installed behavior", () => {
    accepts("feat(api)!: x\n");
    accepts("fix: x\n\nBREAKING CHANGE: y\n");
    rejects("ci!: x\n", BREAKING);
    rejects("docs: x\n\nBREAKING CHANGE: y\n", BREAKING);
    rejects("docs: x\n\nBREAKING-CHANGE: y\n", BREAKING);
  });

  it("counts only a footer line, not a bullet or a mention, as a BREAKING CHANGE footer", () => {
    accepts("docs: x\n\n* BREAKING CHANGE: y\n");
    accepts("docs: x\n\nThis mentions BREAKING CHANGE: y in the middle of a line.\n");
  });

  it("skips the titles Git writes", () => {
    accepts("fixup! ci!: X\n");
    accepts('Revert "ci!: x"\n\nThis reverts commit 0123456.\n');
    accepts("Merge branch 'topic'\n");
  });

  it("ignores comment lines and everything below the scissors line", () => {
    accepts("# Ci!: X\nfeat: x\n\n# Please enter the commit message.\n");
    accepts(
      "docs: x\n\n# ------------------------ >8 ------------------------\nBREAKING CHANGE: y\n",
    );
  });

  it("reads a message with CRLF line endings", () => {
    accepts("\r\nfix: x\r\n\r\nBREAKING CHANGE: y\r\n");
    rejects("docs: x\r\n\r\nBREAKING CHANGE: y\r\n", BREAKING);
  });

  it("needs exactly one message file", () => {
    const root = temporaryDirectory("devkit-commit-msg-test-");
    const result = devkit(root, isolatedEnv(), "commit-msg");
    assertStatus(result, 1);
    assert.match(result.stderr, /Usage: devkit commit-msg <file>/);
  });
});
