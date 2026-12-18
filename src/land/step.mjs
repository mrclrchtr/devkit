/**
 * Run one step of a land (the rebase with `--each`, the pre-commit steps, the
 * check) with a time limit. A hung step would otherwise hold the Land Lock
 * forever, so every later land would wait for it.
 *
 * The step runs as the leader of its own process group, so the time limit
 * stops the whole tree, such as the test runner under a shell, not only the
 * shell. A process group of its own no longer receives the terminal's Ctrl-C,
 * so land forwards SIGINT, SIGTERM, and SIGHUP to it while the step runs.
 * Node's `detached` also starts a new session, so a step has no controlling
 * terminal and cannot prompt; land's steps run unattended anyway.
 */
import { spawn } from "node:child_process";

// How long a stopped step may clean up before it is killed.
const GRACE_MS = 10_000;
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];
const KEPT_OUTPUT = 200_000;
// Node runs a longer delay after 1 ms; 24.8 days is no limit in practice.
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Run `command` with `args`, or as a shell command line with `shell`. Returns
 * `{ status, signal, output, timedOut, interrupted, error }`; `output` is the
 * end of stdout and stderr unless `onOutput` handles both streams instead.
 */
export async function runStep(command, args, options) {
  const { shell = false, timeoutMs, stdin = "ignore", env = process.env, onOutput } = options;
  /** @type {number | undefined} The step's process ID, which also names its process group. */
  let pid;
  let timedOut = false;
  let interrupted = null;
  /** @type {NodeJS.Timeout | undefined} */
  let escalation;
  const signalGroup = (signal) => {
    // A step that failed to start has no process group.
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // The group has already exited.
    }
  };
  const stop = (signal) => {
    signalGroup(signal);
    escalation ??= setTimeout(() => signalGroup("SIGKILL"), GRACE_MS);
  };
  const forward = (signal) => {
    interrupted = signal;
    stop(signal);
  };
  // Listen before the spawn: once the step runs, a signal to land must reach
  // it, and without a listener the signal kills land and leaves the step behind.
  for (const signal of FORWARDED) process.on(signal, forward);

  const spawnOptions = { detached: true, stdio: [stdin, "pipe", "pipe"], env };
  let child;
  try {
    child = shell
      ? spawn(command, { ...spawnOptions, shell: true })
      : spawn(command, args, spawnOptions);
  } catch (error) {
    // An invalid command, such as an empty one, throws before a process exists;
    // a listener left behind would keep land alive and swallow its signals.
    for (const name of FORWARDED) process.off(name, forward);
    return { status: null, signal: null, output: "", timedOut, interrupted, error };
  }
  pid = child.pid;
  const limit = setTimeout(
    () => {
      timedOut = true;
      stop("SIGTERM");
    },
    Math.min(timeoutMs, MAX_DELAY_MS),
  );
  let output = "";
  const collect = (target, source) => (chunk) => {
    if (onOutput) {
      onOutput(target, chunk);
      // A slow JSONL consumer must not buffer an entire check in memory.
      if (options.streamLogs && process.stdout.writableNeedDrain) {
        source.pause();
        process.stdout.once("drain", () => source.resume());
      }
    } else output = (output + chunk).slice(-KEPT_OUTPUT);
  };
  child.stdout.setEncoding("utf8").on("data", collect(process.stdout, child.stdout));
  child.stderr.setEncoding("utf8").on("data", collect(process.stderr, child.stderr));

  // `close` waits until every process that holds the output pipes has exited,
  // so the escalation also reaches those that ignore SIGTERM.
  const { status, signal, error } = await new Promise((resolve) => {
    child.on("error", (error) => resolve({ error }));
    child.on("close", (status, signal) => resolve({ status, signal }));
  });
  clearTimeout(limit);
  clearTimeout(escalation);
  // A stopped step leaves nothing behind, not even a process that closed its
  // output and ignored SIGTERM.
  if (timedOut || interrupted) signalGroup("SIGKILL");
  for (const name of FORWARDED) process.off(name, forward);
  return { status, signal, output, timedOut, interrupted, error };
}

/** Why a step was stopped, or null when it ended by itself; `limit` names the time limit. */
export function stopReason(result, limit) {
  if (result.interrupted) return `land received ${result.interrupted}`;
  if (result.timedOut) return `it did not finish within ${limit}`;
  return null;
}
