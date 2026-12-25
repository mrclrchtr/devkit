import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

it("explains invalid windows and unreadable history without touching local state", () => {
  const root = temporaryDirectory("devkit-history-");
  const env = { ...isolatedEnv(root), XDG_STATE_HOME: root };
  gitIn(root, env)("init", "-q");
  const path = join(root, "devkit");
  writeFileSync(path, "unchanged");
  for (const days of ["0", "14"]) {
    const result = devkit(root, env, "capacity", "stats", "--days", days);
    assertStatus(result, 1);
    assert.match(result.stderr, /history unchanged/);
    assert.equal(readFileSync(path, "utf8"), "unchanged");
  }
});

it("keeps probes out of verification outcomes, timings and CPU thresholds", () => {
  const root = temporaryDirectory("devkit-purpose-");
  const env = { ...isolatedEnv(root), XDG_STATE_HOME: root, DEVKIT_CAPACITY_PURPOSE: "benchmark" };
  gitIn(root, env)("init", "-q");
  const dir = join(root, "devkit", "capacity");
  mkdirSync(dir, { recursive: true });
  const finished = Date.now();
  const file = join(dir, new Date(finished).toISOString().slice(0, 10) + ".jsonl");
  const row = {
    project: "demo",
    phase: "app",
    origin: "standalone",
    cpu: 2,
    budget: 10,
    workers: 4,
    contended: false,
    finished,
    outcome: "passed",
    executionMs: 1000,
    measurement: { sampling: true, incomplete: false, workerCpuMs: 2500 },
  };
  const append = (fields) => appendFileSync(file, JSON.stringify({ ...row, ...fields }) + "\n");
  const stats = (...args) => devkit(root, env, "capacity", "stats", ...args);
  const json = (...args) => {
    const result = stats("--json", ...args);
    assertStatus(result, 0);
    return JSON.parse(result.stdout);
  };
  append({ purpose: "diagnostic", outcome: "failed" });
  append({
    purpose: "diagnostic",
    outcome: "cancelled",
    started: null,
    executionMs: null,
    measurement: { sampling: false },
  });
  append({ purpose: "benchmark", executionMs: 90000 });
  append({ purpose: "unknown" });
  const empty = json();
  assert.equal(empty.records, 0);
  assert.deepEqual(empty.excluded, { diagnostic: 2, benchmark: 1 });
  assert.equal(empty.purposeFlag, "--purpose");
  const text = stats();
  assert.match(text.stderr, /Skipped 1 invalid capacity records/);
  assert.match(text.stdout, /Excluded: diagnostic 2, benchmark 1.*--purpose/);
  for (let i = 0; i < 19; i++) append({});
  append({ purpose: "verification", outcome: "failed" });
  const report = json();
  assert.equal(report.purpose, "verification");
  assert.equal(report.records, 20);
  assert.equal(report.profiles.length, 1);
  const [profile] = report.profiles;
  assert.deepEqual(profile.outcomes, { passed: 19, failed: 1, cancelled: 0, timeout: 0 });
  assert.deepEqual(profile.timingMs.execution, { n: 19, median: 1000, p90: 1000 });
  assert.equal(profile.complete, 19);
  assert.equal(profile.suggestedCpu, null);
  assert.match(stats().stdout, /Passed 19, failed 1, cancelled 0/);
  const diagnostic = json("--purpose", "diagnostic");
  assert.deepEqual(diagnostic.profiles[0].outcomes, {
    passed: 0,
    failed: 1,
    cancelled: 1,
    timeout: 0,
  });
  assert.deepEqual(diagnostic.excluded, { verification: 20, benchmark: 1 });
  assert.match(stats("--purpose", "benchmark").stdout, /execution: median 90000/);
  append({ purpose: "verification" });
  assert.equal(json().profiles[0].suggestedCpu, 3);
  const before = readFileSync(file, "utf8");
  assertStatus(stats("--attempts"), 1);
  assertStatus(stats("--purpose", "other"), 1);
  const missing = stats("--purpose");
  assertStatus(missing, 1);
  assert.match(missing.stderr, /history unchanged\.\nUsage: devkit capacity stats/);
  assert.equal(readFileSync(file, "utf8"), before);
});

it("estimates weight from per-run averages without inventing legacy interval data", () => {
  const root = temporaryDirectory("devkit-cores-");
  const env = { ...isolatedEnv(root), XDG_STATE_HOME: root };
  gitIn(root, env)("init", "-q");
  const dir = join(root, "devkit", "capacity");
  mkdirSync(dir, { recursive: true });
  const finished = Date.now();
  const file = join(dir, new Date(finished).toISOString().slice(0, 10) + ".jsonl");
  const row = {
    project: "demo",
    phase: "app",
    origin: "land",
    outcome: "passed",
    finished,
    cpu: 4,
    budget: 10,
    contended: false,
    executionMs: 1000,
    measurement: { sampling: true, incomplete: false, workerCpuMs: 2500 },
  };
  const append = (value) => appendFileSync(file, JSON.stringify(value) + "\n");
  for (let i = 0; i < 17; i++) append(row);
  for (let i = 0; i < 2; i++) append({ ...row, executionMs: 100 });
  append({ ...row, executionMs: 0 });
  append({ ...row, measurement: { ...row.measurement, incomplete: true } });
  const profile = () => {
    const result = devkit(root, env, "capacity", "stats", "--json");
    assertStatus(result, 0);
    return JSON.parse(result.stdout).profiles[0];
  };
  assert.equal(profile().suggestedCpu, null);
  append({
    ...row,
    executionMs: 500,
    measurement: { ...row.measurement, p90Cores: 6, peakCores: 8 },
  });
  const { suggestedCpu, measurements } = profile();
  assert.equal(suggestedCpu, 5);
  assert.deepEqual(measurements.averageCores, { n: 20, median: 2.5, p90: 5 });
  assert.equal(measurements.reservationUsedPercent.median, 62.5);
  assert.deepEqual(measurements.p90Cores, { n: 1, median: 6, p90: 6 });
  assert.equal(measurements.peakCores.median, 8);

  // Twelve cores exceed the budget but would still lower the configured weight.
  writeFileSync(file, "");
  for (let i = 0; i < 20; i++) {
    append({ ...row, cpu: 14, measurement: { ...row.measurement, workerCpuMs: 12000 } });
  }
  const capped = profile();
  assert.equal(capped.measurements.reservationUsedPercent.median, 120);
  assert.equal(capped.suggestedCpu, null);
  const report = devkit(root, env, "capacity", "stats");
  assertStatus(report, 0);
  assert.doesNotMatch(report.stdout, /CPU weight to test/);
  assert.match(report.stdout, /CPU reduction withheld/);

  for (let i = 0; i < 3; i++) {
    append({ ...row, cpu: 14, measurement: { ...row.measurement, workerCpuMs: 13500 } });
  }
  const matched = devkit(root, env, "capacity", "stats");
  assertStatus(matched, 0);
  assert.match(matched.stdout, /matches the configured weight/);
  assert.doesNotMatch(matched.stdout, /CPU weight to test|reduction withheld/);
});

it("compares actual phase profiles without counting fast failures as successes", () => {
  const root = temporaryDirectory("devkit-stats-");
  const env = {
    ...isolatedEnv(root),
    HOME: root,
    XDG_STATE_HOME: root,
    DEVKIT_CAPACITY_SAMPLING: "off",
    DEVKIT_LAND_ACTIVE: "0",
  };
  gitIn(root, env)("init", "-q");
  standIn(root, "pitchfork", [
    'if [ "$1" = resources ]; then',
    `  echo '{"budget":{"cpu":14},"granted":[],"queued":[]}'`,
    'else while [ "$1" != -- ]; do shift; done; shift; exec "$@"; fi',
  ]);
  for (const [cpu, code, workers] of [
    [10, 0, "8"],
    [10, 7, "8"],
    [10, 0, "4"],
    [8, 0, "PRIVATE_VALUE"],
  ]) {
    const runEnv = { ...env, DEVKIT_CAPACITY_WORKERS: workers };
    writeFileSync(
      join(root, "devkit.toml"),
      `[capacity]\nproject="demo"\n[capacity.phases.app]\ncpu=${cpu}`,
    );
    assertStatus(
      devkit(
        root,
        runEnv,
        "capacity",
        "run",
        "app",
        "--",
        "sh",
        "-c",
        `exit ${code}`,
        "PRIVATE_ARG",
      ),
      code,
    );
  }
  // Pre-worker history must join the unknown group, not disappear or split it.
  const finished = Date.now();
  const day = new Date(finished).toISOString().slice(0, 10);
  const legacy = {
    project: "demo",
    phase: "app",
    cpu: 8,
    budget: 14,
    origin: "standalone",
    contended: false,
    outcome: "cancelled",
    measurement: { sampling: false },
    finished,
  };
  appendFileSync(join(root, "devkit", "capacity", `${day}.jsonl`), `${JSON.stringify(legacy)}\n`);
  const result = devkit(root, env, "capacity", "stats", "--json");
  assertStatus(result, 0);
  assert.doesNotMatch(result.stdout, /PRIVATE_ARG/);
  const { profiles, records } = JSON.parse(result.stdout);
  assert.equal(records, 5);
  assert.equal(profiles.length, 3);
  const unknown = profiles.find((profile) => profile.cpu === 8);
  assert.equal(unknown.workers, null);
  assert.equal(unknown.outcomes.cancelled, 1);
  assert.equal(unknown.outcomes.passed, 1);
  assert.equal(profiles.find((profile) => profile.workers === 4).outcomes.passed, 1);
  const ten = profiles.find((profile) => profile.workers === 8);
  assert.equal(ten.budget, 14);
  assert.equal(ten.outcomes.failed, 1);
  assert.equal(ten.timingMs.total.n, 1);
  assert.equal(ten.measurements.peakRssBytes.median, null);
  const report = devkit(root, env, "capacity", "stats");
  assertStatus(report, 0);
  assert.match(report.stdout, /demo\/app.*10\/14 workers=8.*small sample/);
  assert.match(report.stdout, /sampling can miss short-lived children/i);
});
