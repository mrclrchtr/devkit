import { execFileSync } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";

const runners = new Set(["jest", "vitest", "pytest", "mocha", "ava", "playwright", "cypress"]);

function readProcesses() {
  // This probe needs separate stderr and no land step's ten-second grace period.
  // ucomm excludes arguments and, unlike macOS comm, does not include paths.
  return execFileSync("ps", ["-A", "-o", "pcpu=", "-o", "ucomm="], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 500,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024,
  });
}

/** Group ps rows by executable name without echoing unrecognized fields. */
export function processSummary(output) {
  const groups = new Map();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d{1,8}(?:\.\d+)?)\s+([a-zA-Z0-9][a-zA-Z0-9_.+-]{0,31})\s*$/.exec(line);
    if (!match) continue;
    const [, cpu, name] = match;
    const group = groups.get(name) ?? { name, cpu: 0, count: 0 };
    group.cpu += Number(cpu);
    group.count++;
    groups.set(name, group);
  }
  // ps averages CPU over different intervals on Linux and macOS. Use it only to rank.
  const ranked = [...groups.values()].sort((a, b) => b.cpu - a.cpu);
  const format = (items) => items.map(({ name, count }) => `${name} ×${count}`).join(", ");
  const busy = ranked.filter(({ cpu }) => cpu > 0).slice(0, 5);
  const tests = ranked.filter(({ name }) => runners.has(name)).slice(0, 5);
  const lines = [];
  if (busy.length) lines.push(`Top CPU groups: ${format(busy)}`);
  if (tests.length) lines.push(`Test runner names: ${format(tests)}`);
  return lines;
}

/** Diagnostics must never replace a failed check or expose a tool's error output. */
export function hostSnapshot() {
  const lines = ["Host snapshot (context only, not proof of cause):"];
  try {
    lines.push(`Available parallelism: ${availableParallelism()}`);
    if (process.platform !== "win32") {
      const load = loadavg().map((value) => value.toFixed(1));
      lines.push(`Load average (1m/5m/15m): ${load.join(" / ")}`);
    }
    if (process.platform === "linux" || process.platform === "darwin") {
      lines.push(...processSummary(readProcesses()));
    }
  } catch {
    // Keep whatever was available before the failed probe.
  }
  return lines.length > 1 ? lines : [];
}
