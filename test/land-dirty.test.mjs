import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { age, dirtyLines, statusEntries } from "../src/land/dirty.mjs";

describe("dirty worktree listing", () => {
  it("keeps the leading space of a status code and paths with special characters", () => {
    assert.deepEqual(statusEntries(' M a b.txt\0?? "q".pdf\0D  gone\0'), [
      { code: " M", path: "a b.txt" },
      { code: "??", path: '"q".pdf' },
      { code: "D ", path: "gone" },
    ]);
  });

  it("states the age in the largest whole unit", () => {
    const now = Date.UTC(2026, 11, 4, 12);
    assert.equal(age(now - 59_000, now), "less than 1 min ago");
    assert.equal(age(now - 59 * 60_000, now), "59 min ago");
    assert.equal(age(now - 2 * 3_600_000, now), "2 h ago");
    assert.equal(age(now - 25 * 3_600_000, now), "1 d ago");
  });

  it("dates only untracked files that still exist and caps the list", () => {
    const now = 10 * 60_000;
    const entries = [
      { code: "??", path: "scan.pdf" },
      { code: "??", path: "gone.pdf" },
      { code: " M", path: "a.txt" },
      ...Array.from({ length: 19 }, (_, i) => ({ code: "??", path: `f${i}` })),
    ];
    const mtimeOf = (path) => (path === "gone.pdf" ? undefined : 0);

    const lines = dirtyLines(entries, mtimeOf, now);

    assert.deepEqual(lines.slice(0, 3), [
      "?? scan.pdf  (modified 10 min ago)",
      "?? gone.pdf",
      " M a.txt",
    ]);
    assert.equal(lines.length, 21);
    assert.equal(lines.at(-1), "… and 2 more");
  });
});
