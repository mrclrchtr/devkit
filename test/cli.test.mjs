import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv } from "./helpers.mjs";

it("prints the version from devkit's package.json and exits 0", () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  const result = devkit(tmpdir(), isolatedEnv(), "--version");

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${version}\n`);
  assert.equal(result.stderr, "");
});

describe("help", () => {
  const prints = (args, usage) => {
    const result = devkit(tmpdir(), isolatedEnv(), ...args);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, usage);
    assert.equal(result.stderr, "");
  };

  it("prints every command on stdout without arguments", () => {
    prints([], /^Usage: devkit <command> \[options\][\s\S]*devkit github run watch/);
  });

  it("prints every command for --help and -h", () => {
    prints(["--help"], /^Usage: devkit <command> \[options\][\s\S]*devkit land/);
    prints(["-h"], /^Usage: devkit <command> \[options\][\s\S]*devkit land/);
  });

  it("prints the usage of one command for <command> --help and -h", () => {
    prints(["github", "run", "watch", "--help"], /^Usage: devkit github run watch /);
    prints(["commit-msg", "-h"], /^Usage: devkit commit-msg <file>\n/);
    prints(["github", "run", "watch", "7", "--help"], /^Usage: devkit github run watch /);
  });

  it("explains every long option in each command's usage before the examples", () => {
    const env = isolatedEnv();
    const overview = devkit(tmpdir(), env, "--help");
    assertStatus(overview, 0);
    const options = (text) => text.match(/--[a-z][a-z0-9-]*/g) ?? [];
    const commands = overview.stdout.match(/^ {2}devkit .+$/gm);
    assert.ok(commands?.length, "No commands found in --help");
    const missing = [];
    for (const usage of commands) {
      if (!options(usage).length) continue;
      const name = usage.trim().split(" ").slice(1);
      const args = name.slice(
        0,
        name.findIndex((word) => !/^[a-z][a-z0-9-]*$/.test(word)),
      );
      const result = devkit(tmpdir(), env, ...args, "--help");
      assertStatus(result, 0);
      const [synopsis, ...body] = result.stdout.split("\n");
      assert.equal(synopsis, `Usage: ${usage.trim()}`);
      const description = body.join("\n").split(/^Examples?:/m)[0];
      // In an option list, a cross-reference is not an entry for that option.
      const entries = description.match(/^ {2}--[a-z][a-z0-9-]*/gm);
      const documented = new Set(entries?.map((entry) => entry.trim()) ?? options(description));
      for (const flag of options(synopsis)) {
        if (!documented.has(flag)) missing.push(`${args.join(" ")}: ${flag}`);
      }
    }
    assert.deepEqual(missing, [], "Missing option descriptions in --help");
  });

  it("narrows group help and distinguishes previews from real rebases", () => {
    prints(["worktree", "--help"], /devkit worktree add[\s\S]*devkit worktree remove/);
    prints(["github", "run", "-h"], /devkit github run watch/);
    prints(["land", "--help"], /--plan +Really rebase/);
  });

  it("refuses an unknown command with every command on stderr", () => {
    const result = devkit(tmpdir(), isolatedEnv(), "nonsense", "--help");

    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^✗ Usage: devkit <command> \[options\]/);
  });

  it("leaves --help after -- to the command", () => {
    // Outside a Git repository, land fails instead of printing its usage.
    const result = devkit(tmpdir(), isolatedEnv(), "land", "--", "true", "--help");

    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^✗ /);
    assert.doesNotMatch(result.stderr, /Usage:/);
  });
});
