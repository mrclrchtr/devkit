import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { git } from "../git.mjs";
import { plural } from "../text.mjs";
import { isMetric } from "./metrics.mjs";
import { landWarning } from "./output.mjs";

export const USAGE = "Usage: devkit land stats [--days <n>]";
const HISTORY = "devkit-land.jsonl";

const seconds = (ms) => `${(ms / 1000).toFixed(3)}s`;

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
  return `Total: ${seconds(elapsedMs)} · Waiting: ${lockMs === null ? "not attempted" : seconds(lockMs)} · Execution: ${seconds(elapsedMs - (lockMs ?? 0))} · Check: ${check}`;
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
    if (row.finished >= since && row.finished <= now) entries.push(row);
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
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const p90 = sorted[Math.ceil(n * 0.9) - 1];
  return `${label}: n=${n}, mean ${seconds(mean)}, median ${seconds(median)}, p90 ${seconds(p90)}`;
}

export function landStats(argv, log = console.log) {
  const days = argv.length === 0 ? "14" : argv[1];
  if (
    (argv.length && (argv.length !== 2 || argv[0] !== "--days")) ||
    !/^[1-9]\d*$/.test(days) ||
    !Number.isSafeInteger(Number(days))
  ) {
    throw new Error(`Expected a positive whole number of days; history unchanged.\n${USAGE}`);
  }
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const entries = history(common, Number(days));
  log(`Local land attempts in the last ${days} days: ${entries.length}`);
  if (!entries.length) return;
  log(
    summarize(
      "Elapsed",
      entries.map((row) => row.elapsedMs),
    ),
  );
  log(summarize("Land Lock wait", entries.map((row) => row.lockMs).filter(duration)));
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
  const reports = entries.flatMap((row) =>
    Array.isArray(row.metrics)
      ? row.metrics.filter(isMetric).map((metric) => ({ row, metric }))
      : [],
  );
  for (const [name, group] of Map.groupBy(reports, ({ metric }) => metric.name)) {
    const executed = group.filter(({ metric }) => !metric.reused);
    log(
      summarize(
        `${name} (reused ${group.length - executed.length}) executed`,
        executed.map(({ metric }) => metric.durationMs),
      ),
    );
    // A retry or repeated label must not count the same landing twice.
    const attempts = new Set(group.map(({ row }) => row));
    log(
      summarize(
        `Elapsed with ${name}`,
        Array.from(attempts, (row) => row.elapsedMs),
      ),
    );
  }
}
