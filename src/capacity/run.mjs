import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, join } from "node:path";

import { git } from "../git.mjs";
import { startMetrics } from "./metrics.mjs";
import { notice } from "./progress.mjs";
import { label, snapshot, waiting } from "./status.mjs";

const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
const waitLimit = 600_000;

export async function run({ project, phase, cpu, command }) {
  if (process.env.DEVKIT_CAPACITY_ACTIVE === "1")
    throw new Error(
      "Nested capacity run rejected; nothing started. Run the program directly inside the existing reservation.",
    );
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error("Program not started. Local capacity reservations require macOS or Linux.");

  const checkout =
    basename(git(["rev-parse", "--show-toplevel"]))
      .replace(/[^A-Za-z0-9_-]/g, "_")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 48) || "checkout";
  const id = randomUUID();
  const token = label({ project, checkout, phase, id });
  const { budget } = await snapshot();
  const root = mkdtempSync(join(tmpdir(), "devkit-capacity-"));
  const decision = join(root, "decision");
  const started = performance.now();
  const metrics = startMetrics({ project, checkout, phase, cpu, budget, id });
  let outcome = "failed";
  let cancelled;
  let admitted = false;
  let closed = false;
  let lastNotice = "";
  let reportedAt = 0;
  let child;
  let deadline;
  let poll;
  let reports;

  // Admission and withdrawal race to create the same file. A late worker
  // cannot launch a command after the caller cancelled its queued request.
  function withdraw() {
    try {
      writeFileSync(decision, "cancelled", { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      return error.code !== "EEXIST";
    }
  }

  function cancel(signal) {
    if (closed || cancelled) return;
    cancelled = signal;
    const queued = !admitted && withdraw();
    child.kill(signal);
    // After admission the worker escalates against the actual program.
    if (queued) metrics.withdrawn();
    if (queued)
      setTimeout(() => {
        if (!closed) child.kill("SIGKILL");
      }, 2000).unref();
  }

  function observe() {
    if (admitted) return;
    let pid;
    try {
      pid = Number(readFileSync(decision, "utf8"));
    } catch {
      return;
    }
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    admitted = true;
    clearTimeout(deadline);
    clearInterval(poll);
    clearInterval(reports);
    metrics.started(pid);
    if (lastNotice)
      notice(
        `Running ${project}/${phase} in ${checkout} after ${((performance.now() - started) / 1000).toFixed(1)}s waiting.`,
      );
  }

  let reporting = false;
  async function report() {
    if (reporting || performance.now() - started < 2000) return;
    reporting = true;
    try {
      const message = waiting(await snapshot({ polling: true }), id);
      if (closed || admitted || cancelled || message.startsWith("Running ")) return;
      if (message !== lastNotice || performance.now() - reportedAt >= 60_000) {
        notice(message);
        lastNotice = message;
        reportedAt = performance.now();
      }
    } catch {
      // The worker, not a status query, is the admission signal.
    } finally {
      reporting = false;
    }
  }

  try {
    // Never pass the actual command to exec: Pitchfork publishes its argv.
    writeFileSync(join(root, "request"), JSON.stringify(command), { mode: 0o600 });
    child = spawn(
      "pitchfork",
      [
        "exec",
        "--quiet",
        "--cpu",
        String(cpu),
        "--",
        process.execPath,
        "-e",
        "import(process.env.DEVKIT_CAPACITY_WORKER)",
        token,
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          DEVKIT_CAPACITY_WORKER: new URL("./worker.mjs", import.meta.url).href,
          DEVKIT_CAPACITY_REQUEST: root,
        },
      },
    );
    for (const signal of signals) process.on(signal, cancel);
    poll = setInterval(observe, 50);
    reports = setInterval(report, 1000);
    deadline = setTimeout(() => {
      if (cancelled || !withdraw()) return;
      metrics.withdrawn();
      outcome = "timeout";
      child.kill("SIGINT");
      setTimeout(() => {
        if (!closed) child.kill("SIGKILL");
      }, 2000).unref();
    }, waitLimit);

    const result = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    observe();
    if (outcome === "timeout")
      throw new Error(
        "Capacity wait exceeded ten minutes; program not started. Inspect devkit capacity status and retry.",
      );
    const stopped = cancelled || result.signal;
    if (stopped) {
      outcome = "cancelled";
      return 128 + (constants.signals[stopped] ?? 0);
    }
    if (!admitted)
      throw new Error(
        "Pitchfork ended without admission. Check the supervisor and exec support, then retry; verification failed.",
      );
    outcome = result.code === 0 ? "passed" : "failed";
    return result.code ?? 1;
  } finally {
    closed = true;
    for (const signal of signals) process.off(signal, cancel);
    clearInterval(poll);
    clearInterval(reports);
    clearTimeout(deadline);
    metrics.finish(outcome);
    rmSync(root, { recursive: true, force: true });
  }
}
