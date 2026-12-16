import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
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

it("compares actual phase profiles without counting fast failures as successes", () => {
  const root = temporaryDirectory("devkit-stats-");
  const env = {
    ...isolatedEnv(root),
    HOME: root,
    XDG_STATE_HOME: root,
    DEVKIT_CAPACITY_SAMPLING: "off",
  };
  gitIn(root, env)("init", "-q");
  standIn(root, "pitchfork", [
    'if [ "$1" = resources ]; then',
    `  echo '{"budget":{"cpu":14},"granted":[],"queued":[]}'`,
    'else while [ "$1" != -- ]; do shift; done; shift; exec "$@"; fi',
  ]);
  for (const [cpu, code] of [
    [10, 0],
    [10, 7],
    [8, 0],
  ]) {
    writeFileSync(
      join(root, "devkit.toml"),
      `[capacity]\nproject="demo"\n[capacity.phases.app]\ncpu=${cpu}`,
    );
    assertStatus(
      devkit(root, env, "capacity", "run", "app", "--", "sh", "-c", `exit ${code}`, "PRIVATE_ARG"),
      code,
    );
  }
  const result = devkit(root, env, "capacity", "stats", "--json");
  assertStatus(result, 0);
  assert.doesNotMatch(result.stdout, /PRIVATE_ARG/);
  const { profiles, records } = JSON.parse(result.stdout);
  assert.equal(records, 3);
  assert.equal(profiles.length, 2);
  const ten = profiles.find((profile) => profile.cpu === 10);
  assert.equal(ten.budget, 14);
  assert.equal(ten.outcomes.failed, 1);
  assert.equal(ten.timingMs.total.n, 1);
  assert.equal(ten.measurements.peakRssBytes.median, null);
  const report = devkit(root, env, "capacity", "stats");
  assertStatus(report, 0);
  assert.match(report.stdout, /demo\/app.*10\/14.*small sample/);
});
