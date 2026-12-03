import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A repository with the given files; all but `untracked` are added to the index. */
function fixture(files, untracked = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devkit-docs-test-")));
  directories.push(root);
  const write = (entries) => {
    for (const [file, content] of Object.entries(entries)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
  };
  const run = (program, ...args) => spawnSync(program, args, { cwd: root, encoding: "utf8" });
  run("git", "init", "-q");
  write(files);
  run("git", "add", "-A");
  write(untracked);
  return (...args) => run(process.execPath, bin, "docs", "links", ...args);
}

describe("devkit docs links", () => {
  it("accepts existing links, headings, and tracked paths", () => {
    const links = fixture({
      "README.md": [
        "# Title",
        "## Set up & run",
        "[guide](docs/guide.md#first-step) [self](#set-up--run) [site](https://example.invalid)",
        "See `src/app.mjs:12`, `docs/`, and the pattern `src/*.mjs`.",
        "```sh",
        "cat `src/missing.mjs` [x](missing.md)",
        "```",
      ].join("\n"),
      "docs/guide.md": "## First step\n[up](../README.md)\n",
      "src/app.mjs": "",
    });

    const result = links();

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 Markdown file\(s\)/);
  });

  it("reports missing files, headings, and paths with their lines", () => {
    const links = fixture(
      {
        "README.md": [
          "[gone](docs/gone.md)",
          "[heading](docs/guide.md#nowhere)",
          "`src/gone.mjs` and `src/local.mjs`",
        ].join("\n"),
        "docs/guide.md": "# Guide\n",
        "src/app.mjs": "",
      },
      { "src/local.mjs": "" },
    );

    const result = links();

    assert.equal(result.status, 1);
    assert.match(result.stderr, /README\.md:1: missing file: docs\/gone\.md/);
    assert.match(result.stderr, /README\.md:2: missing heading: docs\/guide\.md#nowhere/);
    assert.match(result.stderr, /README\.md:3: missing path: src\/gone\.mjs/);
    assert.match(result.stderr, /README\.md:3: untracked path .*: src\/local\.mjs/);
  });

  it("skips ignored prefixes and absent paths from devkit.toml, and checks only named files", () => {
    const links = fixture({
      "devkit.toml": "[docs]\nignore = ['vendor/']\nabsent-paths = ['src/removed.mjs']\n",
      "README.md": "`src/removed.mjs`\n",
      "vendor/notes.md": "[gone](gone.md)\n",
      ".agents/skills/a/SKILL.md": "[gone](gone.md)\n",
      "docs/broken.md": "[gone](gone.md)\n",
      "src/app.mjs": "",
    });

    assert.equal(links("README.md", "vendor/notes.md").status, 0);
    const all = links();
    assert.equal(all.status, 1);
    assert.match(all.stderr, /^✗ 1 broken[^\n]*\ndocs\/broken\.md:1: missing file: gone\.md\n$/);
  });
});
