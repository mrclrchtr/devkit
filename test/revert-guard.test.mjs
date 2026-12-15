import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fullyUndoesSmallCommit, undoesCommit, undoneLines } from "../src/land/revert-guard.mjs";

/** A unified diff of one file; `lines` are the hunk's "+…"/"-…" lines. */
function patch(file, lines, { from = `a/${file}`, to = `b/${file}` } = {}) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- ${from}`,
    `+++ ${to}`,
    "@@ -1 +1 @@",
    ...lines,
  ].join("\n");
}

const block = Array.from({ length: 10 }, (_, index) => `export const a${index} = ${index};`);
const add = (lines) => lines.map((line) => `+${line}`);
const del = (lines) => lines.map((line) => `-${line}`);

/** The expected result for a commit that only added lines in one file. */
const onlyAdded = (lines, undone, file = "src/a.ts") => ({
  files: [file],
  added: { lines, undone },
  deleted: { lines: 0, undone: 0 },
});

/** Whether the branch undoes each commit. */
function undone(commits, branch) {
  return undoneLines(commits, branch).map(undoesCommit);
}

describe("revert guard", () => {
  const commit = patch("src/a.ts", [...add(block), "+", "+export const kept = true;"]);

  it("flags a branch that deletes most lines a commit added", () => {
    const branch = patch("src/a.ts", [...del(block), "-"]);
    const [result] = undoneLines([commit], branch);
    assert.deepEqual(result, onlyAdded(11, 10));
    assert.equal(undoesCommit(result), true);
  });

  it("ignores deletions of the same lines in another file and small edits", () => {
    const otherFile = patch("src/b.ts", ["-export const a0 = 0;"]);
    assert.deepEqual(undone([commit], otherFile), [false]);
    const edit = patch("src/a.ts", ["-export const a0 = 0;", "+export const a0 = 1;"]);
    assert.deepEqual(undone([commit], edit), [false]);
  });

  it("does not count lines the branch moves to another file or within the file", () => {
    const toOtherFile = [
      patch("src/a.ts", del(block)),
      patch("src/shared.ts", add(block.map((line) => `  ${line}`))),
    ].join("\n");
    assert.deepEqual(undone([commit], toOtherFile), [false]);
    const withinFile = patch("src/a.ts", [...del(block), "+// moved", ...add(block)]);
    assert.deepEqual(undone([commit], withinFile), [false]);
  });

  it("flags a branch that adds back the lines a commit deleted", () => {
    const deletion = patch("src/a.ts", del(block));
    const branch = patch("src/a.ts", add(block));
    assert.deepEqual(undone([deletion], branch), [true]);
  });

  it("flags a branch that moves content back where a commit took it from", () => {
    const move = [patch("src/a.ts", del(block)), patch("src/b.ts", add(block))].join("\n");
    const back = [patch("src/b.ts", del(block)), patch("src/a.ts", add(block))].join("\n");
    assert.deepEqual(undone([move], back), [true]);
  });

  it("flags a move back that main spread over two commits", () => {
    const extract = patch("src/b.ts", add(block));
    const removeOld = patch("src/a.ts", del(block));
    const back = [patch("src/b.ts", del(block)), patch("src/a.ts", add(block))].join("\n");
    assert.deepEqual(undone([removeOld, extract], back), [true, true]);
  });

  it("lets one free line excuse only one reversed line", () => {
    const repeated = patch("src/a.ts", add(Array(12).fill("return value;")));
    const branch = [
      patch("src/a.ts", del(Array(12).fill("return value;"))),
      patch("src/b.ts", ["+return value;"]),
    ].join("\n");
    assert.deepEqual(undoneLines([repeated], branch), [onlyAdded(12, 11)]);
  });

  it("does not let the braces of the branch's own code excuse a revert", () => {
    const fn = ["function f() {", ...block.slice(0, 8), "}", "}", "}"];
    const branch = [
      patch("src/a.ts", del(fn)),
      patch("src/new.ts", add(["function g() {", "}", "}", "}"])),
    ].join("\n");
    const [result] = undoneLines([patch("src/a.ts", add(fn))], branch);
    assert.deepEqual(result, onlyAdded(9, 9));
  });

  it("does not count moving lines again that a commit moved within the file", () => {
    const reorder = patch("src/a.ts", [...del(block), "+// header", ...add(block)]);
    const again = patch("src/a.ts", [...del(block), "+// footer", ...add(block)]);
    assert.deepEqual(undone([reorder], again), [false]);
  });

  it("spreads a partial excuse evenly over commits that share a line", () => {
    const first = patch("src/a.ts", add(block));
    const second = patch("src/b.ts", add(block));
    const branch = [
      patch("src/a.ts", del(block)),
      patch("src/b.ts", del(block)),
      patch("src/c.ts", add(block)),
    ].join("\n");
    assert.deepEqual(undoneLines([first, second], branch), [
      onlyAdded(10, 5),
      onlyAdded(10, 5, "src/b.ts"),
    ]);
  });

  it("flags a stale squash over a commit that rewrote lines an earlier commit added", () => {
    const create = patch("src/a.ts", add(block));
    const rewritten = block.map((line) => line.replace("const", "let"));
    const rewrite = patch("src/a.ts", [...del(block), ...add(rewritten)]);
    const branch = patch("src/a.ts", del(rewritten));
    assert.deepEqual(undone([create, rewrite], branch), [false, true]);
    const move = [patch("src/a.ts", del(block)), patch("src/b.ts", add(block))].join("\n");
    assert.deepEqual(undone([create, move], patch("src/b.ts", del(block))), [false, true]);
  });

  it("reads a deleted line that starts with dashes as content, not as a header", () => {
    const rule = Array.from({ length: 10 }, (_, index) => `-- rule ${index}`);
    const commitRules = patch("notes.md", add(rule));
    const branch = patch("notes.md", del(rule));
    assert.deepEqual(undone([commitRules], branch), [true]);
  });

  describe("notice for a small commit", () => {
    // As in octalog-next bdc57754f: a one-line fix removes a prop.
    const withProp = "<Screenshot screenshot={screenshot} enlarged />";
    const withoutProp = "<Screenshot screenshot={screenshot} />";
    const fix = patch("src/S.tsx", [`-${withProp}`, `+${withoutProp}`]);
    const noticed = (branch) => undoneLines([fix], branch).map(fullyUndoesSmallCommit);

    it("names a commit whose every line the branch reverses", () => {
      const branch = patch("src/S.tsx", [`-${withoutProp}`, `+${withProp}`, "+const more = 1;"]);
      assert.deepEqual(noticed(branch), [true]);
    });

    it("ignores a branch that reverses only part of the commit", () => {
      const reformat = patch("src/S.tsx", [
        `-${withoutProp}`,
        "+<Screenshot",
        "+  screenshot={screenshot}",
        "+  enlarged",
        "+/>",
      ]);
      assert.deepEqual(noticed(reformat), [false]);
    });

    it("ignores a branch that moves the commit's line elsewhere", () => {
      const added = patch("src/a.ts", ["+export const flag = true;"]);
      const move = [
        patch("src/a.ts", ["-export const flag = true;"]),
        patch("src/b.ts", ["+export const flag = true;"]),
      ].join("\n");
      assert.deepEqual(undoneLines([added], move).map(fullyUndoesSmallCommit), [false]);
    });

    it("leaves a commit the guard refuses to the refusal", () => {
      const [result] = undoneLines([patch("src/a.ts", add(block))], patch("src/a.ts", del(block)));
      assert.equal(undoesCommit(result), true);
      assert.equal(fullyUndoesSmallCommit(result), false);
    });
  });

  it("flags a branch that removes a file a commit created", () => {
    const created = patch("src/a.ts", add(block), { from: "/dev/null" });
    const removed = patch("src/a.ts", del(block), { to: "/dev/null" });
    assert.deepEqual(undone([created], removed), [true]);
  });
});
