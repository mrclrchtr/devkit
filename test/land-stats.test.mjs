import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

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

  it("limits the window by completion time and ignores damaged records", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const history = join(main, ".git", "devkit-land.jsonl");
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
