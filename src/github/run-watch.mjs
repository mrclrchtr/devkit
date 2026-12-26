/**
 * Wait for a GitHub Actions workflow run and optionally stream progress.
 *
 * `gh run watch --exit-status` redraws every job on each refresh and exits 1
 * when one of its own requests answers HTTP 5xx while the run goes on, so its
 * exit code does not tell a red run from a lost watch. This command reads only
 * the run's status, waits through transient GitHub errors until its deadline,
 * and keeps the outcomes apart: 0 for a green run, 1 for any other conclusion,
 * 2 when the run is still going at the deadline.
 */
import { parseArgs } from "node:util";

import { git, runGit } from "../git.mjs";
import { currentRepository, ghJson, retryDelay, sleep, TRANSIENT } from "./gh.mjs";
import { printRunFailures } from "./run-failures.mjs";

const SYNOPSIS =
  "Usage: devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>]";
export const USAGE = SYNOPSIS + " [--json | --jsonl]";

function parse(argv, jsonl) {
  // Existing refusals retain the original synopsis.
  const usage = jsonl ? USAGE : SYNOPSIS + " [--json]";
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        commit: { type: "string" },
        json: { type: "boolean" },
        jsonl: { type: "boolean" },
        workflow: { type: "string" },
        interval: { type: "string", default: "30" },
        timeout: { type: "string", default: "30" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw new Error(`${error.message}\n${usage}`, { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.json && values.jsonl) throw new Error("Choose either --json or --jsonl.");
  const [runId] = positionals;
  const valid =
    positionals.length <= 1 &&
    (runId === undefined || /^\d+$/.test(runId)) &&
    (runId === undefined || (values.commit === undefined && values.workflow === undefined)) &&
    /^\d+$/.test(values.interval) &&
    /^\d+$/.test(values.timeout);
  if (!valid) throw new Error(usage);
  return {
    runId,
    commit: values.commit ?? "HEAD",
    workflow: values.workflow ?? "ci.yml",
    interval: Number(values.interval),
    timeout: Number(values.timeout),
    json: values.json,
    jsonl: values.jsonl,
  };
}

/** The full SHA of `ref`, which the run search needs. */
function commitSha(ref) {
  const result = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (result.status !== 0) {
    git(["rev-parse", "--git-dir"]); // names a missing repository before the unknown commit
    throw watchError(
      "unknown-commit",
      `Unknown commit: ${ref}; pass a commit of this repository with --commit.`,
    );
  }
  return result.stdout.trim();
}

function transientFailure(error) {
  // gh can echo a URL containing "timeout", e.g. a workflow named timeout.yml.
  const detail = String(error.cause?.stderr ?? "").replace(/https?:\/\/[^\s"]+/g, "");
  if (!TRANSIENT.test(detail)) return;
  const http = /HTTP (\d{3})/.exec(detail);
  return { message: error.message, httpStatus: http ? Number(http[1]) : undefined };
}

/** `{ answer }` with the JSON of a GitHub REST GET, or `{ failure }` when GitHub fails transiently. */
function poll(path, { allowMissing = false } = {}) {
  try {
    return { answer: ghJson(["api", path], { retries: 1 }) };
  } catch (error) {
    if (allowMissing && /\(HTTP 404\)/.test(error.message)) return { answer: null };
    const failure = transientFailure(error);
    if (failure) return { failure };
    throw Object.assign(error, { watchCode: "github-error" });
  }
}

function watchError(watchCode, message) {
  return Object.assign(new Error(message), { watchCode });
}

function snapshot({ id, status, conclusion, html_url: url, run_attempt: attempt }) {
  return { id, status, conclusion, url, attempt };
}

// Let the pipe accept each line before sleep or gh blocks the event loop again.
function event(record) {
  const line = JSON.stringify({ v: 1, ...record }) + "\n";
  return new Promise((resolve, reject) => {
    process.stdout.once("error", reject);
    process.stdout.write(line, (error) => {
      if (error) return; // The stream emits error after the callback.
      process.stdout.off("error", reject);
      resolve(undefined);
    });
  });
}

function progress() {
  let lastRun;
  let lastFailure;
  return async (run, failure) => {
    if (failure) {
      const category = failure.httpStatus ?? "connection";
      if (lastFailure === category) return;
      lastFailure = category;
      await event({
        type: "warning",
        code: "github-transient",
        message: "GitHub temporarily unavailable. Retrying.",
        httpStatus: failure.httpStatus,
      });
      return;
    }
    lastFailure = undefined;
    if (!run) return;
    if (
      run.id === lastRun?.id &&
      run.status === lastRun?.status &&
      run.run_attempt === lastRun?.run_attempt
    )
      return;
    lastRun = run;
    await event({ type: "status", ...snapshot(run) });
  };
}

async function discoverRepository() {
  const report = progress();
  for (let attempt = 1; ; attempt++) {
    try {
      return currentRepository({ retries: 1 });
    } catch (error) {
      const delay = retryDelay(attempt);
      const failure = transientFailure(error);
      if (!delay || !failure) throw error;
      await report(undefined, failure);
      sleep(delay);
    }
  }
}

export async function runWatch(argv, log = console.log) {
  const separator = argv.indexOf("--");
  const flags = separator < 0 ? argv : argv.slice(0, separator);
  const jsonl = flags.includes("--jsonl");
  let code = "invalid-options";
  try {
    const options = parse(argv, jsonl);
    code = "repository-error";
    const repo = options.jsonl ? await discoverRepository() : currentRepository();
    const sha = options.runId ? undefined : commitSha(options.commit);
    code = "watch-failed";
    await watch(options, repo, sha, log);
  } catch (error) {
    if (!jsonl) throw error;
    process.exitCode = 1;
    if (process.stdout.destroyed) return;
    const reason = error.watchCode ?? code;
    const advice = {
      "repository-error": "Check the repository and gh authentication.",
      "github-error": "Check gh access and the run or workflow, then retry.",
      "invalid-options": "Check devkit github run watch --help.",
    };
    await event({
      type: "result",
      outcome: "watch-error",
      code: reason,
      message: [error.message, advice[reason]].filter(Boolean).join(" "),
    });
  }
}

async function watch(options, repo, sha, log) {
  const report = options.jsonl ? progress() : undefined;
  // Only the search by commit finds no run; a run ID names one.
  const shortSha = sha?.slice(0, 9);
  const deadline = Date.now() + options.timeout * 60_000;
  // The newest run, because a retry by workflow_dispatch runs the same commit again.
  const search = `repos/${repo}/actions/workflows/${encodeURIComponent(options.workflow)}/runs?head_sha=${sha}&per_page=1`;
  if (report && sha) await event({ type: "search", workflow: options.workflow, sha });
  let run;
  let refreshFailed;
  let commitConfirmed = false;
  for (;;) {
    const id = run?.id ?? options.runId;
    const { answer, failure } = poll(id ? `repos/${repo}/actions/runs/${id}` : search);
    if (answer) run = answer.workflow_runs ? answer.workflow_runs[0] : answer;
    if (run?.status === "completed") break;
    if (Date.now() >= deadline) {
      if (!run && failure) {
        const subject = sha ? `the ${options.workflow} run of ${shortSha}` : `run ${id}`;
        throw watchError(
          "github-unavailable",
          report
            ? `No run observed. The final request for ${subject} failed after ${options.timeout} min; run the watch again later.\n${failure.message.slice(-2048)}`
            : `GitHub did not answer for ${subject} within ${options.timeout} min; run the watch again later.\n${failure.message}`,
        );
      }
      if (!run) {
        throw watchError(
          "run-not-found",
          `No ${options.workflow} run for ${shortSha} after ${options.timeout} min; is the commit pushed?`,
        );
      }
      if (failure) refreshFailed = true;
      break;
    }
    let retryFailure = failure;
    // A pushed commit can be visible before Actions creates its run.
    if (!run && !failure && !commitConfirmed) {
      const commit = poll(`repos/${repo}/git/commits/${sha}`, { allowMissing: true });
      if (commit.answer === null) {
        throw watchError(
          "commit-not-found",
          `Commit ${shortSha} not found in ${repo}. Push it first or watch a pushed commit with --commit.`,
        );
      }
      commitConfirmed = !commit.failure;
      retryFailure = commit.failure;
    }
    if (report) await report(run, retryFailure);
    sleep(options.interval);
  }
  const completed = run.status === "completed";
  if (report) {
    if (!completed) await report(run);
    const outcome = !completed
      ? "timeout"
      : run.conclusion === "success"
        ? "success"
        : "unsuccessful";
    await event({ type: "result", outcome, ...snapshot(run), refreshFailed });
  } else if (options.json) {
    log(JSON.stringify(snapshot(run)));
  } else {
    log(`${completed ? run.conclusion : "running"} ${run.html_url}`);
  }
  if (!completed) {
    process.exitCode = 2;
  } else if (run.conclusion !== "success") {
    process.exitCode = 1;
    if (!options.json && !options.jsonl) printRunFailures(repo, run, run.run_attempt, log);
  }
}
