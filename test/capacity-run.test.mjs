import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  bin,
  devkit,
  gitIn,
  isolatedEnv,
  temporaryDirectory,
  waitFor,
} from "./helpers.mjs";

const FAKE_PITCHFORK = `
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { constants } from "node:os";

const argv = process.argv.slice(2);
const log = process.env.FAKE_PITCHFORK_LOG;
const record = (entry) => { if (log) appendFileSync(log, JSON.stringify(entry) + "\\n"); };
const queueFile = process.env.FAKE_QUEUE_FILE;

if (argv[0] === "resources") {
  record({ cmd: "resources", args: argv });
  const queued = queueFile && existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : [];
  const granted = process.env.FAKE_GRANTED ? JSON.parse(process.env.FAKE_GRANTED) : [];
  process.stdout.write(JSON.stringify({
    budget: { cpu: 14, memory: null },
    used: { cpu: 0, memory: 0 },
    granted,
    queued,
  }));
  process.exit(0);
}
if (argv[0] !== "exec") {
  record({ cmd: "unknown", args: argv });
  process.exit(2);
}
record({ cmd: "exec", args: argv });
if (process.env.FAKE_LOST) process.exit(0);
const separator = argv.indexOf("--");
const command = argv.slice(separator + 1);
const index = argv.indexOf("--cpu");
const cpu = Number(index === -1 ? 0 : argv[index + 1]);
const release = process.env.FAKE_RELEASE_FILE;
let waiting = Boolean(release);
let child;
let queued = Boolean(release);

const cleanup = () => {
  if (queued && queueFile) rmSync(queueFile, { force: true });
  queued = false;
};

function start() {
  const [program, ...args] = command;
  child = spawn(program, args, { stdio: "inherit" });
  child.on("close", (code, signal) => {
    cleanup();
    process.exit(code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1));
  });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) {
  process.on(signal, () => {
    if (waiting) {
      cleanup();
      process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : signal === "SIGHUP" ? 129 : 131);
    }
    if (child) {
      try { child.kill(signal); } catch {}
    }
  });
}

if (release) {
  const entry = {
    holder: { Exec: { pid: process.pid, label: command.join(" ") } },
    request: { cpu, memory: 0 },
    since: Math.floor(Date.now() / 1000),
  };
  writeFileSync(queueFile, JSON.stringify([entry]));
  const timer = setInterval(() => {
    if (!existsSync(release)) return;
    clearInterval(timer);
    waiting = false;
    cleanup();
    start();
  }, 25);
} else {
  start();
}
`;

function fakePitchfork(root) {
  const path = join(root, "pitchfork");
  writeFileSync(path, `#!${process.execPath}\n${FAKE_PITCHFORK}`);
  chmodSync(path, 0o755);
  const log = join(root, "pitchfork.log");
  return { path, log };
}

function fixture() {
  const root = temporaryDirectory("devkit-capacity-run-");
  const home = join(root, "home");
  const state = join(root, "state");
  mkdirSync(home, { recursive: true });
  mkdirSync(state, { recursive: true });
  const env = { ...isolatedEnv(root), HOME: home, XDG_STATE_HOME: state };
  gitIn(root, env)("init", "-q");
  writeFileSync(
    join(root, "devkit.toml"),
    '[capacity]\nproject = "demo"\n[capacity.phases.app]\ncpu = 10\n',
  );
  const { log } = fakePitchfork(root);
  const defaults = {
    FAKE_PITCHFORK_LOG: log,
    FAKE_QUEUE_FILE: join(root, "queue.json"),
    DEVKIT_CAPACITY_PROGRESS_FILE: "",
  };
  return { root, env: { ...env, ...defaults }, log };
}

function writeScript(root, name, source) {
  const path = join(root, name);
  writeFileSync(path, source);
  return path;
}

function pitchforkCalls(log) {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function historyRecords(root) {
  const directory = join(root, "state", "devkit", "capacity");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) =>
      readFileSync(join(directory, name), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
}

async function latestRecord(root) {
  await waitFor(() => historyRecords(root).length > 0, "no capacity record was written");
  return historyRecords(root).at(-1);
}

it("withdraws an expired request without starting the program", () => {
  const { root, env } = fixture();
  const path = join(root, "land-metrics");
  writeFileSync(path, "");
  const clock = writeScript(
    root,
    "clock.mjs",
    `
    const schedule=globalThis.setTimeout;
    globalThis.setTimeout=(fn,ms,...args)=>schedule(fn,ms===600000?500:ms,...args);
  `,
  );
  const result = spawnSync(
    process.execPath,
    [
      process.versions.bun ? "--preload" : "--import",
      clock,
      bin,
      "capacity",
      "run",
      "app",
      "--",
      "touch",
      "ran",
    ],
    {
      cwd: root,
      env: {
        ...env,
        FAKE_RELEASE_FILE: join(root, "release"),
        DEVKIT_LAND_CAPACITY_FILE: path,
        DEVKIT_LAND_ACTIVE: "1",
        DEVKIT_LAND_ROUND: "2",
        DEVKIT_LAND_PHASE: "check",
      },
      encoding: "utf8",
      timeout: 6000,
    },
  );
  assertStatus(result, 1);
  assert.match(result.stderr, /ten minutes/);
  assert.equal(existsSync(join(root, "ran")), false);
  assert.equal(existsSync(env.FAKE_QUEUE_FILE), false);
  assert.equal(historyRecords(root)[0].outcome, "timeout");
  const [pending, withdrawn] = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(pending.waitMs, null);
  assert.equal(withdrawn.reservation, pending.reservation);
  assert.equal(withdrawn.round, 2);
  assert.ok(withdrawn.waitMs > 0);
});

it("samples a worker tree, keeps history private and excludes expired observations", () => {
  const { root, env } = fixture();
  const dir = join(root, "state", "devkit", "capacity");
  const sub = join(root, "sub");
  mkdirSync(sub);
  const old = join(dir, "2000-01-01.jsonl");
  const ps = join(root, "ps");
  writeFileSync(
    ps,
    `#!/bin/sh
while [ ! -s "$PID_FILE" ]; do sleep 0.01; done
pid=$(cat "$PID_FILE")
echo "$pid 1 10 0:00.50"
if [ -f "$PID_FILE.seen" ]; then
  echo "432100 $pid 90 00:01:02"
  touch "$PID_FILE.sampled"
else
  touch "$PID_FILE.seen"
fi
echo "123 1 987 01:00:00"
`,
  );
  chmodSync(ps, 0o755);
  const opts = {
    ...env,
    DEVKIT_LAND_ACTIVE: "1",
    DEVKIT_CAPACITY_SAMPLING: "on",
    PID_FILE: join(root, "pid"),
  };
  const result = devkit(
    sub,
    opts,
    "capacity",
    "run",
    "app",
    "--",
    "sh",
    "-c",
    // The periodic timer starts only after the admission sample completes.
    `echo "$PPID" > "$PID_FILE"
    remaining=100
    while [ ! -f "$PID_FILE.sampled" ]; do
      if [ "$remaining" -eq 0 ]; then echo "Timed out waiting for the worker sample" >&2; exit 1; fi
      sleep 0.05
      remaining=$((remaining - 1))
    done`,
  );
  assertStatus(result, 0);
  const row = historyRecords(root)[0];
  assert.equal(row.origin, "land");
  assert.equal(row.checkout, root.split("/").at(-1));
  assert.equal(row.measurement.peakRssBytes, 102400);
  assert.equal(row.measurement.workerCpuMs, 62500);
  // The new child contributes CPU time even though the parent counter is unchanged.
  assert.ok(row.measurement.p90Cores > 0);
  assert.equal(row.measurement.peakCores, row.measurement.p90Cores);
  assert.equal(statSync(dir).mode & 0o077, 0);
  assert.equal(statSync(join(dir, readdirSync(dir)[0])).mode & 0o077, 0);
  writeFileSync(old, "{}");
  const finished = Date.now() - 16 * 86400000;
  writeFileSync(
    join(dir, new Date(finished).toISOString().slice(0, 10) + ".jsonl"),
    JSON.stringify({ ...row, finished }),
  );
  assert.equal(JSON.parse(devkit(root, env, "capacity", "stats", "--json").stdout).records, 1);
  assert.equal(
    JSON.parse(devkit(root, env, "capacity", "stats", "--days", "20", "--json").stdout).records,
    2,
  );
  writeFileSync(ps, "#!/bin/sh\nexit 1\n");
  assertStatus(devkit(root, opts, "capacity", "run", "app", "--", "true"), 0);
  assert.equal(existsSync(old), false);
  const missing = historyRecords(root).at(-1).measurement;
  assert.equal(missing.incomplete, true);
  assert.equal(missing.peakRssBytes, null);
});

it("does not accept an exit without admission as a successful check", () => {
  const { root, env } = fixture();
  const result = devkit(
    root,
    { ...env, FAKE_LOST: "1" },
    "capacity",
    "run",
    "app",
    "--",
    "touch",
    "ran",
  );
  assertStatus(result, 1);
  assert.match(result.stderr, /without admission/);
  assert.equal(existsSync(join(root, "ran")), false);
});

it("runs the exact command privately and preserves stdio and exit status", () => {
  const { root, env, log } = fixture();
  const resultFile = join(root, "command-result.json");
  const script = writeScript(
    root,
    "command.mjs",
    `
      import { writeFileSync } from "node:fs";
      writeFileSync(process.env.RESULT_FILE, JSON.stringify({
        argv: process.argv.slice(2),
        active: process.env.DEVKIT_CAPACITY_ACTIVE,
        request: typeof process.env.DEVKIT_CAPACITY_REQUEST,
        worker: typeof process.env.DEVKIT_CAPACITY_WORKER,
      }));
      console.log("command stdout");
      console.error("command stderr");
    `,
  );
  const result = devkit(
    root,
    { ...env, RESULT_FILE: resultFile },
    "capacity",
    "run",
    "app",
    "--",
    process.execPath,
    script,
    "SECRET_ARGUMENT",
    "argument with space",
  );
  assertStatus(result, 0);
  assert.match(result.stdout, /command stdout/);
  assert.match(result.stderr, /command stderr/);
  const recorded = JSON.parse(readFileSync(resultFile, "utf8"));
  assert.deepEqual(recorded.argv, ["SECRET_ARGUMENT", "argument with space"]);
  assert.equal(recorded.active, "1");
  assert.equal(recorded.request, "undefined");
  assert.equal(recorded.worker, "undefined");

  const exec = pitchforkCalls(log).find((call) => call.cmd === "exec");
  assert.ok(exec, "pitchfork exec was not called");
  const execText = JSON.stringify(exec.args);
  assert.doesNotMatch(execText, /SECRET_ARGUMENT|argument with space/);
  assert.match(exec.args.at(-1), /^dkcap1_/);
  assert.doesNotMatch(result.stdout + result.stderr, /SECRET_ARGUMENT|argument with space/);

  const record = historyRecords(root).at(-1);
  assert.equal(record.outcome, "passed");
  assert.ok(Number.isSafeInteger(record.started) && record.started > 0);
});

it("rejects a nested capacity run before contacting Pitchfork or starting work", () => {
  const { root, env, log } = fixture();
  const started = join(root, "nested-ran");
  const script = writeScript(
    root,
    "nested.mjs",
    `
      import { spawnSync } from "node:child_process";
      const result = spawnSync(process.execPath, [process.env.DEVKIT_BIN, "capacity", "run", "app", "--", "touch", process.env.NESTED_MARKER], { stdio: "inherit" });
      process.exit(result.status ?? 1);
    `,
  );
  const result = devkit(
    root,
    {
      ...env,
      DEVKIT_BIN: bin,
      NESTED_MARKER: started,
    },
    "capacity",
    "run",
    "app",
    "--",
    process.execPath,
    script,
  );
  assertStatus(result, 1);
  assert.match(result.stderr, /Nested capacity run/i);
  assert.equal(existsSync(started), false);
  assert.equal(pitchforkCalls(log).filter((call) => call.cmd === "exec").length, 1);
  assert.equal(pitchforkCalls(log).filter((call) => call.cmd === "resources").length, 1);
});

it("rejects an invalid purpose before contacting Pitchfork", () => {
  const { root, env, log } = fixture();
  for (const purpose of ["", "benchmarks"]) {
    const result = devkit(
      root,
      { ...env, DEVKIT_CAPACITY_PURPOSE: purpose },
      "capacity",
      "run",
      "app",
      "--",
      "true",
    );
    assertStatus(result, 1);
    assert.match(result.stderr, /Invalid DEVKIT_CAPACITY_PURPOSE; program not started/);
  }
  assert.deepEqual(pitchforkCalls(log), []);
  assert.deepEqual(historyRecords(root), []);
});

it("records a failed command with its exit status and output", () => {
  const { root, env } = fixture();
  env.DEVKIT_CAPACITY_PURPOSE = "diagnostic";
  const script = writeScript(
    root,
    "fail.mjs",
    `
      console.log("failing stdout");
      console.error("failing stderr");
      process.exit(7);
    `,
  );
  const result = devkit(root, env, "capacity", "run", "app", "--", process.execPath, script);
  assertStatus(result, 7);
  assert.match(result.stdout, /failing stdout/);
  assert.match(result.stderr, /failing stderr/);
  const record = historyRecords(root).at(-1);
  assert.equal(record.outcome, "failed");
  assert.equal(record.purpose, "diagnostic");
  assert.ok(Number.isSafeInteger(record.started) && record.started > 0);
});

it("cancels a running command on SIGTERM and records the cancellation", async () => {
  const { root, env } = fixture();
  const started = join(root, "started");
  const script = writeScript(
    root,
    "running.mjs",
    `
      import { writeFileSync } from "node:fs";
      writeFileSync(process.env.STARTED_FILE, String(process.pid));
      setInterval(() => {}, 1000);
    `,
  );
  const child = spawn(
    process.execPath,
    [bin, "capacity", "run", "app", "--", process.execPath, script],
    { cwd: root, env: { ...env, STARTED_FILE: started }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  try {
    await waitFor(() => existsSync(started), "the command did not start");
    child.kill("SIGTERM");
    const result = await new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal })),
    );
    assert.equal(result.status, 143, stderr);
    const record = await latestRecord(root);
    assert.equal(record.outcome, "cancelled");
  } finally {
    child.kill("SIGKILL");
  }
});

it("cancels a waiting request without starting its command", async () => {
  const { root, env, log } = fixture();
  const release = join(root, "never-released");
  env.DEVKIT_CAPACITY_PURPOSE = "diagnostic";
  const marker = join(root, "waiter-ran");
  const script = writeScript(
    root,
    "waiter.mjs",
    `import { writeFileSync } from "node:fs"; writeFileSync(process.env.MARKER, "ran");`,
  );
  const child = spawn(
    process.execPath,
    [bin, "capacity", "run", "app", "--", process.execPath, script],
    {
      cwd: root,
      env: { ...env, FAKE_RELEASE_FILE: release, MARKER: marker },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  try {
    await waitFor(
      () => pitchforkCalls(log).some((call) => call.cmd === "exec"),
      "pitchfork exec did not start waiting",
    );
    await waitFor(() => existsSync(join(root, "queue.json")), "the waiter was not queued");
    child.kill("SIGTERM");
    const result = await new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal })),
    );
    assert.equal(result.status, 143, stderr);
    assert.equal(existsSync(marker), false);
    const record = await latestRecord(root);
    assert.equal(record.outcome, "cancelled");
    assert.equal(record.purpose, "diagnostic");
    assert.equal(record.started, null);
  } finally {
    child.kill("SIGKILL");
  }
});

it("reports the wait notice before release and the transition to running", async () => {
  const { root, env } = fixture();
  const release = join(root, "release");
  const progress = join(root, "progress.log");
  const script = writeScript(root, "done.mjs", "console.log('done');");
  const child = spawn(
    process.execPath,
    [bin, "capacity", "run", "app", "--", process.execPath, script],
    {
      cwd: root,
      env: {
        ...env,
        FAKE_RELEASE_FILE: release,
        DEVKIT_CAPACITY_PROGRESS_FILE: progress,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  try {
    await waitFor(
      () => existsSync(progress) && /Waiting for capacity:/.test(readFileSync(progress, "utf8")),
      "no waiting notice arrived while the request waited",
    );
    assert.equal(child.exitCode, null, "the command exited before the observer saw the wait");
    const waitingLines = readFileSync(progress, "utf8");
    assert.match(waitingLines, /Waiting for capacity: position 1 of 1 for demo\/[^/]+\/app/);
    writeFileSync(release, "");
    const result = await new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal })),
    );
    assert.equal(result.status, 0, stderr);
    assert.match(stdout, /done/);
    const lines = readFileSync(progress, "utf8").trim().split("\n");
    assert.ok(
      lines.some((line) => /^Running demo\/app in /.test(line)),
      lines.join("\n"),
    );
  } finally {
    child.kill("SIGKILL");
  }
});
