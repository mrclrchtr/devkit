import { join } from "node:path";

import { git } from "../git.mjs";
import { logChunks, privateLog } from "../output.mjs";
import { runProcess } from "../process.mjs";

const advice = {
  "unknown-base": "Nothing changed. Check the starting commit passed to --base.",
  "preflight-failed": "Nothing changed. Check the Git repository and retry.",
  "create-failed":
    "Creation failed. Any observed branch or checkout may belong to another run. Inspect git worktree list and git branch before retrying.",
  "trust-failed": "Check mise and the worktree's mise configuration.",
  "install-failed": "Check the package manager and lockfile before retrying installation.",
  "setup-failed": "Check devkit.toml and the setup commands before retrying.",
};

const warnings = {
  "log-unavailable": "Cannot open setup log. Check Git directory permissions.",
  "log-incomplete": "Setup log incomplete. Check free disk space.",
  "diagnostics-unavailable": "Cannot finalize setup log. Inspect the Git common directory.",
};

export function worktreeOutput({ json, jsonl, compact }, write) {
  let phase = "preflight";
  let step;
  let file;
  let common;
  let child;
  const machine = json || jsonl;
  const text = json ? console.error : write;
  const event = (record) => {
    if (jsonl) write(JSON.stringify({ v: 1, ...record }));
  };
  function warn(code) {
    const message = `${warnings[code]} Worktree result unchanged.`;
    if (jsonl) event({ type: "warning", code, message });
    else if (json) console.error(JSON.stringify({ code, message }));
    else console.error(`! ${message}`);
  }
  function onOutput(stream, chunk) {
    file?.write(chunk);
    if (jsonl && !compact) logChunks(stream, chunk, event);
    else if (!machine && !file?.available) process[stream].write(chunk);
  }
  return {
    streaming: compact || jsonl,
    event,
    startLog() {
      if (!compact) return;
      try {
        common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      } catch {
        warn("log-unavailable");
        return;
      }
      file = privateLog(common, "devkit-worktree-", "setup.log", warn);
    },
    phase(name, label = "", fields = {}) {
      phase = name;
      step = fields;
      child = undefined;
      event({ type: "phase", phase, ...fields });
      if (!jsonl && label && (!compact || !json)) text(`→ ${label}`);
    },
    async run(program, args, cwd, env) {
      const result = await runProcess(program, args, {
        stdin: "inherit",
        cwd,
        env,
        onOutput,
        streamLogs: jsonl && !compact,
      });
      if (result.error) throw new Error(`${program}: ${result.error.message}`);
      const signal = result.interrupted || result.signal;
      if (!signal && result.status === 0) return true;
      child = signal ? { signal } : { exitCode: result.status };
      return false;
    },
    success(message, worktree) {
      file?.finish(false);
      if (jsonl) event({ type: "result", outcome: "created", ...worktree });
      else write(json ? JSON.stringify(worktree) : message);
    },
    fail(error, worktree, recovery, remaining = {}) {
      file?.write(`\n${error.message}\n`);
      file?.finish(true);
      const log = file?.path;
      if (!machine) {
        if (log)
          throw new Error(`${error.message}\nFull log: ${join(common, log)}`, { cause: error });
        throw error;
      }
      if (worktree && phase === "create") phase = "setup";
      const code = error.worktreeCode ?? `${phase}-failed`;
      if (jsonl && !compact && code !== "invalid-options")
        logChunks("stderr", `${error.message}\n`, event);
      const message =
        code === "invalid-options"
          ? `${error.message.split("\n")[0].slice(0, 512)} Nothing changed. Check devkit worktree add --help.`
          : advice[code];
      const result = {
        outcome: "failed",
        phase,
        code,
        message: worktree ? `The worktree remains. ${message}` : message,
        ...step,
        ...child,
        path: null,
        ...remaining,
        ...worktree,
        recovery,
        ...(log ? { log } : {}),
      };
      if (jsonl) event({ type: "result", ...result });
      else {
        if (!compact) console.error(`✗ ${error.message}`);
        write(JSON.stringify(result));
      }
      process.exitCode = 1;
    },
  };
}
