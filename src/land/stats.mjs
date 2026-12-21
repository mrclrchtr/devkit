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
import { capacityWait, estimates, median, seconds } from "./check-times.mjs";
import { capacityMetric, checkMetric } from "./metrics.mjs";
import { landWarning } from "./output.mjs";

export const USAGE = `Usage: devkit land stats [--days <n>] ${purposeOption} [--attempts]`;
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
      !["configured", "override"].includes(row.selection) ||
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
    entries.push(row);
  }
  if (skipped)
    console.warn(
      `! Skipped ${skipped} invalid records; history unchanged. Inspect ${HISTORY} in the Git common directory.`,
    );
  return entries;
}

function summarize(label, values) {
  const n = values.length;
  if (!n) return `${label}: n=0`;
  const sorted = values.toSorted((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const p90 = sorted[Math.ceil(n * 0.9) - 1];
  return `${label}: n=${n}, mean ${seconds(mean)}, median ${seconds(median(sorted))}, p90 ${seconds(p90)}`;
}

export function landStats(argv, log = console.log) {
  const { days, attempts, purpose } = parseStats(argv, USAGE, "attempts");
  if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(Number(days))) {
    throw new Error(`Expected a positive whole number of days; history unchanged.\n${USAGE}`);
  }
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const { rows: entries, excluded } = selectPurpose(history(common, Number(days)), purpose);
  log(`Local land attempts in the last ${days} days: ${entries.length}`);
  printPurpose(log, purpose, excluded);
  if (!entries.length) return;
  log(
    summarize(
      "Elapsed",
      entries.map((row) => row.elapsedMs),
    ),
  );
  log(summarize("Land Lock wait", entries.map((row) => row.lockMs).filter(duration)));
  const waits = entries.map((row) => capacityWait(row.capacity));
  log(summarize("Capacity wait", waits.filter(duration)));
  if (attempts) {
    log("Finished (UTC) · Outcome · Elapsed · Land Lock wait · Capacity wait");
    entries.forEach((row, i) =>
      log(
        `${new Date(row.finished).toISOString()} · ${row.outcome} · ${seconds(row.elapsedMs)} · ${showWait(row.lockMs)} · ${showWait(waits[i])}`,
      ),
    );
  }
  log(`Main moved during ${plural(entries.filter((row) => row.mainMoved).length, "attempt")}`);
  for (const [outcome, rows] of Map.groupBy(entries, (row) => row.outcome)) {
    log(
      summarize(
        outcome === "landed" ? outcome : `failed: ${outcome}`,
        rows.map((row) => row.elapsedMs),
      ),
    );
  }
  for (const [name, rows] of Map.groupBy(entries, (row) => row.worktree)) {
    if (typeof name === "string")
      log(
        summarize(
          `Worktree ${JSON.stringify(name)}`,
          rows.map((row) => row.elapsedMs),
        ),
      );
  }
  for (const selection of ["configured", "override"]) {
    const runs = entries
      .filter((row) => row.selection === selection)
      .flatMap((row) => row.checksMs);
    if (runs.length) log(summarize(`Check (${selection})`, runs));
  }
  const reports = entries.flatMap((row) => row.metrics.map((metric) => ({ row, metric })));
  for (const [name, group] of Map.groupBy(reports, ({ metric }) => metric.name)) {
    for (const [kind, records] of Map.groupBy(group, ({ metric }) => metric.kind ?? "legacy")) {
      const executed = records.filter(
        ({ metric }) => !metric.reused && metric.outcome !== "not-started",
      );
      const reused = records.filter(({ metric }) => metric.reused).length;
      const prefix = kind === "step" ? "" : kind === "total" ? "Total: " : "Legacy: ";
      log(
        summarize(
          `${prefix}${name} (reused ${reused}) executed`,
          executed.map(({ metric }) => metric.durationMs),
        ),
      );
      if (kind !== "legacy") {
        const counts = (field) =>
          Array.from(
            Map.groupBy(records, ({ metric }) => metric[field]),
            ([key, items]) => `${key} ${items.length}`,
          ).join(", ");
        log(`  Outcomes: ${counts("outcome")} · Reasons: ${counts("reason")}`);
      }
    }
    // A retry or repeated label must not count the same landing twice.
    const attempts = new Set(group.map(({ row }) => row));
    log(
      summarize(
        `Elapsed with ${name}`,
        Array.from(attempts, (row) => row.elapsedMs),
      ),
    );
  }
  estimates(reports, log);
}
