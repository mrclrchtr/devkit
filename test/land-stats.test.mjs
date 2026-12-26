import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { shadowRun } from "../src/land/shadow.mjs";
import { summarizeShadow } from "../src/land/stats.mjs";
import { assertStatus, devkit, isolatedEnv, landFixture } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land stats", () => {
  it("rejects an invalid purpose before preflight, including plans and dry runs", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    for (const args of [[], ["--plan"], ["--dry-run"]]) {
      const result = land(
        { env: { DEVKIT_CAPACITY_PURPOSE: "benchmarks" } },
        "--json",
        ...args,
        "--",
        "true",
      );
      assertStatus(result, 1);
      const failure = JSON.parse(result.stdout);
      assert.equal(failure.code, "invalid-options");
      assert.match(failure.message, /Invalid DEVKIT_CAPACITY_PURPOSE/);
    }
    assert.equal(head(main), before);
    assert.equal(existsSync(join(main, ".git", "devkit-land.jsonl")), false);
  });

  it("shares only real attempts across worktrees without retaining commands or output", () => {
    const { main, land } = fixture();
    const history = join(main, ".git", "devkit-land.jsonl");
    for (const mode of ["--plan", "--dry-run"]) assertStatus(land(mode, "--", "true"), 0);
    assert.match(land("stats").stdout, /last 14 days: 0/);
    assert.equal(existsSync(history), false);

    assertStatus(land("--", "echo sensitive; exit 1"), 1);
    assertStatus(land("--", "true"), 0);
    const raw = readFileSync(history, "utf8");
    assert.doesNotMatch(raw, /sensitive|exit 1|echo/);
    const rows = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      rows.map((row) => row.worktree),
      ["feature", "feature"],
    );
    assert.ok(rows.every((row) => !("shadow" in row)));
    const report = devkit(main, isolatedEnv(), "land", "stats", "--days", "14");
    assertStatus(report, 0);
    assert.match(report.stdout, /last 14 days: 2/);
    assert.match(report.stdout, /Worktree "feature": n=2/);
    assert.match(report.stdout, /failed: check: n=1/);
    assert.match(report.stdout, /landed: n=1/);
    assert.match(report.stdout, /Check \(override\): n=2/);
  });

  it("accepts only safe check reports, separates reuse and removes the private file on failure", () => {
    const { main, land } = fixture();
    const result = land(
      { env: { DEVKIT_LAND_METRICS_FILE: "inherited" } },
      "--each",
      'test -z "$DEVKIT_LAND_METRICS_FILE"',
      "--",
      process.execPath,
      "-e",
      `
        const fs = require("node:fs");
        const path = process.env.DEVKIT_LAND_METRICS_FILE;
        console.log("metrics-path=" + path);
        if (fs.statSync(path).mode & 0o077) process.exit(2);
        const write = (fields) => fs.appendFileSync(path, JSON.stringify({
          name: "test:unit.v2_linux-x", durationMs: 1200, reused: false, ...fields
        }) + "\\n");
        write({other: "secret", reservation: "secret"});
        write({name: "unsafe command"});
        write({name: "x".repeat(81)});
        write({durationMs: -1});
        write({durationMs: 0.1});
        write({reused: "false"});
        fs.appendFileSync(path, "broken\\n");
        write({reused: true, durationMs: 9999});
        write({name: "suite:full", durationMs: 1700});
        process.exit(1);
      `,
    );
    assertStatus(result, 1);
    const path = result.stdout.match(/^metrics-path=(.+)$/m)?.[1];
    assert.ok(path);
    assert.equal(existsSync(path), false);
    const raw = readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8");
    assert.doesNotMatch(raw, /secret|unsafe|devkit-land-/);
    assert.equal(JSON.parse(raw).metrics.length, 3);
    const report = land("stats");
    assertStatus(report, 0);
    assert.match(report.stdout, /test:unit\.v2_linux-x \(reused 1\) executed: n=1, mean 1\.200s/);
    assert.match(report.stdout, /Elapsed with test:unit\.v2_linux-x: n=1/);
    assert.match(report.stdout, /Elapsed with suite:full: n=1/);
  });

  it("discards oversized reports without failing a successful check", () => {
    const { main, land, feature, head } = fixture();
    const result = land(
      "--",
      'echo "metrics-path=$DEVKIT_LAND_METRICS_FILE"; head -c 262145 /dev/zero >> "$DEVKIT_LAND_METRICS_FILE"',
    );
    assertStatus(result, 0);
    assert.match(result.stderr, /over 256 KiB/);
    assert.equal(head(main), head(feature));
    const path = result.stdout.match(/^metrics-path=(.+)$/m)?.[1];
    assert.ok(path);
    assert.equal(existsSync(path), false);
  });

  it("retains a fully reused verification and estimates only comparable leaf checks", () => {
    const { main, land } = fixture();
    const history = join(main, ".git", "devkit-land.jsonl");
    const step = {
      name: "test:app",
      context: "full",
      kind: "step",
      outcome: "passed",
      durationMs: 0,
      reused: true,
      reason: "validated-reuse",
    };
    const total = { ...step, name: "verify:full", kind: "total" };
    const rows = [step, { ...step, name: "lint" }, total];
    const result = land(
      "--",
      process.execPath,
      "-e",
      `
      const fs = require("node:fs");
      const rows = ${JSON.stringify(rows)};
      const report = row => fs.appendFileSync(process.env.DEVKIT_LAND_METRICS_FILE, JSON.stringify(row)+"\\n");
      process.on("exit", () => report(rows.pop()));
      for (const row of rows.slice(0,-1)) report(row);
    `,
    );
    assertStatus(result, 0);
    const entry = JSON.parse(readFileSync(history, "utf8"));
    assert.deepEqual(
      entry.metrics,
      rows.map((row) => ({ ...row, round: 1 })),
    );
    const cold = land("stats");
    assert.match(cold.stdout, /Estimated aggregate check time avoided: insufficient data/);
    const wait = { round: 1, phase: "check", stepId: "app", startMs: 1000, waitMs: 200 };
    const samples = [1000, 1200, 9000].map((durationMs) => ({
      ...entry,
      elapsedMs: 10000,
      lockMs: 0,
      capacity: [wait, { ...wait, startMs: 1100 }, { ...wait, stepId: "other", startMs: 1400 }],
      metrics: [step, total].map((m) => ({
        ...m,
        round: 1,
        durationMs,
        reused: false,
        stepId: m.kind === "step" ? "app" : undefined,
        reason: "previous-failure",
      })),
    }));
    const failed = {
      ...samples[0],
      metrics: [
        { ...samples[0].metrics[0], outcome: "failed" },
        { ...samples[0].metrics[0], context: "local" },
        { ...samples[0].metrics[0], outcome: "not-started", reason: "not-run" },
        { name: "test:app", reused: true, durationMs: 0 },
      ],
    };
    writeFileSync(
      history,
      [
        entry,
        ...samples,
        failed,
        { ...samples[0], purpose: "benchmark", worktree: "probe" },
        { ...failed, purpose: "diagnostic", outcome: "check" },
        { ...failed, purpose: null },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    const report = land("stats", "--attempts");
    assertStatus(report, 0);
    assert.match(report.stderr, /Skipped 1 invalid/);
    assert.match(report.stdout, /Excluded: diagnostic 1, benchmark 1.*--purpose/);
    assert.doesNotMatch(report.stdout, /probe|failed: check/);
    const marked = land("stats", "--attempts", "--purpose", "benchmark", "--days", "1");
    assertStatus(marked, 0);
    assert.match(marked.stdout, /last 1 days: 1/);
    assert.match(marked.stdout, /Worktree "probe": n=1/);
    assert.match(marked.stdout, /landed · 10.000s/);
    assert.match(report.stdout, /landed · 10.000s · 0.000s · 0.500s/);
    assert.match(report.stdout, /Total: verify:full \(reused 1\) executed: n=3/);
    assert.match(report.stdout, /Legacy: test:app \(reused 1\)/);
    assert.match(report.stdout, /not-started 1/);
    assert.match(report.stdout, /baseline: median 0.900s \(n=3\)/);
    assert.match(report.stdout, /Estimated aggregate check time avoided: 0.900s/);
    assert.match(report.stdout, /Estimated for 1 of 2 reused steps; 1 insufficient data/);
    const json = land("stats", "--json");
    assertStatus(json, 0);
    assert.match(json.stderr, /Skipped 1 invalid/);
    const data = JSON.parse(json.stdout);
    assert.equal(data.records, 5);
    assert.equal(data.purpose, "verification");
    assert.deepEqual(data.excluded, { diagnostic: 1, benchmark: 1 });
    assert.ok(!("attempts" in data));
    assert.deepEqual(data.estimates, {
      reused: 2,
      covered: 1,
      avoidedMs: 900,
      groups: [
        {
          name: "test:app",
          selection: "override",
          context: "full",
          reused: 1,
          samples: 3,
          baselineMs: 900,
          avoidedMs: 900,
        },
        {
          name: "lint",
          selection: "override",
          context: "full",
          reused: 1,
          samples: 0,
          baselineMs: null,
          avoidedMs: null,
        },
      ],
    });
    const app = data.metrics.find(({ name }) => name === "test:app");
    assert.equal(app.elapsedMs.n, 5);
    assert.equal(app.kinds[0].executedMs.n, 5);
    assert.equal(app.kinds[0].outcomes["not-started"], 1);

    // Remove the uncovered reuse to exercise a fully covered estimate.
    writeFileSync(
      history,
      [{ ...entry, metrics: [entry.metrics[0]] }, ...samples]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    const full = JSON.parse(land("stats", "--json").stdout);
    assert.deepEqual(full.estimates, {
      reused: 1,
      covered: 1,
      avoidedMs: 900,
      groups: [data.estimates.groups[0]],
    });
  });

  it("keeps partial failure telemetry bounded and missing admission distinct from zero", () => {
    const { main, land } = fixture();
    const result = land(
      "--",
      process.execPath,
      "-e",
      `
      const fs=require("node:fs");
      for(const row of [
        {reservation:"id",round:1,phase:"check",startMs:123,waitMs:null,command:"secret"},
        {name:"app",kind:"step",outcome:"failed",durationMs:42,reused:false,reason:"/secret",context:"/secret",stepId:"/secret"},
        {name:"next",kind:"step",outcome:"not-started",durationMs:0,reused:false,reason:"not-run"}
      ]) fs.appendFileSync(process.env.DEVKIT_LAND_METRICS_FILE,JSON.stringify(row)+"\\n");
      process.exit(1);
    `,
    );
    assertStatus(result, 1);
    assert.match(result.stdout, /Capacity wait: n\/a/);
    assert.doesNotMatch(readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8"), /secret/);
    const report = land("stats");
    assert.match(report.stdout, /failed 1 · Reasons: unknown 1/);
    assert.match(report.stdout, /next \(reused 0\) executed: n=0/);
  });

  it("preserves text and reports matching JSON for mixed purposes and no matches", () => {
    const { main, land } = fixture();
    const row = {
      finished: Date.now(),
      outcome: "landed",
      elapsedMs: 1000,
      lockMs: 0,
      mainMoved: false,
      selection: "configured",
      checksMs: [1000],
      worktree: "__proto__",
      metrics: [
        {
          name: "123",
          durationMs: 0,
          reused: true,
          kind: "step",
          outcome: "passed",
          reason: "validated-reuse",
        },
        { name: "123", durationMs: 1000, reused: false },
      ],
      command: "PRIVATE_ARG",
    };
    writeFileSync(
      join(main, ".git", "devkit-land.jsonl"),
      `${JSON.stringify(row)}\n${JSON.stringify({ ...row, purpose: "benchmark" })}\n`,
    );
    const report = land("stats");
    assertStatus(report, 0);
    assert.equal(
      report.stdout,
      `Local land attempts in the last 14 days: 1
Purpose: verification
Excluded: diagnostic 0, benchmark 1. Use --purpose <name> to inspect another purpose.
Elapsed: n=1, mean 1.000s, median 1.000s, p90 1.000s
Land Lock wait: n=1, mean 0.000s, median 0.000s, p90 0.000s
Capacity wait: n=0
Main moved during 0 attempts
landed: n=1, mean 1.000s, median 1.000s, p90 1.000s
Worktree "__proto__": n=1, mean 1.000s, median 1.000s, p90 1.000s
Check (configured): n=1, mean 1.000s, median 1.000s, p90 1.000s
123 (reused 1) executed: n=0
  Outcomes: passed 1 · Reasons: validated-reuse 1
Legacy: 123 (reused 0) executed: n=1, mean 1.000s, median 1.000s, p90 1.000s
Elapsed with 123: n=1, mean 1.000s, median 1.000s, p90 1.000s
123 [configured, no context] baseline: insufficient data (n=0, minimum=3)
Estimated aggregate check time avoided: insufficient data
Estimated for 0 of 1 reused steps; 1 insufficient data. Parallel checks can overlap.
`,
    );
    const empty = land("stats", "--purpose", "diagnostic");
    assertStatus(empty, 0);
    assert.equal(
      empty.stdout,
      `Local land attempts in the last 14 days: 0
Purpose: diagnostic
Excluded: verification 1, benchmark 1. Use --purpose <name> to inspect another purpose.
`,
    );
    const missing = { n: 0, mean: null, median: null, p90: null };
    const second = { n: 1, mean: 1000, median: 1000, p90: 1000 };
    const json = land("stats", "--attempts", "--json");
    assertStatus(json, 0);
    assert.doesNotMatch(json.stdout, /PRIVATE_ARG/);
    const data = JSON.parse(json.stdout);
    assert.deepEqual(data.attempts, [
      {
        finished: new Date(row.finished).toISOString(),
        outcome: "landed",
        elapsedMs: 1000,
        lockMs: 0,
        capacityWaitMs: null,
      },
    ]);
    assert.deepEqual(data.timingMs, {
      elapsed: second,
      lockWait: { n: 1, mean: 0, median: 0, p90: 0 },
      capacityWait: missing,
    });
    assert.deepEqual(data.worktrees, [{ name: "__proto__", elapsedMs: second }]);
    assert.deepEqual(data.checks, [{ selection: "configured", durationMs: second }]);
    assert.deepEqual(data.outcomes, [{ outcome: "landed", elapsedMs: second }]);
    assert.deepEqual(data.metrics, [
      {
        name: "123",
        elapsedMs: second,
        kinds: [
          {
            kind: "step",
            reused: 1,
            executedMs: missing,
            outcomes: { passed: 1 },
            reasons: { "validated-reuse": 1 },
          },
          { kind: "legacy", reused: 0, executedMs: second, outcomes: null, reasons: null },
        ],
      },
    ]);
    assert.equal(data.estimates.avoidedMs, null);
    assert.equal(data.estimates.groups[0].context, null);
    const none = land("stats", "--json", "--purpose", "diagnostic", "--attempts");
    assertStatus(none, 0);
    assert.deepEqual(JSON.parse(none.stdout), {
      days: 14,
      purpose: "diagnostic",
      records: 0,
      excluded: { verification: 1, benchmark: 1 },
      purposeFlag: "--purpose",
      mainMoved: 0,
      timingMs: { elapsed: missing, lockWait: missing, capacityWait: missing },
      outcomes: [],
      worktrees: [],
      checks: [],
      metrics: [],
      attempts: [],
      estimates: { reused: 0, covered: 0, avoidedMs: null, groups: [] },
    });
  });

  it("bounds proposed labels and rejects inconsistent comparisons", () => {
    const labels = Array.from({ length: 33 }, (_, i) => `test:${i}`);
    const steps = ["private/path", "echo secret", "x".repeat(81), "test:0", ...labels];
    const hit = { candidate: true, reason: "candidate", outcome: "passed" };
    assert.deepEqual(shadowRun({ ...hit, steps, message: "private" }), {
      ...hit,
      steps: labels.slice(0, 32),
    });
    assert.equal(shadowRun({ ...hit, reason: "outside-pilot" }), null);
    assert.equal(shadowRun({ ...hit, outcome: "private" }), null);
  });

  it("keeps candidate and non-candidate timings separate across retries", () => {
    const report = summarizeShadow([
      {
        outcome: "landed",
        checksMs: [100, 800],
        shadow: [
          { candidate: true, reason: "candidate", outcome: "passed" },
          { candidate: false, reason: "outside-pilot", outcome: "passed" },
        ],
      },
    ]);
    assert.equal(report.candidateMs.mean, 100);
    assert.equal(report.nonCandidateMs.mean, 800);
    assert.equal(report.landedCandidates, 0);
  });

  it("pairs comparisons with runs and counts only the landed revision", () => {
    const { main, land } = fixture();
    const row = {
      finished: Date.now(),
      outcome: "landed",
      mainMoved: true,
      elapsedMs: 9000,
      lockMs: 0,
      selection: "configured",
      checksMs: [1000, 2000],
    };
    const hit = { candidate: true, reason: "candidate", outcome: "passed", steps: ["test"] };
    const miss = { candidate: false, reason: "outside-pilot", outcome: "passed" };
    const unknown = { candidate: null, reason: "diff-unavailable", outcome: "passed" };
    const rows = [
      row,
      { ...row, shadow: [hit, miss] },
      { ...row, shadow: [miss, hit] },
      { ...row, shadow: [unknown, { ...hit, outcome: "failed" }], outcome: "check" },
      { ...row, shadow: [{ ...hit, reason: "private/path" }, miss] },
      { ...row, shadow: [hit] },
      { ...row, outcome: "check", shadow: [null, hit] },
      ...["landed", "post-check", "fast-forward", "pre-commit"].map((outcome) => ({
        ...row,
        outcome,
        shadow: [null, { ...hit, outcome: "failed" }],
      })),
      { ...row, shadow: [hit, hit], purpose: "benchmark" },
      { ...row, shadow: [hit, hit], finished: row.finished - 20 * 86400000 },
    ];
    writeFileSync(
      join(main, ".git", "devkit-land.jsonl"),
      rows.map((r) => JSON.stringify(r)).join("\n"),
    );
    const report = land("stats", "--json");
    assertStatus(report, 0);
    const data = JSON.parse(report.stdout);
    assert.equal(data.records, 11);
    assert.equal(data.checks[0].durationMs.n, 22);
    assert.deepEqual(data.shadow, {
      compared: 6,
      candidates: 3,
      matchRate: 0.5,
      inconclusive: 1,
      landedCandidates: 1,
      reasons: { candidate: 3, "outside-pilot": 3, "diff-unavailable": 1 },
      passed: 2,
      failed: 1,
      candidateMs: { n: 3, mean: 5000 / 3, median: 2000, p90: 2000 },
      nonCandidateMs: { n: 3, mean: 5000 / 3, median: 2000, p90: 2000 },
    });
    assert.deepEqual(data.metrics, []);
    assert.equal(data.estimates.reused, 0);
    const text = land("stats").stdout;
    assert.match(text, /Candidates: 3 \(50\.0%\).*Landed candidates: 1/);
    assert.match(text, /Candidate checks: 2 passed, 1 failed/);
    assert.match(text, /Full check attempts \(non-candidates\): n=3/);
  });

  it("includes failed starts in full check attempt times", () => {
    const { main, land } = fixture();
    writeFileSync(
      join(main, ".git", "devkit-land.jsonl"),
      JSON.stringify({
        finished: Date.now(),
        outcome: "check",
        mainMoved: false,
        elapsedMs: 200,
        selection: "configured",
        lockMs: 0,
        checksMs: [0],
        shadow: [{ candidate: true, reason: "candidate", outcome: "failed", steps: ["test"] }],
      }),
    );
    const result = land("stats");
    assertStatus(result, 0);
    assert.match(result.stdout, /Full check attempts \(candidates\): n=1, mean 0.000s/);
    assert.match(result.stdout, /Candidate checks: 0 passed, 1 failed/);
  });

  it("limits the window by completion time and ignores damaged records", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const history = join(main, ".git", "devkit-land.jsonl");
    const empty = land("stats", "--json");
    assertStatus(empty, 0);
    assert.equal(JSON.parse(empty.stdout).records, 0);
    const rows = [1, 2, 4, 9, 100].map((n) =>
      JSON.stringify({
        finished: Date.now() - n * 86_400_000,
        outcome: "landed",
        mainMoved: false,
        elapsedMs: n * 1000,
        lockMs: 0,
        selection: "configured",
        checksMs: [n * 500],
      }),
    );
    const raw = [...rows, "broken"].join("\n");
    writeFileSync(history, raw);
    const report = land("stats", "--days", "10");
    assertStatus(report, 0);
    assert.match(report.stdout, /Elapsed: n=4, mean 4.000s, median 3.000s, p90 9.000s/);
    assert.match(report.stdout, /Check \(configured\): n=4, mean 2.000s/);
    assert.match(report.stderr, /Skipped 1 invalid/);
    const json = land("stats", "--days", "10", "--json");
    assertStatus(json, 0);
    assert.match(json.stderr, /Skipped 1 invalid/);
    const data = JSON.parse(json.stdout);
    assert.deepEqual(data.timingMs.elapsed, { n: 4, mean: 4000, median: 3000, p90: 9000 });
    assert.deepEqual(data.worktrees, []);
    assertStatus(land("stats", "--days", "0"), 1);
    assertStatus(land("stats", "--purpose", "other"), 1);
    const missing = land("stats", "--purpose");
    assertStatus(missing, 1);
    assert.match(missing.stderr, /history unchanged\.\nUsage: devkit land stats/);
    assert.equal(readFileSync(history, "utf8"), raw);
    assert.equal(head(main), before);
  });

  it("warns without changing a landing when history is unavailable", () => {
    const { main, feature, land, head } = fixture();
    mkdirSync(join(main, ".git", "devkit-land.jsonl"));
    const result = land("--", "true");
    assertStatus(result, 0);
    assert.match(result.stderr, /Cannot append/);
    assert.equal(head(main), head(feature));
    const report = land("stats");
    assertStatus(report, 1);
    assert.match(report.stderr, /Cannot read/);
    assert.equal(head(main), head(feature));
  });
});
