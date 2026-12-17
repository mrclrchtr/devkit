import { spawnSync } from "node:child_process";
import os from "node:os";

export const SAMPLE_INTERVAL_MS = 1000;
const PS_TIMEOUT_MS = 2000;
const MAX_PS_OUTPUT = 8 * 1024 * 1024;

/** Sampling is on unless DEVKIT_CAPACITY_SAMPLING says off, to compare overhead. */
export function samplingEnabled(env = process.env) {
  return !/^(0|off|false|no)$/i.test(env.DEVKIT_CAPACITY_SAMPLING ?? "");
}

export function emptyMeasurement(sampling = false) {
  return {
    sampling,
    samples: 0,
    incomplete: true,
    hostCpuMs: null,
    workerCpuMs: null,
    p90Cores: null,
    peakCores: null,
    peakRssBytes: null,
    hostCpuPercent: null,
    hostMemoryUsedPercent: null,
  };
}

function hostSnapshot() {
  const cpus = os.cpus();
  let busyMs = 0;
  let totalMs = 0;
  for (const cpu of cpus) {
    const { user, nice, sys, idle, irq } = cpu.times;
    busyMs += user + nice + sys + irq;
    totalMs += user + nice + sys + idle + irq;
  }
  const total = os.totalmem();
  const usedPercent = total > 0 ? ((total - os.freemem()) / total) * 100 : null;
  return { busyMs, totalMs, cpus: cpus.length, usedPercent, at: performance.now() };
}

function parseCpuMs(text) {
  let days = 0;
  let rest = text;
  if (rest.includes("-")) {
    const [dayText, after] = rest.split("-");
    if (!/^\d+$/.test(dayText)) return null;
    days = Number(dayText);
    rest = after;
  }
  const parts = rest.split(":");
  if (parts.length < 1 || parts.length > 3) return null;
  const numbers = parts.map(Number);
  if (numbers.some((value) => !Number.isFinite(value) || value < 0)) return null;
  let seconds = 0;
  for (const value of numbers) seconds = seconds * 60 + value;
  return (days * 86_400 + seconds) * 1000;
}

function processTree(pid) {
  const result = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss=,time="], {
    encoding: "utf8",
    timeout: PS_TIMEOUT_MS,
    maxBuffer: MAX_PS_OUTPUT,
  });
  if (result.error || result.status !== 0 || typeof result.stdout !== "string") {
    return { ok: false };
  }
  const table = new Map();
  const children = new Map();
  for (const line of result.stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/);
    if (!match) continue;
    const cpuMs = parseCpuMs(match[4]);
    if (cpuMs === null) continue;
    const current = Number(match[1]);
    const parent = Number(match[2]);
    table.set(current, { ppid: parent, rssBytes: Number(match[3]) * 1024, cpuMs });
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(current);
  }
  if (!table.has(pid)) return { ok: true, found: false };
  const queue = [pid];
  const cpuByPid = new Map();
  let rssBytes = 0;
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    const entry = table.get(current);
    if (!entry) continue;
    rssBytes += entry.rssBytes;
    cpuByPid.set(current, entry.cpuMs);
    for (const child of children.get(current) ?? []) queue.push(child);
  }
  return { ok: true, found: true, rssBytes, cpuByPid };
}

/**
 * Sample the host and the process tree of `pid` every second while a phase
 * runs. A failed sample only marks the summary incomplete; it never throws.
 */
export function createSampler(pid) {
  if (!samplingEnabled()) return { finish: () => emptyMeasurement(false) };

  const maxCpuByPid = new Map();
  const intervals = [];
  let workerTotal = 0;
  /** @type {number | null} */
  let previousAt = null;
  let samples = 0;
  let processSeen = false;
  let incomplete = false;
  /** @type {number | null} */
  let peakRssBytes = null;
  /** @type {number | null} */
  let hostCpuMs = null;
  let hostElapsedMs = 0;
  /** @type {number | null} */
  let hostMemoryUsedPercent = null;

  const observeHostMemory = (host) => {
    if (typeof host.usedPercent !== "number") return;
    hostMemoryUsedPercent =
      hostMemoryUsedPercent === null
        ? host.usedPercent
        : Math.max(hostMemoryUsedPercent, host.usedPercent);
  };

  const observeTree = (tree) => {
    if (!tree.ok || !tree.found) {
      incomplete = true;
      return;
    }
    const at = performance.now();
    const before = workerTotal;
    samples++;
    processSeen = true;
    peakRssBytes = Math.max(peakRssBytes ?? 0, tree.rssBytes);
    for (const [current, cpuMs] of tree.cpuByPid) {
      const previous = /** @type {number | undefined} */ (maxCpuByPid.get(current));
      const delta = Math.max(0, cpuMs - (previous ?? 0));
      workerTotal += delta;
      maxCpuByPid.set(current, (previous ?? 0) + delta);
    }
    // Admission establishes a baseline. Exited children keep their last observed CPU time.
    if (previousAt !== null && at > previousAt) {
      intervals.push((workerTotal - before) / (at - previousAt));
    }
    previousAt = at;
  };

  let lastHost;
  try {
    lastHost = hostSnapshot();
    observeHostMemory(lastHost);
    observeTree(processTree(pid));
  } catch {
    incomplete = true;
    lastHost = { busyMs: 0, totalMs: 0, cpus: 0, usedPercent: null, at: performance.now() };
  }

  const timer = setInterval(() => {
    try {
      const host = hostSnapshot();
      const deltaMs = host.at - lastHost.at;
      const busyDelta = host.busyMs - lastHost.busyMs;
      const totalDelta = host.totalMs - lastHost.totalMs;
      if (deltaMs > 0 && totalDelta > 0 && busyDelta >= 0 && host.cpus > 0) {
        hostCpuMs = (hostCpuMs ?? 0) + busyDelta;
        hostElapsedMs += deltaMs;
      } else {
        incomplete = true;
      }
      lastHost = host;
      observeHostMemory(host);
      observeTree(processTree(pid));
    } catch {
      // Monitoring is best effort and must never fail the check it observes.
      incomplete = true;
    }
  }, SAMPLE_INTERVAL_MS);
  timer.unref?.();

  return {
    finish(executionMs) {
      clearInterval(timer);
      const expected = Math.floor(executionMs / SAMPLE_INTERVAL_MS);
      // Without a periodic sample there is only admission data, not a measurement.
      if (samples < 2 || samples < expected + 1 || hostCpuMs === null) incomplete = true;
      intervals.sort((a, b) => a - b);
      return {
        sampling: true,
        samples,
        incomplete,
        hostCpuMs,
        workerCpuMs: processSeen ? workerTotal : null,
        p90Cores: intervals[Math.ceil(intervals.length * 0.9) - 1] ?? null,
        peakCores: intervals.at(-1) ?? null,
        peakRssBytes,
        hostCpuPercent:
          hostCpuMs !== null && hostElapsedMs > 0 && lastHost.cpus > 0
            ? (hostCpuMs / (hostElapsedMs * lastHost.cpus)) * 100
            : null,
        hostMemoryUsedPercent,
      };
    },
  };
}
