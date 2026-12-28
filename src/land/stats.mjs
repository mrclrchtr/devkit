import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { git } from "../git.mjs";
import {
  parseStats,
  printPurpose,
  purposeOption,
  selectPurpose,
  validPurpose,
} from "../purpose.mjs";
import { plural } from "../text.mjs";
import { capacityWait, estimates, median, printEstimates, seconds } from "./check-times.mjs";
import { capacityMetric, checkMetric } from "./metrics.mjs";
import { landWarning } from "./output.mjs";
import { shadowRun } from "./shadow.mjs";

export const USAGE = `Usage: devkit land stats [--days <n>] ${purposeOption} [--attempts] [--json]`;
const HISTORY = "devkit-land.jsonl";

const showWait = (ms) => (ms === null ? "n/a" : seconds(ms));

export function recordLand(common, stats, started, reporter) {
  const entry = {
    ...stats,
    finished: Date.now(),
    elapsedMs: Math.round(performance.now() - started),
  };
  try {
    // One append per invocation: preflight failures can overlap a lock holder.
    appendFileSync(join(common, HISTORY), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch (error) {
    landWarning(
      reporter,
      "history-unavailable",
      `! Cannot append ${HISTORY} (${error.code}); land result unchanged. Check Git common directory permissions and free space.`,
    );
  }
  const { elapsedMs, lockMs, checksMs } = entry;
  const check = checksMs.length ? seconds(checksMs.reduce((sum, ms) => sum + ms, 0)) : "not run";
  return `Total: ${seconds(elapsedMs)} · Waiting: ${lockMs === null ? "not attempted" : seconds(lockMs)} · Execution: ${seconds(elapsedMs - (lockMs ?? 0))} · Check: ${check} · Capacity wait: ${showWait(capacityWait(entry.capacity))}`;
}

const duration = (value) => Number.isSafeInteger(value) && value >= 0;

function history(common, days) {
  let content;
  try {
    content = readFileSync(join(common, HISTORY), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(
      `Cannot read ${HISTORY} (${error.code}); history unchanged. Check its permissions and retry.`,
      { cause: error },
    );
  }
  const now = Date.now();
  const since = now - days * 86_400_000;
  const entries = [];
  let skipped = 0;
  for (const line of content.split("\n")) {
    if (!line) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (
      !duration(row?.finished) ||
      !validPurpose(row.purpose) ||
      !duration(row.elapsedMs) ||
      !(row.lockMs === null || duration(row.lockMs)) ||
      !Array.isArray(row.checksMs) ||
      !row.checksMs.every(duration) ||
      !["configured", "override", "selected"].includes(row.selection) ||
      typeof row.outcome !== "string" ||
      !/^[a-z-]+$/.test(row.outcome) ||
      typeof row.mainMoved !== "boolean"
    ) {
      skipped++;
      continue;
    }
    if (row.finished < since || row.finished > now) continue;
    row.metrics = Array.isArray(row.metrics)
      ? row.metrics.map((m) => checkMetric(m)).filter(Boolean)
      : [];
    row.capacity = Array.isArray(row.capacity)
      ? row.capacity.map(capacityMetric).filter(Boolean)
      : [];
    // Never compact the array: each slot belongs to the same index in checksMs.
    row.shadow =
      row.selection === "configured" &&
      Array.isArray(row.shadow) &&
      row.shadow.length === row.checksMs.length
        ? row.shadow.map(shadowRun)
        : [];
    // Only the last check can fail. A guarded failure can also surface as main-moved.
    for (const [i, run] of row.shadow.entries()) {
      const last = i === row.shadow.length - 1;
      if (last && row.outcome === "main-moved") continue;
      const expected = last && row.outcome === "check" ? "failed" : "passed";
      if (run?.outcome !== expected) row.shadow[i] = null;
    }
    entries.push(row);
  }
  if (skipped)
    console.warn(
      `! Skipped ${skipped} invalid records; history unchanged. Inspect ${HISTORY} in the Git common directory.`,
    );
  return entries;
}

function distribution(values) {
  const n = values.length;
  if (!n) return { n, mean: null, median: null, p90: null };
  const sorted = values.toSorted((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / n;
  return { n, mean, median: median(sorted), p90: sorted[Math.ceil(n * 0.9) - 1] };
}

function elapsed(rows) {
  return distribution(Array.from(rows, (row) => row.elapsedMs));
}

function countBy(records, key) {
  return Object.fromEntries(
    Array.from(Map.groupBy(records, key), ([name, group]) => [name, group.length]),
  );
}

function metricKind([kind, records]) {
  const executed = records.filter(
    ({ metric }) => !metric.reused && metric.outcome !== "not-started",
  );
  return {
    kind,
    reused: records.filter(({ metric }) => metric.reused).length,
    executedMs: distribution(executed.map(({ metric }) => metric.durationMs)),
    outcomes: kind === "legacy" ? null : countBy(records, ({ metric }) => metric.outcome),
    reasons: kind === "legacy" ? null : countBy(records, ({ metric }) => metric.reason),
  };
}

function metricGroup([name, group]) {
  // A retry or repeated label must not count the same landing twice.
  const attempts = new Set(group.map(({ row }) => row));
  const kinds = Map.groupBy(group, ({ metric }) => metric.kind ?? "legacy");
  return { name, elapsedMs: elapsed(attempts), kinds: Array.from(kinds, metricKind) };
}

export function summarizeShadow(entries) {
  const runs = entries.flatMap((row) =>
    row.shadow.flatMap((run, i) => (run ? [{ ...run, durationMs: row.checksMs[i] }] : [])),
  );
  if (!runs.length) return;
  const candidates = runs.filter((run) => run.candidate);
  const negatives = runs.filter((run) => run.candidate === false);
  const compared = candidates.length + negatives.length;
  const last = entries.filter((row) => row.outcome === "landed" && row.shadow.at(-1)?.candidate);
  return {
    compared,
    candidates: candidates.length,
    matchRate: compared ? candidates.length / compared : null,
    inconclusive: runs.length - compared,
    landedCandidates: last.length,
    reasons: countBy(runs, (run) => run.reason),
    passed: candidates.filter((run) => run.outcome === "passed").length,
    failed: candidates.filter((run) => run.outcome === "failed").length,
    candidateMs: distribution(candidates.map((run) => run.durationMs)),
    nonCandidateMs: distribution(negatives.map((run) => run.durationMs)),
  };
}

function summarize(entries, attempts) {
  const waits = entries.map((row) => capacityWait(row.capacity));
  const worktrees = [];
  for (const [name, rows] of Map.groupBy(entries, (row) => row.worktree)) {
    if (typeof name === "string") worktrees.push({ name, elapsedMs: elapsed(rows) });
  }
  const checks = [];
  for (const selection of ["configured", "override", "selected"]) {
    const runs = entries
      .filter((row) => row.selection === selection)
      .flatMap((row) => row.checksMs);
    if (runs.length) checks.push({ selection, durationMs: distribution(runs) });
  }
  const reports = entries.flatMap((row) => row.metrics.map((metric) => ({ row, metric })));
  return {
    mainMoved: entries.filter((row) => row.mainMoved).length,
    timingMs: {
      elapsed: elapsed(entries),
      lockWait: distribution(entries.map((row) => row.lockMs).filter(duration)),
      capacityWait: distribution(waits.filter(duration)),
    },
    outcomes: Array.from(
      Map.groupBy(entries, (row) => row.outcome),
      ([outcome, rows]) => ({
        outcome,
        elapsedMs: elapsed(rows),
      }),
    ),
    worktrees,
    checks,
    shadow: summarizeShadow(entries),
    metrics: Array.from(
      Map.groupBy(reports, ({ metric }) => metric.name),
      metricGroup,
    ),
    estimates: estimates(reports),
    attempts: attempts
      ? entries.map(({ finished, outcome, elapsedMs, lockMs }, i) => ({
          finished: new Date(finished).toISOString(),
          outcome,
          elapsedMs,
          lockMs,
          capacityWaitMs: waits[i],
        }))
      : undefined,
  };
}

function timing(label, { n, mean, median: medianMs, p90 }) {
  if (!n) return `${label}: n=0`;
  return `${label}: n=${n}, mean ${seconds(mean)}, median ${seconds(medianMs)}, p90 ${seconds(p90)}`;
}

function formatCounts(values) {
  return Object.entries(values)
    .map(([key, count]) => `${key} ${count}`)
    .join(", ");
}

function print(report, log) {
  const { days, records, purpose, excluded, timingMs, attempts } = report;
  log(`Local land attempts in the last ${days} days: ${records}`);
  printPurpose(log, purpose, excluded);
  if (!records) return;
  log(timing("Elapsed", timingMs.elapsed));
  log(timing("Land Lock wait", timingMs.lockWait));
  log(timing("Capacity wait", timingMs.capacityWait));
  if (attempts) {
    log("Finished (UTC) · Outcome · Elapsed · Land Lock wait · Capacity wait");
    for (const row of attempts) {
      log(
        `${row.finished} · ${row.outcome} · ${seconds(row.elapsedMs)} · ${showWait(row.lockMs)} · ${showWait(row.capacityWaitMs)}`,
      );
    }
  }
  log(`Main moved during ${plural(report.mainMoved, "attempt")}`);
  for (const { outcome, elapsedMs } of report.outcomes) {
    log(timing(outcome === "landed" ? outcome : `failed: ${outcome}`, elapsedMs));
  }
  for (const { name, elapsedMs } of report.worktrees) {
    log(timing(`Worktree ${JSON.stringify(name)}`, elapsedMs));
  }
  for (const { selection, durationMs } of report.checks) {
    log(timing(`Check (${selection})`, durationMs));
  }
  const { shadow } = report;
  if (shadow) {
    const rate = shadow.matchRate === null ? "n/a" : `${(100 * shadow.matchRate).toFixed(1)}%`;
    log(`Shadow comparison: ${shadow.compared} compared · ${shadow.inconclusive} inconclusive`);
    log(
      `  Candidates: ${shadow.candidates} (${rate}) · No candidate: ${shadow.nonCandidateMs.n} · Landed candidates: ${shadow.landedCandidates}`,
    );
    log(`  Candidate checks: ${shadow.passed} passed, ${shadow.failed} failed`);
    log(`  Reasons: ${formatCounts(shadow.reasons)}`);
    log(timing("  Full check attempts (candidates)", shadow.candidateMs));
    log(timing("  Full check attempts (non-candidates)", shadow.nonCandidateMs));
  }
  for (const { name, kinds, elapsedMs } of report.metrics) {
    for (const { kind, reused, executedMs, outcomes, reasons } of kinds) {
      const prefix = kind === "step" ? "" : kind === "total" ? "Total: " : "Legacy: ";
      log(timing(`${prefix}${name} (reused ${reused}) executed`, executedMs));
      if (kind !== "legacy")
        log(`  Outcomes: ${formatCounts(outcomes)} · Reasons: ${formatCounts(reasons)}`);
    }
    log(timing(`Elapsed with ${name}`, elapsedMs));
  }
  printEstimates(report.estimates, log);
}

export function landStats(argv, log = console.log) {
  const { days, attempts, purpose, json } = parseStats(argv, USAGE, {
    attempts: { type: "boolean" },
  });
  if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(Number(days))) {
    throw new Error(`Expected a positive whole number of days; history unchanged.\n${USAGE}`);
  }
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const { rows, excluded } = selectPurpose(history(common, Number(days)), purpose);
  const report = {
    days: Number(days),
    purpose,
    records: rows.length,
    excluded,
    purposeFlag: "--purpose",
    ...summarize(rows, attempts),
  };
  if (json) log(JSON.stringify(report));
  else print(report, log);
}
