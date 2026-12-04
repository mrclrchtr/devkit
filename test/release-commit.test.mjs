import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { packageChangelogProblems } from "../src/release/package-changelog.mjs";
import {
  compareVersions,
  firstSection,
  hasNotes,
  insertSection,
  releaseSubjectVersion,
} from "../src/release/release-commit.mjs";

describe("release commit rules", () => {
  it("orders versions numerically", () => {
    assert.ok(compareVersions("1.10.0", "1.9.0") > 0);
    assert.ok(compareVersions("0.9.9", "1.0.0") < 0);
    assert.equal(compareVersions("2.0.0", "2.0.0"), 0);
  });

  it("reads the version only from an exact release subject", () => {
    assert.equal(releaseSubjectVersion("chore: release 1.2.3"), "1.2.3");
    assert.equal(releaseSubjectVersion("chore: release 1.2.3 (#4)"), "");
    assert.equal(releaseSubjectVersion("feat: release notes"), "");
  });

  it("reads the version and notes of the first section in both heading forms", () => {
    assert.deepEqual(firstSection("# Changelog\n\n## [1.2.0](link) (date)\n\n* a\n"), {
      version: "1.2.0",
      notes: "* a",
    });
    assert.deepEqual(firstSection("## 1.1.0\n\n* b\n## 1.0.0\n\n* a\n"), {
      version: "1.1.0",
      notes: "* b",
    });
    assert.deepEqual(firstSection("# Changelog\n"), { version: "", notes: "" });
  });

  it("inserts a section below the title and above older sections", () => {
    assert.equal(
      insertSection("# Changelog\n\nIntro.\n\n## 1.0.0\n\n* a\n", "## 1.1.0\n\n* b\n"),
      "# Changelog\n\nIntro.\n\n## 1.1.0\n\n* b\n\n## 1.0.0\n\n* a\n",
    );
    assert.equal(insertSection("", "## 1.0.0\n\n* a"), "## 1.0.0\n\n* a\n");
  });

  it("checks the structure of a package changelog", () => {
    assert.deepEqual(
      packageChangelogProblems("## 1.1.0\n\n* b\n\n## [1.0.0](x)\n\n* a\n", "1.1.0"),
      [],
    );
    assert.deepEqual(packageChangelogProblems("# Changelog\n", "1.0.0"), [
      "it has no `## X.Y.Z` section",
    ]);
    assert.deepEqual(
      packageChangelogProblems(
        "## 1.2.0\n\n* c\n\n## 1.0.0\n\n## 1.1.0\n\n* b\n\n## 1.1.0\n\n* b\n\n## Next\n\n* d\n",
        "1.1.0",
      ),
      [
        "1.2.0 is newer than the release 1.1.0",
        "1.0.0 has no notes",
        "1.1.0 follows 1.0.0; newest comes first",
        "1.1.0 appears twice",
        '"## Next" is not a version heading',
      ],
    );
  });

  it("finds notes in either bullet style", () => {
    assert.ok(hasNotes("### Features\n\n* a"));
    assert.ok(hasNotes("### Features\n\n- a"));
    assert.ok(!hasNotes("## [1.0.0]\n\n### Features\n"));
  });
});
