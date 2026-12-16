import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isCapacityName } from "../../src/config.mjs";

const bin = fileURLToPath(new URL("../../bin/devkit.mjs", import.meta.url));

// Keep the socket path short on macOS. A fresh supervisor and synthetic Git
// roots keep these weights out of both the user's budget and the checkouts.
export async function experiment(budget, run) {
  if (!Number.isSafeInteger(budget) || budget <= 0)
    throw new Error("Expected a positive CPU budget.");
  if (process.env.DEVKIT_CAPACITY_ACTIVE)
    throw new Error("Run capacity experiments outside a reservation.");
  const root = mkdtempSync("/tmp/devkit-pf-");
  const base = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(PITCHFORK_|GIT_|DEVKIT_LAND_|DEVKIT_CAPACITY_)/.test(key),
    ),
  );
  const env = {
    ...base,
    PITCHFORK_STATE_DIR: join(root, "pf"),
    PITCHFORK_CONFIG_DIR: root,
    PITCHFORK_LOGS_DIR: join(root, "logs"),
    XDG_STATE_HOME: join(root, "state"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const options = { cwd: root, env, timeout: 10000, encoding: /** @type {const} */ ("utf8") };
  const supervisor = (action) =>
    execFileSync("pitchfork", ["supervisor", action], { ...options, stdio: "ignore" });
  const query = (command, state = env.XDG_STATE_HOME) =>
    JSON.parse(
      execFileSync(process.execPath, [bin, "capacity", command, "--json"], {
        ...options,
        env: { ...env, XDG_STATE_HOME: state },
      }),
    );
  const status = () => query("status");
  const active = new Set();
  let interrupted = false;
  function interrupt() {
    interrupted = true;
    for (const job of active) job.stop();
  }
  function start({ project, cpu, command, cwd }) {
    if (interrupted) throw new Error("Capacity experiment interrupted.");
    if (!isCapacityName(project) || !Number.isSafeInteger(cpu) || cpu <= 0)
      throw new Error("Invalid project or CPU request.");
    const directory = mkdtempSync(join(root, `${project}-`));
    const state = join(directory, "state");
    execFileSync("git", ["init", "-q", "--template=", directory], options);
    writeFileSync(
      join(directory, "devkit.toml"),
      `[capacity]\nproject = "${project}"\n[capacity.phases.check]\ncpu = ${cpu}\n`,
    );
    // Positional parameters preserve arguments, including shell metacharacters.
    const marker = join(directory, "started");
    const argv = cwd
      ? [
          "sh",
          "-c",
          'cd "$1" && : > "$2" && shift 2 && exec "$@"',
          "check",
          cwd,
          marker,
          ...command,
        ]
      : command;
    const child = spawn(process.execPath, [bin, "capacity", "run", "check", "--", ...argv], {
      cwd: directory,
      env: { ...env, XDG_STATE_HOME: state },
      stdio: "inherit",
      detached: true,
    });
    let escalation;
    function signalGroup(signal) {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    function stop() {
      if (escalation) return;
      child.kill("SIGTERM");
      escalation = setTimeout(() => signalGroup("SIGKILL"), 5000);
    }
    const deadline = setTimeout(stop, 15 * 60_000);
    const done = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal, end: performance.now() }));
    }).finally(() => {
      clearTimeout(deadline);
      clearTimeout(escalation);
      if (escalation) signalGroup("SIGKILL");
      active.delete(job);
    });
    async function waitForStart() {
      while (!existsSync(marker)) {
        if (!active.has(job)) return false;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return true;
    }
    // A spawn failure can arrive while the caller is still observing admission.
    void done.catch(() => {});
    const job = { stop, done, waitForStart, stats: () => query("stats", state) };
    active.add(job);
    return job;
  }
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  let running = false;
  try {
    mkdirSync(env.PITCHFORK_STATE_DIR);
    writeFileSync(join(root, "config.toml"), `[settings.supervisor.resources]\ncpu = ${budget}\n`);
    supervisor("start");
    running = true;
    if (status().budget !== budget)
      throw new Error("Unexpected isolated Pitchfork budget; check your Pitchfork build.");
    await run({ root, start, status, env });
    if (interrupted) throw new Error("Capacity experiment interrupted.");
  } finally {
    for (const job of active) job.stop();
    await Promise.allSettled([...active].map((job) => job.done));
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    if (running) {
      try {
        supervisor("stop");
        running = false;
      } catch {
        console.warn(`Could not stop the isolated supervisor. Check ${root} before removing it.`);
        process.exitCode = 1;
      }
    }
    if (!running) rmSync(root, { recursive: true, force: true });
  }
}
