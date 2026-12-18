import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  devkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

it("never runs a program against an unlimited supervisor", () => {
  const root = temporaryDirectory("devkit-budget-");
  const env = { ...isolatedEnv(root), HOME: root, XDG_STATE_HOME: root };
  gitIn(root, env)("init", "-q");
  writeFileSync(
    join(root, "devkit.toml"),
    '[capacity]\nproject="demo"\n[capacity.phases.app]\ncpu=10',
  );
  standIn(root, "pitchfork", [
    'if [ "$1" = resources ]; then',
    `  echo '{"budget":{"cpu":null,"memory":null},"used":{"cpu":0,"memory":0},"granted":[],"queued":[]}'`,
    "else touch attempted; fi",
  ]);
  const result = devkit(root, env, "capacity", "run", "app", "--", "touch", "ran");
  assertStatus(result, 1);
  assert.match(result.stderr, /devkit capacity status.*same environment.*normal shell/);
  assert.match(result.stderr, /HOME.*Pitchfork state directory/);
  assert.equal(existsSync(join(root, "attempted")), false);
  assert.equal(existsSync(join(root, "ran")), false);
});

it("rejects malformed or unknown capacity phases before touching Pitchfork", () => {
  const root = temporaryDirectory("devkit-capacity-");
  const env = { ...isolatedEnv(root), HOME: root, XDG_STATE_HOME: root };
  gitIn(root, env)("init", "-q");
  standIn(root, "pitchfork", ["touch contacted"]);
  for (const [fields, reason] of [
    ["cpu = 0", /cpu/],
    ["cpu = 10\ncup = 4", /cup/],
    ["", /cpu/],
    ["cpu = 10", /unknown.*phase/i],
  ]) {
    writeFileSync(
      join(root, "devkit.toml"),
      `[capacity]\nproject = "demo"\n[capacity.phases.app]\n${fields}`,
    );
    const result = devkit(root, env, "capacity", "run", "other", "--", "touch", "ran");
    assertStatus(result, 1);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(join(root, "contacted")), false);
    assert.equal(existsSync(join(root, "ran")), false);
  }
});
