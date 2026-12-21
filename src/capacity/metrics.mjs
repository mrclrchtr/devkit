import { closeSync, constants, openSync, writeSync } from "node:fs";

import { label as metricLabel } from "../land/metrics.mjs";
import { printPurpose, selectPurpose } from "../purpose.mjs";
import { appendRecord, readHistory } from "./history.mjs";
import { createSampler, emptyMeasurement } from "./sampling.mjs";

// Report admission immediately: the command may be killed before finish().
function landWait(id, requested) {
  const env = process.env;
  const path = env.DEVKIT_LAND_CAPACITY_FILE;
  if (!path || env.DEVKIT_LAND_ACTIVE !== "1") return;
  const phase = env.DEVKIT_LAND_PHASE;
  const round = Number(env.DEVKIT_LAND_ROUND);
  const idLabel = env.DEVKIT_LAND_STEP_ID;
  const stepId = phase === "check" && metricLabel(idLabel) ? idLabel : undefined;
  const report = (waitMs) => {
    try {
      const row = { reservation: id, phase, round, stepId, startMs: requested, waitMs };
      const fd = openSync(
        path,
        constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        writeSync(fd, JSON.stringify(row) + "\n");
      } finally {
        closeSync(fd);
      }
    } catch {
      // Never recreate a removed file or fail the reservation on a telemetry error.
    }
  };
  report(null);
  return report;
}

export function startMetrics({ project, checkout, phase, cpu, budget, id, purpose }) {
  const requested = Date.now();
  const start = performance.now();
  const origin = process.env.DEVKIT_LAND_ACTIVE === "1" ? "land" : "standalone";
  const limit = process.env.DEVKIT_CAPACITY_WORKERS;
  const workers =
    /^[1-9]\d*$/.test(limit ?? "") && Number.isSafeInteger(Number(limit)) ? Number(limit) : null;
  const report = landWait(id, requested);
  let admission;
  return {
    withdrawn() {
      report?.(Math.round(performance.now() - start));
    },
    started(pid) {
      const started = Date.now();
      const waitMs = Math.round(performance.now() - start);
      report?.(waitMs);
      admission = { started, waitMs, sampler: createSampler(pid) };
    },
    finish(outcome) {
      const totalMs = Math.round(performance.now() - start);
      const waitMs = admission?.waitMs ?? null;
      const executionMs = admission ? totalMs - waitMs : null;
      const record = {
        project,
        checkout,
        phase,
        cpu,
        budget,
        workers,
        origin,
        purpose,
        requested,
        started: admission?.started ?? null,
        finished: Date.now(),
        waitMs,
        executionMs,
        totalMs,
        outcome,
        contended: (waitMs ?? totalMs) >= 1000,
        measurement: admission?.sampler.finish(executionMs) ?? emptyMeasurement(),
      };
      appendRecord(record);
      return record;
    },
  };
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n, median: null, p90: null };
  return {
    n,
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p90: sorted[Math.ceil(n * 0.9) - 1],
  };
}

function summarize(rows) {
  const { project, phase, cpu, budget, origin, contended } = rows[0];
  const passed = rows.filter((row) => row.outcome === "passed");
  const complete = passed.filter(({ measurement: m }) => m.sampling && !m.incomplete);
  const measured = complete.map((row) => row.measurement);
  const averages = complete.flatMap(({ measurement, executionMs }) => {
    const ms = measurement.workerCpuMs;
    return Number.isFinite(ms) && ms >= 0 && Number.isFinite(executionMs) && executionMs > 0
      ? [ms / executionMs]
      : [];
  });
  const reserved = Math.min(cpu, budget);
  const averageCores = distribution(averages);
  const candidate = Math.ceil(averageCores.p90);
  const outcomes = { passed: 0, failed: 0, cancelled: 0, timeout: 0 };
  for (const row of rows) outcomes[row.outcome]++;
  const measurements = {
    averageCores,
    reservationUsedPercent: distribution(
      reserved > 0 ? averages.map((n) => (n / reserved) * 100) : [],
    ),
  };
  for (const key of [
    "hostCpuPercent",
    "hostMemoryUsedPercent",
    "workerCpuMs",
    "peakRssBytes",
    "p90Cores",
    "peakCores",
  ]) {
    measurements[key] = distribution(measured.map((m) => m[key]));
  }
  return {
    project,
    phase,
    cpu,
    budget,
    workers: rows[0].workers ?? null,
    origin,
    contended,
    outcomes,
    complete: measured.length,
    suggestedCpu: !contended && averageCores.n >= 20 && candidate >= cpu ? candidate : null,
    timingMs: {
      wait: distribution(passed.map((r) => r.waitMs)),
      execution: distribution(passed.map((r) => r.executionMs)),
      total: distribution(passed.map((r) => r.totalMs)),
    },
    measurements,
  };
}

function print(profile) {
  const {
    project,
    phase,
    cpu,
    budget,
    origin,
    contended,
    outcomes,
    complete,
    timingMs,
    measurements,
  } = profile;
  const { passed, failed, cancelled, timeout } = outcomes;
  console.log(
    `${project}/${phase} ${cpu}/${budget} workers=${profile.workers ?? "unknown"} ${origin} ${contended ? "contended" : "uncontended"}${measurements.averageCores.n < 20 ? " (small sample)" : ""}`,
  );
  console.log(
    `  Passed ${passed}, failed ${failed}, cancelled ${cancelled}, timeout ${timeout}; complete measurements ${complete}`,
  );
  const show = (value, scale = 1) => (value === null ? "n/a" : (value / scale).toFixed(1));
  for (const [key, value] of Object.entries(timingMs)) {
    console.log(`  ${key}: median ${show(value.median)}, p90 ${show(value.p90)} ms`);
  }
  const { averageCores, reservationUsedPercent, p90Cores, peakCores } = measurements;
  console.log(
    `  Sampled tree cores (medians): average ${show(averageCores.median)}, within-run p90 ${show(p90Cores.median)}, peak ${show(peakCores.median)}; ${show(reservationUsedPercent.median)}% of reservation`,
  );
  if (profile.suggestedCpu === cpu) {
    console.log("  CPU estimate matches the configured weight.");
  } else if (profile.suggestedCpu !== null) {
    console.log(`  CPU weight to test: ${profile.suggestedCpu}`);
  } else if (!contended && averageCores.n >= 20) {
    console.log("  CPU reduction withheld.");
  }
  const { hostCpuPercent, hostMemoryUsedPercent, workerCpuMs, peakRssBytes } = measurements;
  console.log(
    `  Medians: host CPU ${show(hostCpuPercent.median)}%, host memory ${show(hostMemoryUsedPercent.median)}%, tree CPU ${show(workerCpuMs.median)} ms, peak RSS ${show(peakRssBytes.median, 2 ** 20)} MiB`,
  );
}

export function stats(days, json, purpose) {
  const { rows, excluded } = selectPurpose(readHistory(days), purpose);
  const groups = Map.groupBy(rows, (row) =>
    [row.project, row.phase, row.cpu, row.budget, row.workers, row.origin, row.contended].join("/"),
  );
  const profiles = Array.from(groups.values(), summarize);
  if (json)
    console.log(
      JSON.stringify({
        days,
        purpose,
        records: rows.length,
        excluded,
        purposeFlag: "--purpose",
        profiles,
      }),
    );
  else {
    console.log(`Local capacity requests in the last ${days} days: ${rows.length}`);
    printPurpose(console.log, purpose, excluded);
    if (profiles.length)
      console.log("Sampling can miss short-lived children and understate tree CPU and peak RSS.");
    profiles.forEach(print);
  }
  return 0;
}
