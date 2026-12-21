import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { clean, excerpt, newestFailedRun } from "../src/github/run-failures.mjs";

describe("run failures", () => {
  it("strips timestamps and ANSI codes from a job log", () => {
    const log =
      "2026-12-03T10:00:00.1234567Z \u001b[31mError: boom\u001b[0m  \n\u001b]0;title\u0007plain";

    assert.deepEqual(clean(log), ["Error: boom", "plain"]);
  });

  it("keeps the Vitest failure section up to its summary", () => {
    const lines = [
      "setup",
      "⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯",
      " FAIL  a.test.ts > works",
      "AssertionError: expected 1 to be 2",
      " Test Files  1 failed (1)",
      "      Tests  1 failed (1)",
      "teardown",
    ];

    assert.deepEqual(excerpt(lines), lines.slice(1, 6));
  });

  it("keeps the lines around each error marker and marks the gaps", () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    lines[10] = "##[error]Process completed with exit code 1.";
    lines[50] = "Error: second";

    const result = excerpt(lines);

    assert.deepEqual(result.slice(0, 2), ["line 5", "line 6"]);
    assert.equal(result[16], "…");
    assert.equal(result[17], "line 45");
    assert.equal(result.at(-1), "line 59");
    assert.deepEqual(excerpt(["all good"]), []);
  });

  it("selects the newest failed run", () => {
    const runs = [
      { databaseId: 1, conclusion: "failure", createdAt: "2026-12-01T10:00:00Z" },
      { databaseId: 2, conclusion: "failure", createdAt: "2026-12-02T10:00:00Z" },
      { databaseId: 3, conclusion: "success", createdAt: "2026-12-03T10:00:00Z" },
    ];

    assert.equal(newestFailedRun(runs).databaseId, 2);
    assert.equal(newestFailedRun(runs.slice(2)), null);
  });
});
