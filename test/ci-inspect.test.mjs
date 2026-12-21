import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { analyzeHk } from "../src/github/hk-log.mjs";
import {
  assertStatus,
  devkit,
  isolatedEnv,
  pushedRepository,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const url = "https://github.com/acme/checks/actions/runs/10/job/103";
const start = "2026-01-02T00:00:00Z";
const end = "2026-01-02T00:00:35Z";
const target = {
  id: 103,
  run_id: 10,
  run_attempt: 3,
  name: "checks (linux)",
  head_branch: "feature/a",
  head_sha: "abc",
  labels: ["linux"],
  started_at: start,
  completed_at: end,
  status: "completed",
  conclusion: "failure",
  steps: [
    { name: "Run hk", number: 8, started_at: start, completed_at: end, conclusion: "failure" },
  ],
};

function pass(attempt) {
  return {
    ...target,
    id: 100 + attempt,
    run_attempt: attempt,
    conclusion: "success",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:00:10Z",
    steps: [
      {
        ...target.steps[0],
        number: 5,
        conclusion: "success",
        completed_at: "2026-01-02T00:00:10Z",
      },
    ],
  };
}

function fixture({ job = target, first = [pass(1)], second = [pass(2)], log = "exit 1" } = {}) {
  const root = temporaryDirectory("ci-inspect-");
  const tools = join(root, "bin");
  const calls = join(root, "calls");
  const older = { ...pass(1), run_id: 9, id: 91, head_sha: "def", labels: ["self-hosted"] };
  standIn(tools, "gh", [
    `echo "$*" >> "${calls}"`,
    '[ "$1" = api ] || exit 1',
    'case "$2" in',
    `  repos/acme/checks/actions/jobs/103) echo '${JSON.stringify(job)}' ;;`,
    `  */runs/10) echo '{"run_attempt":4,"workflow_id":44,"created_at":"${start}"}' ;;`,
    `  */runs/10/attempts/1/jobs*) echo '${JSON.stringify([{ jobs: first }])}' ;;`,
    `  */runs/10/attempts/2/jobs*) echo '${JSON.stringify([{ jobs: [] }, { jobs: second }])}' ;;`,
    `  */runs/10/attempts/3/jobs*) echo '${JSON.stringify([{ jobs: [job] }])}' ;;`,
    `  */runs/10/attempts/4/jobs*) echo '[{"jobs":[]}]' ;;`,
    `  */workflows/44/runs*) echo '{"workflow_runs":[{"id":9,"run_attempt":1}]}' ;;`,
    `  */runs/9/attempts/1/jobs*) echo '${JSON.stringify([{ jobs: [older] }])}' ;;`,
    `  */jobs/103/steps/8/logs) ${log} ;;`,
    "  */attempts/99/jobs*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;",
    "  *) exit 1 ;;",
    "esac",
  ]);
  const env = isolatedEnv(tools);
  const { repo } = pushedRepository(root, env);
  const inspect = (...args) => devkit(repo, env, "ci", "inspect", ...args);
  return {
    inspect,
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8") : ""),
    json: (...args) => {
      const result = inspect(url, "--json", ...args);
      assertStatus(result, 0);
      return JSON.parse(result.stdout);
    },
  };
}

it("compares a failed third attempt to the second pass without reading logs or latest run", () => {
  const { json, calls } = fixture();
  const report = json("--compare", "previous-success");
  assert.equal(report.target.attempt, 3);
  assert.equal(report.baseline.attempt, 2);
  assert.equal(report.diff.shaChanged, false);
  assert.deepEqual(report.diff.steps, [{ number: 8, baselineNumber: 5, deltaSeconds: 25 }]);
  assert.equal(calls().trim().split("\n").length, 2);
  assert.match(calls(), /attempts\/2\/jobs.*--paginate/);
});

it("rejects malformed inputs before contacting GitHub and mismatched IDs before reading logs", () => {
  const { inspect, calls } = fixture({ job: { ...target, run_id: 11 } });
  for (const args of [["not-a-url"], [url, "--compare", "latest"], [url, "--step", "0"]]) {
    assertStatus(inspect(...args), 1);
    assert.equal(calls(), "");
  }
  const result = inspect(url, "--step", "8");
  assertStatus(result, 1);
  assert.match(result.stderr, /run 11/);
  assert.equal(calls().trim().split("\n").length, 1);
});

it("explains why a later success was excluded and pins all requests to the URL host", () => {
  const { json, calls } = fixture({ second: [{ ...pass(2), completed_at: end }] });
  const result = json("--compare", "previous-success", "--step", "8");
  assert.equal(result.baseline.attempt, 1);
  assert.match(result.notes.join(" "), /after target started/);
  for (const call of calls().trim().split("\n")) assert.match(call, /--hostname github\.com/);
});

it("verifies an older job by ID when the API omits its attempt", () => {
  const { json } = fixture({ job: { ...target, run_attempt: undefined } });
  assert.equal(json().target.attempt, 3);
});

it("rejects a conflicting attempt before requesting a comparison or logs", () => {
  const { inspect, calls } = fixture();
  const result = inspect(url.replace("/job/", "/attempts/2/job/"), "--step", "8");
  assertStatus(result, 1);
  assert.match(result.stderr, /attempt/);
  assert.equal(calls().trim().split("\n").length, 1);
});

it("explains missing attempts without substituting a different job", () => {
  const { inspect, calls, json } = fixture({ job: { ...target, run_attempt: undefined } });
  const result = inspect(url.replace("/job/", "/attempts/99/job/"), "--step", "8");
  assertStatus(result, 1);
  assert.match(result.stderr, /Cannot verify attempt 99.*HTTP 404/);
  assert.doesNotMatch(calls(), /logs|attempts\/3\//);
  const report = json("--compare", "99");
  assert.equal(report.baseline, null);
  assert.match(report.notes.join(" "), /attempt 99.*HTTP 404/);
});

it("reports a selected skipped job but skips it and ambiguous names in automatic history", () => {
  const { json, calls } = fixture({
    first: [pass(1), pass(1)],
    second: [{ ...pass(2), conclusion: "skipped" }],
  });
  assert.equal(json("--compare", "2").baseline.outcome, "skipped");
  const report = json("--compare", "previous-success");
  assert.equal(report.baseline.run, 9);
  assert.equal(report.diff.shaChanged, true);
  assert.equal(report.diff.labelsChanged, true);
  assert.match(report.notes.join(" "), /ambiguous/);
  assert.match(calls(), /branch=feature%2Fa.*per_page=10/);
});

it("keeps repeated nested hk starts separate from a failed check and its summary", () => {
  const result = analyzeHk(
    [
      "✔ files - Fetching all files",
      "❯ test",
      "  cache – ❯ test",
      "  cache – ❯ test",
      "  cache – ✔ test",
      "❯ lint",
      "✗ lint",
      "✗ lint – ERROR",
    ].join("\n"),
  );
  assert.equal(result.unmatchedEnds, 0);
  assert.equal(result.lastCompleted.outcome, "failure");
  assert.deepEqual(
    result.open.map(({ check, count }) => [check, count]),
    [
      ["test", 1],
      ["cache – test", 1],
    ],
  );
});

it("ignores replayed child markers without hiding parallel completions", () => {
  const result = analyzeHk(
    [
      "❯ lint",
      "❯ slow",
      "❯ parallel",
      "lint – ❯ nested",
      "lint – ✗ nested",
      "lint – nested stderr:",
      "lint – ✔ tests passed",
      "lint – ❯ npm test",
      "✗ lint",
      "✗ lint – ERROR",
      "lint stderr:",
      "✔ parallel",
      "✔ tests passed",
      "❯ npm test",
    ].join("\n"),
  );
  assert.equal(result.status, "incomplete");
  assert.equal(result.lastCompleted.check, "parallel");
  assert.equal(result.unmatchedEnds, 0);
  assert.deepEqual(
    result.open.map((item) => item.check),
    ["slow"],
  );
});

it("supports multi-word check names without counting the files header", () => {
  const result = analyzeHk("✔ files - Fetching files\ncache tests – ❯ unit tests");
  assert.equal(result.lastCompleted, null);
  assert.equal(result.open[0].check, "cache tests – unit tests");
});

it("bounds output only after processing all markers", () => {
  const result = analyzeHk(
    Array.from({ length: 23 }, (_, i) => `❯ check-${i}`).join("\n") + "\n✔ check-0",
  );
  assert.equal(result.open.length, 20);
  assert.equal(result.open[0].check, "check-1");
  assert.equal(result.omitted, 2);
});

it("distinguishes an unmatched start from the last finisher without printing raw lines", () => {
  const { inspect, calls } = fixture({
    log: `printf '${start} \\033[31m❯ slow\\033[0m\\n❯ quick\\nprivate output\\n✔ quick\\n'`,
  });
  const result = inspect(`${url}#step:8:1`, "--step", "8");
  assertStatus(result, 0);
  assert.match(result.stdout, /Last observed completion: quick/);
  assert.match(result.stdout, /Start without observed completion: slow x1 at 2026/);
  assert.doesNotMatch(result.stdout, /private output|31m/);
  assert.match(calls(), /steps\/8\/logs .*--allow-escape-sequences/);
});

it("distinguishes missing metadata from a denied log request", () => {
  const queued = fixture({ job: { ...target, status: "queued", started_at: null, steps: [] } });
  assert.equal(queued.json("--step", "8").log.status, "steps-unavailable");
  assert.doesNotMatch(queued.calls(), /logs/);
  const denied = fixture({ log: `echo 'gh: Forbidden (HTTP 403)' >&2; exit 1` });
  assert.equal(denied.json("--step", "8").log.httpStatus, 403);
});

it("retains running job metadata when logs are unavailable", () => {
  const { json } = fixture({
    job: { ...target, status: "in_progress", conclusion: null, completed_at: null },
  });
  const report = json("--step", "8");
  assert.equal(report.target.seconds, null);
  assert.equal(report.log.status, "unavailable");
});

it("does not infer unmatched starts from a truncated log of a cancelled job", () => {
  const { json } = fixture({
    job: { ...target, conclusion: "cancelled" },
    log: `echo '❯ slow'; head -c 9000000 /dev/zero`,
  });
  assert.deepEqual(json("--step", "8").log, { number: 8, status: "truncated" });
});
