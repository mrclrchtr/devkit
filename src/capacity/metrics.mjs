import { appendRecord, readHistory } from "./history.mjs";
import { createSampler, emptyMeasurement } from "./sampling.mjs";

export function startMetrics({ project, checkout, phase, cpu, budget }) {
  const requested = Date.now();
  const start = performance.now();
  const origin = process.env.DEVKIT_LAND_ACTIVE === "1" ? "land" : "standalone";
  const limit = process.env.DEVKIT_CAPACITY_WORKERS;
  const workers =
    /^[1-9]\d*$/.test(limit ?? "") && Number.isSafeInteger(Number(limit)) ? Number(limit) : null;
  let admission;
  return {
    started(pid) {
      const started = Date.now();
      const waitMs = Math.round(performance.now() - start);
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
  const measured = passed.map((row) => row.measurement).filter((m) => m.sampling && !m.incomplete);
  const outcomes = { passed: 0, failed: 0, cancelled: 0, timeout: 0 };
  for (const row of rows) outcomes[row.outcome]++;
  const measurements = {};
  for (const key of ["hostCpuPercent", "hostMemoryUsedPercent", "workerCpuMs", "peakRssBytes"]) {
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
    `${project}/${phase} ${cpu}/${budget} workers=${profile.workers ?? "unknown"} ${origin} ${contended ? "contended" : "uncontended"}${complete < 20 ? " (small sample)" : ""}`,
  );
  console.log(
    `  Passed ${passed}, failed ${failed}, cancelled ${cancelled}, timeout ${timeout}; complete measurements ${complete}`,
  );
  const show = (value, scale = 1) => (value === null ? "n/a" : (value / scale).toFixed(1));
  for (const [key, value] of Object.entries(timingMs)) {
    console.log(`  ${key}: median ${show(value.median)}, p90 ${show(value.p90)} ms`);
  }
  const { hostCpuPercent, hostMemoryUsedPercent, workerCpuMs, peakRssBytes } = measurements;
  console.log(
    `  Medians: host CPU ${show(hostCpuPercent.median)}%, host memory ${show(hostMemoryUsedPercent.median)}%, tree CPU ${show(workerCpuMs.median)} ms, peak RSS ${show(peakRssBytes.median, 2 ** 20)} MiB`,
  );
}

export function stats(days, json) {
  const rows = readHistory(days);
  const groups = Map.groupBy(rows, (row) =>
    [row.project, row.phase, row.cpu, row.budget, row.workers, row.origin, row.contended].join("/"),
  );
  const profiles = Array.from(groups.values(), summarize);
  if (json) console.log(JSON.stringify({ days, records: rows.length, profiles }));
  else {
    console.log(`Local capacity requests in the last ${days} days: ${rows.length}`);
    profiles.forEach(print);
  }
  return 0;
}
