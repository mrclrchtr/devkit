import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  devkit,
  isolatedEnv,
  pushedRepository,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const at = (seconds) => new Date(seconds * 1000).toISOString();
const target = {
  id: 10,
  workflow_id: 42,
  path: ".github/workflows/checks.yml",
  status: "completed",
  conclusion: "timed_out",
  run_attempt: 2,
  created_at: at(1200),
  run_started_at: at(1200),
  updated_at: at(2100),
};

function job(seconds, conclusion = "success", labels = ["linux"]) {
  const timing = {
    started_at: at(0),
    completed_at: seconds === null ? null : at(seconds),
    conclusion,
  };
  return { ...timing, name: "verify", labels, steps: [{ ...timing, name: "Static checks" }] };
}

function fixture(history = [], selected = [], run = target) {
  const root = temporaryDirectory("ci-stats-");
  const tools = join(root, "bin");
  const calls = join(root, "calls");
  const workflow_runs = history.map((_, i) => ({
    id: i + 1,
    run_attempt: 1,
    // The newest first attempt overlaps the target; it still belongs to the sample.
    updated_at: i === 0 ? at(1250) : at(60),
    run_started_at: at(0),
    conclusion: "success",
  }));
  standIn(tools, "gh", [
    `echo "$*" >> "${calls}"`,
    '[ "$1" = api ] || exit 1',
    'case "$2" in',
    `  */runs/10) echo '${JSON.stringify(run)}' ;;`,
    `  */workflows/42/runs\\?*|*/workflows/checks.yml/runs\\?*) echo '${JSON.stringify({ workflow_runs })}' ;;`,
    `  */runs/10/attempts/2/jobs*) echo '${JSON.stringify(selected.map((item) => ({ jobs: [item] })))}' ;;`,
    ...history.map(
      (jobs, i) => `  */runs/${i + 1}/attempts/1/jobs*) echo '${JSON.stringify([{ jobs }])}' ;;`,
    ),
    "  *) exit 1 ;;",
    "esac",
  ]);
  const env = { ...isolatedEnv(tools), GITHUB_REPOSITORY: "owner/repo" };
  const { repo } = pushedRepository(root, env);
  return { calls, stats: (...args) => devkit(repo, env, "ci", "stats", ...args) };
}

it("compares a stalled step with earlier successful observations on matching runners", () => {
  const history = [30, 45, 37, 38, 40, 35, 40, 33, 39].map((time) => [
    job(time),
    job(90, "success", ["macos"]),
  ]);
  const stalled = job(895, "timed_out");
  stalled.steps[0].conclusion = "cancelled";
  const { stats, calls } = fixture(history, [stalled, job(60, "success", ["macos"])]);
  const result = stats("--workflow", "checks.yml", "--run", "10", "--limit", "9", "--json");
  assertStatus(result, 0);
  const { target, baseline } = JSON.parse(result.stdout);
  assert.equal(target.elapsedSeconds, 900);
  assert.equal(target.runnerMinutes, 955 / 60);
  assert.equal(target.comparison[0].outcome, "timed_out");
  const step = target.comparison[1];
  assert.equal(step.outcome, "cancelled");
  assert.equal(step.step, "Static checks");
  assert.deepEqual([step.n, step.median, step.delta], [9, 38, 857]);
  assert.equal(baseline[1].p95, 45);
  assert.match(
    readFileSync(calls, "utf8"),
    /workflows\/42\/runs\?.*status=completed.*per_page=9.*created=%3C1970/,
  );
});

it("separates missing times and non-successes without turning skipped jobs into samples", () => {
  const jobs = ["skipped", "failure", "cancelled", "timed_out"].map((outcome) => job(90, outcome));
  const { stats } = fixture([[...jobs, job(null), job(0), job(10)]]);
  const result = stats("--workflow", "checks.yml");
  assertStatus(result, 0);
  assert.match(result.stdout, /runner-minutes unknown/);
  assert.match(
    result.stdout,
    /verify: n=2, median 5s, p95 10s, max 10s skipped=1 failure=1 cancelled=1 timed_out=1 missing times=1/,
  );
});

it("shows absent history without inventing a comparison", () => {
  const { stats } = fixture([], [job(10)]);
  const result = stats("--workflow", "42", "--run", "10");
  assertStatus(result, 0);
  assert.match(result.stdout, /median unknown \(n=0\), delta unknown/);
});

it("requires a workflow even with --run and validates options before contacting GitHub", () => {
  const { stats, calls } = fixture();
  for (const args of [
    [],
    ["--run", "10"],
    ["--workflow", "42", "--limit", "0"],
    ["--workflow", "42", "--run", "abc"],
  ]) {
    assertStatus(stats(...args), 1);
  }
  assert.ok(!existsSync(calls));
});

it("rejects unrelated and unfinished runs before reading history", () => {
  for (const run of [target, { ...target, status: "in_progress" }]) {
    const { stats, calls } = fixture([], [], run);
    const result = stats("--workflow", run === target ? "other.yml" : "42", "--run", "10");
    assertStatus(result, 1);
    assert.match(result.stderr, /belongs to|Wait for/);
    assert.equal(readFileSync(calls, "utf8"), "api repos/owner/repo/actions/runs/10\n");
  }
});
