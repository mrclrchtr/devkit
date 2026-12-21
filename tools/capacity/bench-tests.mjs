import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../../src/config.mjs";
import { git } from "../../src/git.mjs";
import { experiment } from "./experiment.mjs";

const cwd = resolve(import.meta.dirname, "../..");
const { values, positionals: files } = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    workers: { type: "string", default: "1,2,3" },
    count: { type: "boolean" },
  },
  allowPositionals: true,
});
const rounds = Number(values.rounds);
const workers = values.workers.split(",").map(Number);
if (
  ![rounds, ...workers].every((n) => Number.isSafeInteger(n) && n > 0) ||
  new Set(workers).size !== workers.length ||
  files.some((file) => !/^test\/[\w-]+\.test\.mjs$/.test(file) || !existsSync(join(cwd, file)))
)
  throw new Error(
    "Usage: mise run bench-tests -- [--rounds N] [--workers 1,2,3] [--count] [test/name.test.mjs ...]",
  );

const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
function revision() {
  if (git(["status", "--porcelain"], { cwd, env }))
    throw new Error("Dirty Devkit checkout. Commit or set aside changes before benchmarking.");
  return git(["rev-parse", "HEAD"], { cwd, env });
}

// Keep process instrumentation out of normal timings. Node children frequently
// bypass PATH via process.execPath, so a second shell shim would miss them.
function counters(dir) {
  const gitPath = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\nprintf x >> "${dir}/git.calls"\nexec "$BENCH_GIT" "$@"\n`,
    { mode: 0o700 },
  );
  const preload = join(dir, "count.mjs");
  writeFileSync(
    preload,
    `import { appendFileSync } from 'node:fs'; import { isMainThread } from 'node:worker_threads'; if (isMainThread) appendFileSync('${dir}/node.calls', 'x');`,
  );
  for (const name of ["git", "node"]) writeFileSync(join(dir, `${name}.calls`), "");
  return [
    "env",
    `BENCH_GIT=${gitPath}`,
    `PATH=${dir}:${process.env.PATH}`,
    `NODE_OPTIONS=${process.env.NODE_OPTIONS ?? ""} --import=${preload}`,
  ];
}

async function measure(start, root, project, cpu, args) {
  const dir = mkdtempSync(join(root, `${project}-`));
  const timing = join(dir, "time");
  // Route the suite's stderr back to the terminal, leaving only time's POSIX
  // report in the file. Unlike CPU sampling this includes short-lived children.
  const command = [
    "sh",
    "-c",
    `exec 3>&2; exec /usr/bin/time -p sh -c 'exec "$@" 2>&3 3>&-' suite "$@" 2>"${timing}"`,
    "measure",
    ...(values.count ? counters(dir) : []),
    ...args,
    ...files,
  ];
  const job = start({ project, cpu, cwd, command });
  const { code, signal, end } = await job.done;
  const [profile] = job.stats().profiles;
  if (profile?.outcomes.cancelled)
    throw new Error("Capacity experiment interrupted. No comparison produced.");
  if (code !== 0)
    throw new Error(
      `${project} failed (${signal ?? code}). Check the test output and /usr/bin/time before retrying.`,
    );
  const times = readFileSync(timing, "utf8").match(/user\s+([\d.,]+)\s+sys\s+([\d.,]+)/);
  if (profile?.outcomes.passed !== 1 || !times)
    throw new Error(`Missing ${project} measurements. Check capacity stats and /usr/bin/time -p.`);
  const cpuSeconds = Number(times[1].replace(",", ".")) + Number(times[2].replace(",", "."));
  const metrics = {
    waitMs: profile.timingMs.wait.median,
    executionMs: profile.timingMs.execution.median,
    cpuMs: Math.round(cpuSeconds * 1000),
    peakRssBytes: profile.measurements.peakRssBytes.median,
  };
  if (values.count) {
    metrics.gitCalls = statSync(join(dir, "git.calls")).size;
    metrics.nodeStarts = statSync(join(dir, "node.calls")).size;
  }
  return { end, metrics };
}

function median(rows) {
  return Object.fromEntries(
    Object.keys(rows[0]).map((key) => {
      const sorted = rows.map((row) => row[key]).sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return [
        key,
        sorted.every(Number.isFinite)
          ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
          : null,
      ];
    }),
  );
}

const head = revision();
const { phases } = loadConfig(cwd).capacity;
const nodeCpu = phases.test.cpu;
const bunCpu = phases["test-bun"].cpu;
const budget = nodeCpu + bunCpu;
const results = new Map(workers.map((n) => [n, []]));
console.log({
  head,
  node: process.version,
  bun: execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(),
  nodeCpu,
  bunCpu,
  rounds,
  workers,
  files,
  instrumented: !!values.count,
});
await experiment(budget, async ({ start, root }) => {
  for (let round = 1; round <= rounds; round++) {
    for (const n of round % 2 ? workers : workers.toReversed()) {
      const begin = performance.now();
      const [node, bun] = await Promise.all([
        measure(start, root, "node", nodeCpu, [process.execPath, "--test"]),
        measure(start, root, "bun", bunCpu, [
          "bun",
          "test",
          ...(n === 1 ? [] : [`--parallel=${n}`]),
        ]),
      ]);
      if (revision() !== head)
        throw new Error("Devkit revision changed. Repeat on a stable checkout.");
      const elapsedMs = Math.round(Math.max(node.end, bun.end) - begin);
      const result = { elapsedMs, node: node.metrics, bun: bun.metrics };
      results.get(n).push(result);
      console.log(JSON.stringify({ round, workers: n, ...result }));
    }
  }
});
for (const [n, rows] of results) {
  console.log(
    JSON.stringify({
      workers: n,
      median: {
        ...median(rows.map(({ elapsedMs }) => ({ elapsedMs }))),
        node: median(rows.map((row) => row.node)),
        bun: median(rows.map((row) => row.bun)),
      },
    }),
  );
}
