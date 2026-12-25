import { parseArgs, stripVTControlCharacters } from "node:util";

import { attemptJobs, seconds } from "./ci-jobs.mjs";
import { gh, ghJson } from "./gh.mjs";
import { analyzeHk } from "./hk-log.mjs";

const host = ["--hostname", "github.com"];

function optionsForInspect(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { compare: { type: "string" }, step: { type: "string" }, json: { type: "boolean" } },
  });
  const match =
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/([1-9]\d*)(?:\/attempts\/([1-9]\d*))?\/job\/([1-9]\d*)\/?(?:[?#].*)?$/.exec(
      positionals[0],
    );
  if (positionals.length !== 1 || !match || /\/\.{1,2}$/.test(match[1])) {
    throw new Error("Supply one GitHub Actions job URL; see devkit ci inspect --help.");
  }
  for (const key of ["compare", "step"]) {
    const value = values[key];
    if (value === undefined || (key === "compare" && value === "previous-success")) continue;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(
        `Invalid --${key} ${JSON.stringify(value)}; use a positive integer${key === "compare" ? " or previous-success" : ""}.`,
      );
    }
  }
  const [, repo, run, attempt, id] = match;
  return { ...values, repo, run, attempt, id };
}

function httpDetail(error) {
  return /\(HTTP \d{3}\)/.exec(error.message)?.[0] ?? "(gh request failed)";
}

function resolveJob(base, { run, attempt, id }) {
  const job = ghJson(["api", `${base}/jobs/${id}`, ...host]);
  if (String(job.run_id) !== run || String(job.id) !== id)
    throw new Error(
      `Job ${job.id} belongs to run ${job.run_id}; check the run and job IDs in the URL.`,
    );
  if (job.run_attempt == null) {
    const latest = attempt ?? ghJson(["api", `${base}/runs/${run}`, ...host]).run_attempt;
    for (let n = Number(latest); Number.isSafeInteger(n) && n > 0; n--) {
      let jobs;
      try {
        jobs = attemptJobs(base, run, n, host);
      } catch (error) {
        throw new Error(
          `Cannot verify attempt ${n} for job ${id} ${httpDetail(error)}; check the URL and Actions read access.`,
          { cause: error },
        );
      }
      if (jobs.some((item) => item.id === job.id)) {
        job.run_attempt = n;
        break;
      }
      if (attempt) break;
    }
  }
  if (!job.run_attempt || (attempt && String(job.run_attempt) !== attempt)) {
    throw new Error(
      `Cannot verify attempt ${attempt ?? "number"} for job ${id}; copy the job link from GitHub Actions.`,
    );
  }
  return job;
}

function describe(job) {
  const occurrences = new Map();
  return {
    run: job.run_id,
    startedAt: job.started_at,
    attempt: job.run_attempt,
    id: job.id,
    name: job.name,
    branch: job.head_branch ?? null,
    sha: job.head_sha,
    runner: job.runner_name ?? null,
    labels: [...job.labels].sort(),
    status: job.status,
    outcome: job.conclusion,
    seconds: seconds(job.started_at, job.completed_at),
    steps:
      job.steps?.map((step) => {
        const occurrence = (occurrences.get(step.name) ?? 0) + 1;
        occurrences.set(step.name, occurrence);
        return {
          number: step.number,
          name: step.name,
          occurrence,
          status: step.status,
          outcome: step.conclusion,
          seconds:
            step.conclusion === "skipped" ? null : seconds(step.started_at, step.completed_at),
        };
      }) ?? null,
  };
}

function comparison(base, target, selection, notes) {
  function candidate(run, attempt) {
    const label = `Run ${run} attempt ${attempt}`;
    let jobs;
    try {
      jobs = attemptJobs(base, run, attempt, host);
    } catch (error) {
      notes.push(`${label}: jobs unavailable ${httpDetail(error)}.`);
      return null;
    }
    const matches = jobs.filter((job) => job.name === target.name);
    if (matches.length !== 1) {
      notes.push(`${label}: ${matches.length ? "ambiguous job name" : "job missing"}.`);
      return null;
    }
    const job = matches[0];
    if (job.run_attempt != null && job.run_attempt !== attempt) {
      notes.push(`${label}: job belongs to another attempt.`);
      return null;
    }
    if (selection === "previous-success" && job.conclusion === "success") {
      if (!job.completed_at || !target.startedAt) {
        notes.push(`${label}: cannot verify timing relative to target.`);
      } else if (job.completed_at > target.startedAt) {
        notes.push(`${label}: success completed after target started; excluded.`);
        return null;
      }
    }
    return describe({ ...job, run_attempt: attempt });
  }

  if (selection !== "previous-success") return candidate(target.run, Number(selection));
  function previous(run, from) {
    for (let n = from; n > 0; n--) {
      const job = candidate(run, n);
      if (job?.outcome === "success") return job;
    }
    return null;
  }
  const earlier = previous(target.run, target.attempt - 1);
  if (earlier) return earlier;
  if (!target.branch) {
    notes.push("Branch unknown; cannot search older runs.");
    return null;
  }
  let runs;
  try {
    const run = ghJson(["api", `${base}/runs/${target.run}`, ...host]);
    const query = new URLSearchParams({
      branch: target.branch,
      created: `<${run.created_at}`,
      per_page: "10",
    });
    runs = ghJson([
      "api",
      `${base}/workflows/${run.workflow_id}/runs?${query}`,
      ...host,
    ]).workflow_runs;
  } catch (error) {
    notes.push(`Workflow history unavailable ${httpDetail(error)}.`);
    return null;
  }
  for (const run of runs.slice(0, 10)) {
    const job = previous(run.id, run.run_attempt);
    if (job) return job;
  }
  notes.push(`No eligible successful job found in earlier attempts or ${runs.length} older runs.`);
  return null;
}

function evidence(base, target, number) {
  if (!target.steps?.some((step) => step.number === number))
    return {
      number,
      status:
        target.steps?.length && target.status === "completed"
          ? "step-missing"
          : "steps-unavailable",
    };
  let log;
  try {
    log = gh(
      [
        "api",
        `${base}/jobs/${target.id}/steps/${number}/logs`,
        ...host,
        "--allow-escape-sequences",
        "-H",
        "X-GitHub-Api-Version: 2026-03-10",
      ],
      { maxBuffer: 8 * 1024 * 1024, retries: 1 },
    );
  } catch (error) {
    if (error.cause?.code === "ENOBUFS") return { number, status: "truncated" };
    const http = /\(HTTP (\d{3})\)/.exec(error.message);
    return { number, status: "unavailable", httpStatus: http ? Number(http[1]) : null };
  }
  return { number, ...analyzeHk(log) };
}

function differences(target, baseline) {
  const remaining = [...(baseline.steps ?? [])];
  const steps = (target.steps ?? []).map((step) => {
    const index = remaining.findIndex(
      (other) => other.name === step.name && other.occurrence === step.occurrence,
    );
    const other = index < 0 ? null : remaining.splice(index, 1)[0];
    return {
      number: step.number,
      baselineNumber: other?.number ?? null,
      deltaSeconds:
        step.seconds == null || other?.seconds == null ? null : step.seconds - other.seconds,
    };
  });
  return {
    shaChanged: target.sha !== baseline.sha,
    labelsChanged: JSON.stringify(target.labels) !== JSON.stringify(baseline.labels),
    runnerChanged: target.runner && baseline.runner ? target.runner !== baseline.runner : null,
    steps,
    baselineOnly: remaining.map((step) => step.number),
  };
}

const duration = (value) => (value == null ? "unknown" : `${value}s`);

function summary(job) {
  return `Run ${job.run}, attempt ${job.attempt}, job ${job.id} ${job.name}: ${job.outcome ?? job.status} (${duration(job.seconds)})\n${job.branch ?? "unknown"} @ ${job.sha}, runner ${job.runner ?? "unknown"} [${job.labels.join(", ") || "unknown"}]`;
}

function print({ repo, target, baseline, diff, notes, log }) {
  const lines = [repo, summary(target)];
  if (baseline) {
    lines.push(`Compared with ${summary(baseline)}`);
    if (diff.shaChanged) lines.push("Revision changed.");
    if (diff.labelsChanged || diff.runnerChanged) lines.push("Runner changed.");
    if (diff.baselineOnly.length)
      lines.push(`Only in baseline: steps ${diff.baselineOnly.join(", ")}`);
    if (!baseline.steps) lines.push("Baseline steps unavailable.");
  }
  if (!target.steps) lines.push("Steps unavailable.");
  for (const [i, step] of (target.steps ?? []).entries()) {
    const change = diff?.steps[i];
    const other = baseline?.steps?.find((item) => item.number === change.baselineNumber);
    const comparisonText = other
      ? ` vs ${other.outcome ?? other.status} ${duration(other.seconds)}, delta ${duration(change.deltaSeconds)}`
      : baseline
        ? " (no matching step)"
        : "";
    lines.push(
      `${step.number}. ${step.name}: ${step.outcome ?? step.status} ${duration(step.seconds)}${comparisonText}`,
    );
  }
  if (log) {
    lines.push(
      `Step ${log.number} hk log: ${log.status}${log.httpStatus ? ` (HTTP ${log.httpStatus})` : ""}. Snapshot only; missing completions do not prove a hang.`,
    );
    const last = log.lastCompleted;
    if (last) lines.push(`Last observed completion: ${last.check} (${last.outcome})`);
    for (const entry of log.open ?? [])
      lines.push(
        `Start without observed completion: ${entry.check} x${entry.count}${entry.startedAt ? ` at ${entry.startedAt}` : ""}`,
      );
    if (log.omitted) lines.push(`${log.omitted} more checks omitted.`);
  }
  console.log(stripVTControlCharacters([...lines, ...notes].join("\n")));
}

export function ciInspect(args) {
  const options = optionsForInspect(args);
  const { repo, compare, step, json } = options;
  const base = `repos/${repo}/actions`;
  const target = describe(resolveJob(base, options));
  const notes = [];
  const baseline = compare ? comparison(base, target, compare, notes) : null;
  const diff = baseline ? differences(target, baseline) : null;
  const log = step ? evidence(base, target, Number(step)) : null;
  const report = { repo, target, baseline, diff, notes, log };
  if (json) console.log(JSON.stringify(report));
  else print(report);
}
