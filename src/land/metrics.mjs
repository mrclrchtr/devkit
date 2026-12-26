import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";

import { landWarning } from "./output.mjs";

export const metricName = (name) =>
  typeof name === "string" && /^[A-Za-z0-9:._-]{1,80}$/.test(name);

export function isMetric(value) {
  return (
    metricName(value?.name) &&
    Number.isSafeInteger(value.durationMs) &&
    value.durationMs >= 0 &&
    typeof value.reused === "boolean"
  );
}

const reasons = new Set([
  "validated-reuse",
  "tree-changed",
  "inputs-changed",
  "environment-changed",
  "context-changed",
  "mode-mismatch",
  "cache-disabled",
  "missing-evidence",
  "previous-failure",
  "not-run",
  "prerequisite",
  "unknown",
]);
export const label = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(value);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

// Rebuild records on both sides of the history file. Never spread a reporter's object.
export function checkMetric(value, round = value?.round) {
  if (!isMetric(value)) return;
  const { name, durationMs, reused, kind, outcome, reason, context, stepId } = value;
  const metric = { name, durationMs, reused };
  if (positive(round)) metric.round = round;
  if (kind === undefined && outcome === undefined) return metric;
  if (
    !["step", "total"].includes(kind) ||
    !["passed", "failed", "interrupted", "not-started"].includes(outcome) ||
    (reused && outcome !== "passed")
  )
    return;
  metric.kind = kind;
  metric.outcome = outcome;
  metric.reason = reasons.has(reason) ? reason : "unknown";
  if (label(context)) metric.context = context;
  if (label(stepId)) metric.stepId = stepId;
  return metric;
}

export function capacityMetric(value) {
  if (
    !positive(value?.round) ||
    !["rebase", "pre-commit", "check"].includes(value.phase) ||
    !positive(value.startMs) ||
    !(
      value.waitMs === null ||
      (Number.isSafeInteger(value.waitMs) &&
        value.waitMs >= 0 &&
        Number.isSafeInteger(value.startMs + value.waitMs))
    )
  )
    return;
  const { round, phase, startMs, waitMs, stepId } = value;
  const metric = { round, phase, startMs, waitMs };
  if (label(stepId)) metric.stepId = stepId;
  return metric;
}

export function startRound(metrics, round) {
  // Consumers need not echo a retry number. Remember byte boundaries instead.
  if (metrics && round > 1) {
    try {
      metrics.boundaries.push(fstatSync(metrics.fd).size);
    } catch {
      metrics.unavailable = true;
    }
  }
  return (phase) => {
    const env = { ...process.env };
    env.DEVKIT_LAND_ACTIVE = "1";
    if (metrics) {
      env.DEVKIT_LAND_CAPACITY_FILE = metrics.path;
      env.DEVKIT_LAND_ROUND = String(round);
      env.DEVKIT_LAND_PHASE = phase;
    }
    return env;
  };
}

function warn(reporter, action, reason) {
  landWarning(
    reporter,
    "metrics-unavailable",
    `! Cannot ${action} land metrics (${reason}); land result unchanged. Check the report size and Git common directory permissions.`,
  );
}

export function openMetrics(common, reporter) {
  try {
    // Keep the original descriptor: never follow a replacement path after the check.
    const path = join(common, `devkit-land-${randomUUID()}.tmp`);
    return { path, reporter, boundaries: [], fd: openSync(path, "wx+", 0o600) };
  } catch (error) {
    warn(reporter, "create", error.code);
    return undefined;
  }
}

export function collectMetrics({ path, fd, reporter, boundaries, unavailable }) {
  try {
    const { size } = fstatSync(fd);
    if (!size || unavailable) return undefined;
    if (size > 256 * 1024) {
      warn(reporter, "read", "over 256 KiB");
      return undefined;
    }
    const buffer = Buffer.alloc(size);
    const bytes = readSync(fd, buffer, 0, size, 0);
    const metrics = [];
    const waits = new Map();
    let offset = 0;
    let round = 1;
    for (const line of buffer.toString("utf8", 0, bytes).split("\n")) {
      while (offset >= boundaries[round - 1]) round++;
      offset += Buffer.byteLength(line) + 1;
      if (!line) continue;
      try {
        const value = JSON.parse(line);
        if (!isMetric(value) && typeof value?.reservation === "string") {
          const wait = capacityMetric(value);
          if (wait && wait.round === round) waits.set(value.reservation, wait);
          continue;
        }
        const metric = checkMetric(value, round);
        if (metric) metrics.push(metric);
      } catch {
        // A broken line from one reporter must not discard other checks.
      }
    }
    return { metrics, capacity: [...waits.values()] };
  } catch (error) {
    warn(reporter, "read", error.code);
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      warn(reporter, "close", error.code);
    }
    try {
      rmSync(path, { force: true });
    } catch (error) {
      warn(reporter, "remove", error.code);
    }
  }
}
