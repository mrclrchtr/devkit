import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { availableParallelism, homedir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";

import { isCapacityName } from "../../src/config.mjs";
import { experiment } from "./experiment.mjs";

const positive = (n) => Number.isSafeInteger(n) && n > 0;
const pair = (values) => Array.isArray(values) && values.length === 2;
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
const output = (program, args, cwd) =>
  execFileSync(program, args, { cwd, env, encoding: "utf8", timeout: 10000 }).trim();
function revision(cwd) {
  if (output("git", ["status", "--porcelain"], cwd)) return null;
  return output("git", ["rev-parse", "HEAD"], cwd);
}

function scenario(file) {
  const source = readFileSync(file);
  const { jobs, profiles, budget, rounds } = JSON.parse(source.toString());
  if (
    !positive(budget) ||
    !positive(rounds) ||
    !pair(jobs) ||
    !Array.isArray(profiles) ||
    !profiles.length ||
    !profiles.every((weights) => pair(weights) && weights.every(positive))
  )
    throw new Error("Expected positive budget, rounds and two weights per profile for two jobs.");
  for (const job of jobs) {
    if (
      !isCapacityName(job.project) ||
      !positive(job.workers) ||
      !Array.isArray(job.command) ||
      !job.command[0] ||
      !job.command.every((arg) => typeof arg === "string") ||
      !job.cwd
    )
      throw new Error("Each job needs project, workers, cwd and a command argument array.");
    job.cwd = realpathSync(resolve(dirname(file), job.cwd));
    job.head = revision(job.cwd);
    if (!job.head)
      throw new Error("Benchmark requires clean job checkouts. Check git status and retry.");
  }
  if (
    jobs[0].project === jobs[1].project ||
    output("git", ["rev-parse", "--show-toplevel"], jobs[0].cwd) ===
      output("git", ["rev-parse", "--show-toplevel"], jobs[1].cwd)
  )
    throw new Error("Use different job names and separate worktrees.");
  return {
    jobs,
    profiles,
    budget,
    rounds,
    scenarioHash: createHash("sha256").update(source).digest("hex"),
  };
}

async function measure(start, jobs, weights, first) {
  const begin = performance.now();
  const launch = (i) => start({ ...jobs[i], cpu: weights[i] });
  const a = launch(first);
  // Start the competing request as soon as the first has been admitted.
  // Do not mistake process launch order for reservation order.
  if (!(await a.waitForStart()))
    throw new Error("First job failed before admission. Check the command and supervisor.");
  const b = launch(1 - first);
  const ends = await Promise.all([a.done, b.done]);
  const results = [a, b].map((job, i) => {
    const { code, signal, end } = ends[i];
    const { profiles } = job.stats();
    const index = i === 0 ? first : 1 - first;
    const { project, workers, head } = jobs[index];
    return {
      project,
      workers,
      cpu: weights[index],
      head,
      code,
      signal,
      endMs: Math.round(end - begin),
      stats: profiles[0] ?? null,
    };
  });
  const times = results.map((result) => result.endMs);
  return { weights, firstMs: Math.min(...times), lastMs: Math.max(...times), results };
}

const file = process.argv[2];
if (!file || process.argv.length !== 3)
  throw new Error("Usage: mise run bench-capacity -- <scenario.json>");
const { jobs, profiles, budget, rounds, scenarioHash } = scenario(file);
const pitchforkPath = output("which", ["pitchfork"], process.cwd());
const metadata = {
  pitchforkSha256: createHash("sha256").update(readFileSync(pitchforkPath)).digest("hex"),
  scenarioHash,
  budget,
  node: process.version,
  pitchfork: output("pitchfork", ["--version"], process.cwd()),
  devkit: output("git", ["rev-parse", "HEAD"], import.meta.dirname),
  platform: process.platform,
  arch: process.arch,
  parallelism: availableParallelism(),
  memory: totalmem(),
};
const directory = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
  "devkit",
  "benchmarks",
);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const report = join(directory, `capacity-${randomUUID()}.jsonl`);
console.log("Results:", report);
await experiment(budget, async ({ start }) => {
  for (let round = 1; round <= rounds; round++) {
    for (const weights of round % 2 ? profiles : profiles.toReversed()) {
      for (const first of round % 2 ? [0, 1] : [1, 0]) {
        const at = new Date().toISOString();
        const trial = await measure(start, jobs, weights, first);
        const stable = jobs.every((job) => revision(job.cwd) === job.head);
        appendFileSync(
          report,
          JSON.stringify({ ...metadata, at, round, stable, ...trial }) + "\n",
          { mode: 0o600 },
        );
        console.log(
          `Round ${round}, ${weights.join("+")}, ${jobs[first].project} first: first ${trial.firstMs} ms, last ${trial.lastMs} ms`,
        );
        if (!stable || trial.results.some((r) => r.code !== 0 || r.stats?.outcomes.passed !== 1))
          throw new Error(
            "Unstable revision, failed job or missing measurement. Inspect the report before retrying.",
          );
      }
    }
  }
});
