import { spawn } from "node:child_process";

const GRACE_MS = 10_000;
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];
// Node runs a longer delay after 1 ms; 24.8 days is no limit in practice.
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Run a command in its own process group so interruption and an optional
 * time limit stop the whole tree. A detached child has no controlling
 * terminal, so forward terminal signals explicitly.
 */
export async function runProcess(command, args, options) {
  const { shell = false, timeoutMs, stdin = "ignore", cwd, env = process.env, onOutput } = options;
  /** @type {number | undefined} The child PID also names its process group. */
  let pid;
  let timedOut = false;
  let interrupted = null;
  /** @type {NodeJS.Timeout | undefined} */
  let escalation;
  const signalGroup = (signal) => {
    // A child that failed to start has no process group.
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
  // Listen before spawning so a signal cannot leave the child behind.
  for (const signal of FORWARDED) process.on(signal, forward);

  const spawnOptions = { detached: true, stdio: [stdin, "pipe", "pipe"], cwd, env };
  let child;
  try {
    child = shell
      ? spawn(command, { ...spawnOptions, shell: true })
      : spawn(command, args, spawnOptions);
  } catch (error) {
    for (const name of FORWARDED) process.off(name, forward);
    return { status: null, signal: null, timedOut, interrupted, error };
  }
  pid = child.pid;
  let limit;
  if (timeoutMs !== undefined) {
    limit = setTimeout(
      () => {
        timedOut = true;
        stop("SIGTERM");
        // Sample before processing cancellation output or waiting for cleanup.
        if (!interrupted) options.onTimeout?.();
      },
      Math.min(timeoutMs, MAX_DELAY_MS),
    );
  }
  for (const stream of ["stdout", "stderr"]) {
    const source = child[stream];
    source.setEncoding("utf8").on("data", (chunk) => {
      onOutput(stream, chunk);
      // A slow JSONL consumer must not buffer an entire command in memory.
      if (options.streamLogs && process.stdout.writableNeedDrain) {
        source.pause();
        process.stdout.once("drain", () => source.resume());
      }
    });
  }

  // `close` waits until every process that holds the output pipes has exited,
  // so the escalation also reaches those that ignore SIGTERM.
  const result = await new Promise((resolve) => {
    child.on("error", (error) => resolve({ error }));
    child.on("close", (status, signal) => resolve({ status, signal }));
  });
  clearTimeout(limit);
  clearTimeout(escalation);
  // A stopped command leaves nothing behind, not even a process that closed its
  // output and ignored SIGTERM.
  if (timedOut || interrupted) signalGroup("SIGKILL");
  for (const name of FORWARDED) process.off(name, forward);
  const { status, signal, error } = result;
  return { status, signal, timedOut, interrupted, error };
}
