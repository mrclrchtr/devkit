import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blockedCommand, closeCommand, closedIssues } from "../src/land/closing-refs.mjs";

describe("closing references", () => {
  it("finds the forms GitHub closes, once each, in order", () => {
    const messages = [
      "fix: handle empty input\n\nCloses #8, fixes: #9, RESOLVED:#10",
      "Fixes other/lib#12 and resolves https://github.com/o/r/issues/13.\ncloses #8, Other/Lib#12",
    ];

    assert.deepEqual(closedIssues(messages), [
      { repo: null, number: 8 },
      { repo: null, number: 9 },
      { repo: null, number: 10 },
      { repo: "other/lib", number: 12 },
      { repo: "o/r", number: 13 },
    ]);
  });

  it("ignores mentions and references a keyword does not close, also across messages", () => {
    const message = [
      "Refs #1, see #2, prefix #3, closesx #4",
      "Closes #5x and fixes https://github.com/o/r/issues/6/comments",
      "Resolves #7, #8",
    ].join("\n");

    assert.deepEqual(closedIssues([message, "the socket closes", "#9 follows"]), [
      { repo: null, number: 7 },
    ]);
  });

  it("builds the gh commands with the labels to remove", () => {
    assert.equal(closeCommand({ repo: null, number: 8 }), "gh issue close 8");
    assert.equal(
      closeCommand({ repo: "o/r", number: 8 }, ["claimed", "in progress"]),
      "gh issue close 8 -R o/r && gh issue edit 8 -R o/r --remove-label claimed --remove-label 'in progress'",
    );
  });

  it("builds the gh command that lists the open issues an issue blocks", () => {
    assert.equal(
      blockedCommand({ repo: "o/r", number: 8 }),
      `gh issue view 8 -R o/r --json blocking --jq '.blocking.nodes[] | select(.state == "OPEN") | .url'`,
    );
  });
});
