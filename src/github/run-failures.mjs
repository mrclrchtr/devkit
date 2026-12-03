/**
 * Print the Run Failures of a GitHub Actions workflow run: the failure excerpts
 * of its failed jobs. Without a run ID it takes the newest failed run of the
 * current HEAD commit.
 *
 * `gh run view --log-failed` streams the whole run log and often aborts with a
 * stream error; `gh api .../logs` refuses ANSI output without
 * `--allow-escape-sequences`. This command reads one job log at a time through
 * the API, retries transient GitHub errors, strips timestamps and ANSI codes,
 * and prints the Vitest failure section or the lines around each error marker.
 */
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

import { git } from "../git.mjs";

export const USAGE = "Usage: devkit github run failures [<run-id>] [--attempt <n>]";

const MAX_EXCERPT_LINES = 150;
const ERROR_MARKER = /##\[error\]|AssertionError|^\s*FAIL\s|^\s*×|Error: |^npm error code /;

function gh(args, { retries = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("gh", args, {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const detail = String(error.stderr || error.message);
      const transient = /HTTP 5\d\d|stream error|timeout|ECONNRESET/i.test(detail);
      if (!transient || attempt >= retries) {
        throw new Error(`gh ${args.join(" ")}: ${detail.trim()}`, { cause: error });
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 5000);
    }
  }
}

const ghJson = (args) => JSON.parse(gh(args));

/** Log lines without ANSI codes, timestamps, and trailing whitespace. */
export function clean(log) {
  return log
    .replaceAll(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g"), "")
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").trimEnd());
}

/** Vitest's failure section when present; otherwise context windows around error markers. */
export function excerpt(lines) {
  const start = lines.findIndex((line) => /⎯+ Failed Tests? \d+ ⎯+/.test(line));
  if (start >= 0) {
    const summary = lines.findIndex((line, index) => index > start && /^\s*Tests\s+\d/.test(line));
    return lines.slice(start, summary >= 0 ? summary + 1 : undefined);
  }
  const keep = new Set();
  lines.forEach((line, index) => {
    if (!ERROR_MARKER.test(line)) return;
    for (let i = Math.max(0, index - 5); i <= Math.min(lines.length - 1, index + 10); i++) {
      keep.add(i);
    }
  });
  const result = [];
  let previous = -2;
  for (const index of [...keep].sort((a, b) => a - b)) {
    if (index !== previous + 1 && result.length > 0) result.push("…");
    result.push(lines[index]);
    previous = index;
  }
  return result;
}

/** The newest failed run of `gh run list --json databaseId,conclusion,createdAt`, or null. */
export function newestFailedRun(runs) {
  return (
    runs
      .filter((run) => run.conclusion === "failure")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { attempt: { type: "string" } },
      allowPositionals: true,
    });
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const { values, positionals } = parsed;
  const valid =
    positionals.length <= 1 &&
    positionals.every((id) => /^\d+$/.test(id)) &&
    (values.attempt === undefined || /^[1-9]\d*$/.test(values.attempt));
  if (!valid) throw new Error(USAGE);
  return { runId: positionals[0], attempt: values.attempt };
}

/** The newest failed run of HEAD; null after reporting that none failed. */
function headRunId(log) {
  const sha = git(["rev-parse", "HEAD"]);
  const runs = ghJson([
    "run",
    "list",
    "--commit",
    sha,
    "--limit",
    "50",
    "--json",
    "databaseId,conclusion,status,workflowName,createdAt",
  ]);
  if (runs.length === 0) {
    throw new Error(`No workflow run for HEAD (${sha.slice(0, 9)}); is the commit pushed?`);
  }
  const failed = newestFailedRun(runs);
  if (failed) return String(failed.databaseId);
  log(`No failed run for HEAD (${sha.slice(0, 9)}):`);
  for (const run of runs) {
    log(`  ${run.workflowName}: ${run.status} ${run.conclusion ?? ""}`.trimEnd());
  }
  return null;
}

function printJob(repo, job, log) {
  const steps = (job.steps ?? [])
    .filter((step) => step.conclusion === "failure")
    .map((step) => step.name);
  log(`\n## ${job.name} (job ${job.id})`);
  if (steps.length > 0) log(`Failed steps: ${steps.join("; ")}`);
  let jobLog;
  try {
    jobLog = gh(["api", "--allow-escape-sequences", `repos/${repo}/actions/jobs/${job.id}/logs`]);
  } catch (error) {
    log(`Log unavailable: ${error.message}`);
    return;
  }
  const lines = excerpt(clean(jobLog));
  if (lines.length === 0) {
    log("No error markers found; inspect the failed steps above.");
    return;
  }
  log(lines.slice(0, MAX_EXCERPT_LINES).join("\n"));
  if (lines.length > MAX_EXCERPT_LINES) {
    log(`… ${lines.length - MAX_EXCERPT_LINES} more lines omitted`);
  }
}

export function runFailures(argv, log = console.log) {
  const options = parse(argv);
  const runId = options.runId ?? headRunId(log);
  if (!runId) return;
  const repo =
    process.env.GITHUB_REPOSITORY ||
    gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();
  const run = ghJson(["api", `repos/${repo}/actions/runs/${runId}`]);
  const attempt = options.attempt ?? run.run_attempt;
  log(`Run ${runId} attempt ${attempt}: ${run.status} ${run.conclusion ?? ""} (${run.html_url})`);
  const { jobs } = ghJson([
    "api",
    `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
  ]);
  const failed = jobs.filter((job) => job.conclusion === "failure");
  if (failed.length === 0) {
    log("No failed jobs.");
    return;
  }
  for (const job of failed) printJob(repo, job, log);
}
