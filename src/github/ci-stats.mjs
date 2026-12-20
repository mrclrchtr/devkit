import { parseArgs } from "node:util";

import { currentRepository, ghJson } from "./gh.mjs";

function options(args) {
  const { values } = parseArgs({
    args,
    options: {
      workflow: { type: "string" },
      limit: { type: "string", default: "20" },
      run: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (!values.workflow || !/^(?:[1-9]\d*|[^/\\]+\.ya?ml)$/.test(values.workflow)) {
    const problem =
      values.workflow === undefined
        ? "Missing --workflow"
        : `Invalid --workflow ${JSON.stringify(values.workflow)}`;
    throw new Error(`${problem}; supply a .yml or .yaml file name or numeric workflow ID.`);
  }
  if (!/^(?:[1-9]\d?|100)$/.test(values.limit))
    throw new Error(`Invalid --limit ${JSON.stringify(values.limit)}; use 1 through 100.`);
  if (values.run !== undefined && !/^[1-9]\d*$/.test(values.run)) {
    throw new Error(
      `Invalid --run ${JSON.stringify(values.run)}; supply a positive numeric run ID.`,
    );
  }
  return { ...values, workflow: values.workflow };
}

function seconds(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  return ms >= 0 ? ms / 1000 : null;
}

function loadRun(base, run) {
  const path = `${base}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  const jobs = ghJson(["api", path, "--paginate", "--slurp"]).flatMap((page) => page.jobs);
  const observations = [];
  let runnerSeconds = 0;
  let missingJobs = 0;
  for (const job of jobs) {
    const labels = [...job.labels].sort();
    const group = { runner: labels.length ? labels : null, job: job.name };
    const duration = seconds(job.started_at, job.completed_at);
    if (job.conclusion !== "skipped") {
      if (duration === null) missingJobs++;
      else runnerSeconds += duration;
    }
    observations.push({ ...group, step: null, outcome: job.conclusion, seconds: duration });
    // Repeated step names are distinct, but inserting an unrelated step should not split history.
    const occurrences = new Map();
    for (const step of job.steps ?? []) {
      const occurrence = (occurrences.get(step.name) ?? 0) + 1;
      occurrences.set(step.name, occurrence);
      observations.push({
        ...group,
        step: step.name,
        occurrence,
        outcome: step.conclusion,
        seconds: seconds(step.started_at, step.completed_at),
      });
    }
  }
  const summary = {
    id: run.id,
    attempt: run.run_attempt,
    outcome: run.conclusion,
    elapsedSeconds: seconds(run.run_started_at, run.updated_at),
    runnerMinutes: jobs.length && !missingJobs ? runnerSeconds / 60 : null,
    missingJobs,
  };
  return { summary, observations };
}

function key({ runner, job, step, occurrence }) {
  return JSON.stringify([runner, job, step, occurrence]);
}

function summarize(rows) {
  const { runner, job, step } = rows[0];
  const times = [];
  const outcomes = {};
  let missingTimes = 0;
  for (const row of rows) {
    const outcome = row.outcome ?? "unknown";
    if (outcome !== "success") outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    else if (row.seconds === null) missingTimes++;
    else times.push(row.seconds);
  }
  times.sort((a, b) => a - b);
  const n = times.length;
  return {
    runner,
    job,
    step,
    occurrence: rows[0].occurrence,
    n,
    missingTimes,
    outcomes,
    median: n ? (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2 : null,
    p95: times[Math.ceil(n * 0.95) - 1] ?? null,
    max: times.at(-1) ?? null,
  };
}

function report(workflow, limit, history, target) {
  const groups = Map.groupBy(
    history.flatMap((run) => run.observations),
    key,
  );
  const baseline = Array.from(groups.values(), summarize);
  const byGroup = new Map(baseline.map((row) => [key(row), row]));
  const comparison = target?.observations
    .map((row) => {
      const stats = byGroup.get(key(row));
      const median = stats?.median ?? null;
      const delta =
        median === null || row.seconds === null || row.outcome === "skipped"
          ? null
          : row.seconds - median;
      return { ...row, n: stats?.n ?? 0, median, delta };
    })
    .sort((a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity));
  return {
    workflow,
    limit: Number(limit),
    configuredTimeoutMinutes: null,
    history: history.map((run) => run.summary),
    baseline,
    target: target ? { ...target.summary, comparison } : null,
  };
}

const duration = (value) => (value === null ? "unknown" : `${value}s`);
const label = (row) =>
  `[${row.runner?.join(", ") ?? "unknown"}] ${row.job}${row.step === null ? "" : ` / ${row.step}`}${row.occurrence > 1 ? ` #${row.occurrence}` : ""}`;

function runLine(run) {
  const minutes = run.runnerMinutes?.toFixed(2) ?? "unknown";
  return `#${run.id} attempt ${run.attempt} ${run.outcome}: elapsed ${duration(run.elapsedSeconds)}, runner-minutes ${minutes}${run.missingJobs ? ` (${run.missingJobs} missing job times)` : ""}`;
}

function print({ workflow, limit, history, baseline, target }) {
  console.log(
    `${workflow}: ${history.length} historical runs (limit ${limit}). Configured timeouts: unknown.`,
  );
  console.log("Runner-minutes sum job times, not charges. With n < 20, p95 equals max.");
  if (target) {
    console.log(`\nSelected ${runLine(target)}`);
    for (const row of target.comparison) {
      console.log(
        `${label(row)}: ${row.outcome} ${duration(row.seconds)}, median ${duration(row.median)} (n=${row.n}), delta ${duration(row.delta)}`,
      );
    }
  }
  console.log("\nHistory:");
  for (const run of history) console.log(runLine(run));
  if (!baseline.length) console.log("No historical job observations.");
  for (const row of baseline) {
    const counts = Object.entries(row.outcomes).map(([outcome, count]) => `${outcome}=${count}`);
    if (row.missingTimes) counts.push(`missing times=${row.missingTimes}`);
    console.log(
      `${label(row)}: n=${row.n}, median ${duration(row.median)}, p95 ${duration(row.p95)}, max ${duration(row.max)} ${counts.join(" ")}`.trimEnd(),
    );
  }
}

export function ciStats(args) {
  const { workflow, limit, run, json } = options(args);
  const base = `repos/${currentRepository()}/actions`;
  const target = run ? ghJson(["api", `${base}/runs/${run}`]) : null;
  if (target && target.status !== "completed") throw new Error(`Wait for run ${run} to complete.`);
  if (
    target &&
    String(target.workflow_id) !== workflow &&
    target.path !== `.github/workflows/${workflow}`
  ) {
    throw new Error(`Run ${run} belongs to ${target.path}; check --workflow.`);
  }
  const id = target?.workflow_id ?? encodeURIComponent(workflow);
  const query = new URLSearchParams({
    status: "completed",
    per_page: limit,
    exclude_pull_requests: "true",
  });
  if (target) query.set("created", `<${target.created_at}`);
  const { workflow_runs } = ghJson(["api", `${base}/workflows/${id}/runs?${query}`]);
  // An older run can have been rerun after the selected run.
  const history = workflow_runs.filter(
    (item) =>
      !target ||
      (item.id !== target.id &&
        (item.run_attempt === 1 || item.run_started_at < target.created_at)),
  );
  const result = report(
    workflow,
    limit,
    history.map((item) => loadRun(base, item)),
    target && loadRun(base, target),
  );
  if (json) console.log(JSON.stringify(result));
  else print(result);
}
