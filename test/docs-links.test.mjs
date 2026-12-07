import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { temporaryDirectory } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/devkit.mjs", import.meta.url));

/**
 * A repository with the given files; all but `untracked` are added to the
 * index. `origin` is the URL of the remote origin, if any.
 */
function fixture(files, untracked = {}, origin = null) {
  const root = temporaryDirectory("devkit-docs-test-");
  const write = (entries) => {
    for (const [file, content] of Object.entries(entries)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
  };
  const run = (program, ...args) => spawnSync(program, args, { cwd: root, encoding: "utf8" });
  run("git", "init", "-q");
  if (origin) run("git", "remote", "add", "origin", origin);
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

  it("checks GitHub links to the repository's own main branch like links from its root", () => {
    const own = "https://github.com/owner/repo";
    const links = fixture(
      {
        "docs/a.md": [
          `[ok](${own}/blob/main/docs/b.md#first) [dir](${own}/tree/main/docs)`,
          `[gone](${own}/blob/main/docs/gone.md) [heading](${own}/blob/main/docs/b.md#nowhere)`,
          `[other](https://github.com/other/repo/blob/main/gone.md) [tag](${own}/blob/v1/gone.md)`,
          `[branch](${own}/blob/main-v2/gone.md)`,
          "[bad](100%.md)",
        ].join("\n"),
        "docs/b.md": "# First\n",
      },
      {},
      "git@github.com:Owner/Repo.git",
    );

    const result = links();

    assert.equal(result.status, 1);
    assert.equal(
      result.stderr.trim(),
      [
        "✗ 3 broken link(s) or path(s) in Markdown files:",
        `docs/a.md:2: missing file: ${own}/blob/main/docs/gone.md`,
        `docs/a.md:2: missing heading: ${own}/blob/main/docs/b.md#nowhere`,
        "docs/a.md:5: malformed % escape (write % as %25): 100%.md",
      ].join("\n"),
    );
  });

  it("reads an https origin, and skips GitHub links without a GitHub origin", () => {
    const files = { "README.md": "[gone](https://github.com/owner/repo/tree/main/gone)\n" };

    const https = fixture(files, {}, "https://github.com/owner/repo.git")();
    const none = fixture(files)();
    const other = fixture(files, {}, "https://mygithub.com/owner/repo.git")();

    assert.equal(https.status, 1);
    assert.match(
      https.stderr,
      /README\.md:1: missing file: https:\/\/github\.com\/owner\/repo\/tree\/main\/gone/,
    );
    assert.equal(none.status, 0, none.stderr);
    assert.equal(other.status, 0, other.stderr);
  });

  it("checks code-span paths under installed roots against the file system", () => {
    const links = fixture(
      {
        "devkit.toml": "[docs]\ninstalled-roots = ['node_modules/@scope/pkg/']\n",
        "README.md": [
          "Read `node_modules/@scope/pkg/docs/a.md:3` in `node_modules/@scope/pkg/docs/`.",
          "`node_modules/@scope/pkg/docs/gone.md`, `node_modules/@scope/pkg2/a.md`, `node_modules/.bin/tool`",
        ].join("\n"),
      },
      { "node_modules/@scope/pkg/docs/a.md": "# A\n" },
    );

    const result = links();

    assert.equal(result.status, 1);
    assert.equal(
      result.stderr.trim(),
      [
        "✗ 1 broken link(s) or path(s) in Markdown files:",
        "README.md:2: missing installed path: node_modules/@scope/pkg/docs/gone.md",
      ].join("\n"),
    );
  });

  it("reports a missing installed root once instead of each path under it", () => {
    const links = fixture({
      "devkit.toml": "[docs]\ninstalled-roots = ['node_modules/pkg']\n",
      "README.md": "`node_modules/pkg/a.md`\n`node_modules/pkg/b.md`\n",
      "docs/guide.md": "`node_modules/pkg/c.md`\n",
    });

    const result = links();

    assert.equal(result.status, 1);
    assert.equal(
      result.stderr.trim(),
      [
        "✗ 1 broken link(s) or path(s) in Markdown files:",
        "README.md:1: missing installed root (install the dependencies first): node_modules/pkg",
      ].join("\n"),
    );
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
