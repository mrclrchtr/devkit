import { spawn } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

// Pitchfork starts this worker only after granting capacity. Its label
// contains no program arguments. Consume the private request before spawn.
async function execute() {
  const env = { ...process.env };
  const root = env.DEVKIT_CAPACITY_REQUEST;
  if (!root) throw new Error("Missing request");
  delete env.DEVKIT_CAPACITY_REQUEST;
  delete env.DEVKIT_CAPACITY_WORKER;
  env.DEVKIT_CAPACITY_ACTIVE = "1";
  const file = join(root, "request");
  let command;
  try {
    command = JSON.parse(readFileSync(file, "utf8"));
    unlinkSync(file);
    writeFileSync(join(root, "decision"), String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (["ENOENT", "EEXIST"].includes(error.code)) return 130;
    throw error;
  }
  const [program, ...args] = command;
  const child = spawn(program, args, { stdio: "inherit", env });
  let stopping = false;
  for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"])) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      // The foreground terminal delivers Ctrl-C and Ctrl-\\ to the program too.
      if (!process.stdin.isTTY || (signal !== "SIGINT" && signal !== "SIGQUIT")) child.kill(signal);
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    });
  }
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) =>
      resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)),
    );
  });
}

try {
  process.exitCode = await execute();
} catch (error) {
  console.error(
    `Capacity program could not start (${error.code ?? "invalid request"}). Check the executable and retry.`,
  );
  process.exitCode = error.code === "ENOENT" ? 127 : 1;
}
