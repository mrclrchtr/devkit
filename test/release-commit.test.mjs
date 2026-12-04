import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  compareVersions,
  firstSectionVersion,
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

  it("reads the version of the first section in both heading forms", () => {
    assert.equal(firstSectionVersion("# Changelog\n\n## [1.2.0](link) (date)\n\n* a\n"), "1.2.0");
    assert.equal(firstSectionVersion("## 1.1.0\n\n* a\n## 1.0.0\n"), "1.1.0");
    assert.equal(firstSectionVersion("# Changelog\n"), "");
  });

  it("inserts a section below the title and above older sections", () => {
    assert.equal(
      insertSection("# Changelog\n\nIntro.\n\n## 1.0.0\n\n* a\n", "## 1.1.0\n\n* b\n"),
      "# Changelog\n\nIntro.\n\n## 1.1.0\n\n* b\n\n## 1.0.0\n\n* a\n",
    );
    assert.equal(insertSection("", "## 1.0.0\n\n* a"), "## 1.0.0\n\n* a\n");
  });

  it("finds notes in either bullet style", () => {
    assert.ok(hasNotes("### Features\n\n* a"));
    assert.ok(hasNotes("### Features\n\n- a"));
    assert.ok(!hasNotes("## [1.0.0]\n\n### Features\n"));
  });
});
