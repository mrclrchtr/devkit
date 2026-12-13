/**
 * Wait for a GitHub Actions workflow run and print its result in one line.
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
import { currentRepository, ghJson, sleep, TRANSIENT } from "./gh.mjs";
import { printRunFailures } from "./run-failures.mjs";

export const USAGE =
  "Usage: devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>] [--json]";

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        commit: { type: "string" },
        json: { type: "boolean" },
        workflow: { type: "string" },
        interval: { type: "string", default: "30" },
        timeout: { type: "string", default: "30" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const { values, positionals } = parsed;
  const [runId] = positionals;
  const valid =
    positionals.length <= 1 &&
    (runId === undefined || /^\d+$/.test(runId)) &&
    (runId === undefined || (values.commit === undefined && values.workflow === undefined)) &&
    /^\d+$/.test(values.interval) &&
    /^\d+$/.test(values.timeout);
  if (!valid) throw new Error(USAGE);
  return {
    runId,
    commit: values.commit ?? "HEAD",
    workflow: values.workflow ?? "ci.yml",
    interval: Number(values.interval),
    timeout: Number(values.timeout),
    json: values.json,
  };
}

/** The full SHA of `ref`, which the run search needs. */
function commitSha(ref) {
  const result = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (result.status !== 0) {
    git(["rev-parse", "--git-dir"]); // names a missing repository before the unknown commit
    throw new Error(`Unknown commit: ${ref}; pass a commit of this repository with --commit.`);
  }
  return result.stdout.trim();
}

/** `{ answer }` with the JSON of a GitHub REST GET, or `{ failure }` when GitHub fails transiently. */
function poll(path) {
  try {
    return { answer: ghJson(["api", path], { retries: 1 }) };
  } catch (error) {
    if (TRANSIENT.test(error.message)) return { failure: error.message };
    throw error;
  }
}

export function runWatch(argv, log = console.log) {
  const options = parse(argv);
  const repo = currentRepository();
  const sha = options.runId ? undefined : commitSha(options.commit);
  // Only the search by commit finds no run; a run ID names one.
  const shortSha = sha?.slice(0, 9);
  const deadline = Date.now() + options.timeout * 60_000;
  // The newest run, because a retry by workflow_dispatch runs the same commit again.
  const search = `repos/${repo}/actions/workflows/${encodeURIComponent(options.workflow)}/runs?head_sha=${sha}&per_page=1`;
  let run;
  for (;;) {
    const id = run?.id ?? options.runId;
    const { answer, failure } = poll(id ? `repos/${repo}/actions/runs/${id}` : search);
    if (answer) run = answer.workflow_runs ? answer.workflow_runs[0] : answer;
    if (run?.status === "completed") break;
    if (Date.now() >= deadline) {
      if (!run && failure) {
        const subject = sha ? `the ${options.workflow} run of ${shortSha}` : `run ${id}`;
        throw new Error(
          `GitHub did not answer for ${subject} within ${options.timeout} min; run the watch again later.\n${failure}`,
        );
      }
      if (!run) {
        throw new Error(
          `No ${options.workflow} run for ${shortSha} after ${options.timeout} min; is the commit pushed?`,
        );
      }
      break;
    }
    sleep(options.interval);
  }
  const completed = run.status === "completed";
  if (options.json) {
    const { id, status, conclusion, html_url: url, run_attempt: attempt } = run;
    log(JSON.stringify({ id, status, conclusion, url, attempt }));
  } else {
    log(`${completed ? run.conclusion : "running"} ${run.html_url}`);
  }
  if (!completed) {
    process.exitCode = 2;
  } else if (run.conclusion !== "success") {
    process.exitCode = 1;
    if (!options.json) printRunFailures(repo, run, run.run_attempt, log);
  }
}
