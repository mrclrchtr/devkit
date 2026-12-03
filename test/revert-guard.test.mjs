import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { undoesCommit, undoneLines } from "../src/land/revert-guard.mjs";

describe("revert guard", () => {
  const commit = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,0 +1,12 @@",
    ...Array.from({ length: 10 }, (_, index) => `+export const a${index} = ${index};`),
    "+",
    "+export const kept = true;",
  ].join("\n");

  it("flags a branch that deletes most lines a commit added", () => {
    const branch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,12 +1,1 @@",
      ...Array.from({ length: 10 }, (_, index) => `-export const a${index} = ${index};`),
      "-",
    ].join("\n");
    const result = undoneLines(commit, branch);
    assert.deepEqual(result, { added: 11, undone: 10 });
    assert.equal(undoesCommit(result), true);
  });

  it("ignores deletions of the same lines in another file and small edits", () => {
    const otherFile = [
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "-export const a0 = 0;",
    ].join("\n");
    assert.equal(undoesCommit(undoneLines(commit, otherFile)), false);
    const edit = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "-export const a0 = 0;",
      "+export const a0 = 1;",
    ].join("\n");
    assert.equal(undoesCommit(undoneLines(commit, edit)), false);
  });
});
