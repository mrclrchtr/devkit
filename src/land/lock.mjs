/**
 * The Land Lock: one land at a time per repository, so a land does not move
 * `main` under another land's checks. The lock is a file in the Git common
 * directory, shared by all worktrees, that names its holder.
 *
 * A fast-forward merge guards against external writers. With --no-rebase,
 * a conditional ref update also refuses moves to another ancestor.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import timers from "node:timers/promises";

import { joinQueue } from "./queue.mjs";

const POLL_MS = 500;
const REPORT_MS = 60_000;

/** When the process `pid` started in milliseconds, or null when `ps` cannot tell. */
function startTime(pid) {
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  const time = result.status === 0 ? Date.parse(result.stdout.trim()) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

/**
 * Whether the land recorded in a lock or queue entry still runs. A process
 * started after registration reused the PID. Allow a second of tolerance
 * because `ps` reports whole seconds.
 */
function runs(holder) {
  try {
    process.kill(holder.pid, 0);
  } catch (error) {
    // EPERM: the process exists under another user.
    if (error.code === "ESRCH") return false;
    if (error.code !== "EPERM") throw error;
  }
  const started = startTime(holder.pid);
  const since = Date.parse(holder.since);
  return started === null || Number.isNaN(since) || started <= since + 1000;
}

/** The holder recorded in the lock file at `path`, or null when the file is gone. */
export function readHolder(path, lockPath = path) {
  let holder;
  try {
    holder = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw unreadable(lockPath, error.message, error);
  }
  if (!Number.isInteger(holder?.pid)) throw unreadable(lockPath, "it names no process");
  return holder;
}

function unreadable(path, reason, cause) {
  return new Error(
    `Cannot read the land lock ${path}: ${reason}; main unchanged. Remove the file if no land runs, then run land again.`,
    { cause },
  );
}

/** Create the lock file with its content in one step; false when it exists. */
function tryCreate(path, holder) {
  // Linking a complete temporary file never exposes a lock without a holder,
  // and the link fails atomically when the lock exists.
  const temporary = `${path}.${process.pid}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(holder)}\n`);
    linkSync(temporary, path);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw new Error(
      `Cannot create the land lock ${path}: ${error.message}; main unchanged. Make the Git common directory writable, then run land again.`,
      { cause: error },
    );
  } finally {
    rmSync(temporary, { force: true });
  }
}

function sameHolder(previous, current) {
  return previous?.pid === current.pid && previous.since === current.since;
}

/**
 * Remove the lock of the dead `stale` holder. Renaming first claims the file
 * atomically, so a waiter that saw the same dead holder cannot delete the lock
 * another waiter has just taken over: a live lock goes back in place.
 */
function removeStale(path, stale) {
  const claimed = `${path}.stale.${process.pid}`;
  try {
    renameSync(path, claimed);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const found = readHolder(claimed, path);
  if (sameHolder(found, stale)) {
    rmSync(claimed, { force: true });
    return;
  }
  try {
    linkSync(claimed, path);
  } catch (error) {
    // A third land took the free lock meanwhile; the fast-forward still guards main.
    if (error.code !== "EEXIST") throw error;
  } finally {
    rmSync(claimed, { force: true });
  }
}

function describe(holder) {
  const since = Date.parse(holder.since);
  const details = [
    `pid ${holder.pid}`,
    ...(Number.isNaN(since) ? [] : [`since ${new Date(since).toTimeString().slice(0, 5)}`]),
    ...(holder.timeout ? [`each step stops after ${holder.timeout} min`] : []),
  ];
  return `the land of ${holder.branch} in ${holder.worktree} (${details.join(", ")})`;
}

// Status is advisory. Only the lock file decides who can land.
function publish(directory, holder, phase) {
  const path = join(directory, holder.id);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(path + ".tmp", JSON.stringify({ ...holder, phase, changed: Date.now() }), {
      mode: 0o600,
    });
    renameSync(path + ".tmp", path);
  } catch {
    // Drop the previous phase rather than leaving it on display.
    discard(path);
    discard(path + ".tmp");
  }
}

function discard(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // Readers also check process identity after an unclean exit.
  }
}

function snapshot(directory, current, self, waiting) {
  let phase = "";
  let age = "";
  const others = [];
  try {
    for (const id of readdirSync(directory)) {
      if (id === self || waiting.some((entry) => entry.id === id) || !/^[a-f0-9-]{36}$/.test(id))
        continue;
      const path = join(directory, id);
      try {
        const entry = readHolder(path);
        if (entry?.id !== id) continue;
        if (id === current?.id && sameHolder(entry, current)) {
          if (entry.phase !== "waiting") {
            phase = entry.phase;
            age = ` (${Math.max(0, Math.floor((Date.now() - entry.changed) / 1000))}s)`;
          }
        } else if (!runs(entry)) {
          discard(path);
        } else if (entry.phase === "waiting") {
          others.push(entry.worktree);
        }
      } catch {
        // A missing or unreadable report must not affect acquisition.
      }
    }
  } catch {
    // Older versions have no status directory.
  }
  const index = waiting.findIndex((entry) => entry.id === self);
  const names = waiting.map((entry) => entry.worktree);
  const ahead = names.slice(0, index).join(", ") || "none";
  const behind = names.slice(index + 1).join(", ") || "none";
  const legacy = others.length ? `; unqueued: ${others.sort().join(", ")}` : "";
  const state = current ? `Phase: ${phase || "unknown"}${age}` : "Lock: free";
  return {
    key: JSON.stringify([phase, names, index, legacy]),
    detail: `${state}; queue position: ${index + 1} of ${names.length}\n  Ahead: ${ahead}; behind: ${behind}${legacy}`,
    position: index + 1,
    total: names.length,
  };
}

/**
 * Take the lock at `path`, waiting while a live process holds it; take over the
 * lock of a process that no longer runs. Returns the phase reporter and release function.
 */
export async function acquireLandLock(
  path,
  { branch, worktree, timeout, onWait, onPosition },
  log,
) {
  const directory = path + ".status";
  const holder = {
    id: randomUUID(),
    pid: process.pid,
    branch,
    worktree,
    timeout,
    since: new Date().toISOString(),
  };
  const started = Date.now();
  let reported = 0;
  let waitedFor;
  let lastPosition;
  let lastStatus;
  const phase = (name) => publish(directory, holder, name);
  const clear = () => discard(join(directory, holder.id));
  const queuePath = path + ".queue";
  let queue;
  try {
    while (true) {
      let pending;
      try {
        queue ??= joinQueue(queuePath, holder, runs);
        pending = queue.pending();
      } catch (error) {
        const message = `Cannot use the land queue ${queuePath}: ${error.message}; main unchanged. Check permissions. If the queue is corrupt, stop all lands before moving it aside and retrying.`;
        throw Object.assign(new Error(message, { cause: error }), {
          failure: { code: "queue", message },
        });
      }
      const first = pending[0].id === holder.id;
      if (first && tryCreate(path, holder)) break;
      const current = readHolder(path);
      if (first && !current) continue;
      if (first && !runs(current)) {
        log(`→ take over the land lock of ${describe(current)}, which no longer runs`);
        removeStale(path, current);
        continue;
      }
      if (!lastPosition) {
        phase("waiting");
        onWait?.();
      }
      const waiting = pending.filter((entry) => entry.id !== current?.id);
      const status = snapshot(directory, current, holder.id, waiting);
      const { position, total } = status;
      if (lastPosition?.position !== position || lastPosition.total !== total) {
        lastPosition = { position, total };
        onPosition?.(lastPosition);
      }
      const waited = Date.now() - started;
      const minutes = Math.floor(waited / 60_000);
      if (current ? !sameHolder(waitedFor, current) : waitedFor !== null) {
        const target = current ? describe(current) : `the next land in ${waiting[0].worktree}`;
        log(
          `→ wait for ${target}${minutes > 0 ? ` (waiting ${minutes} min)` : ""}; lock: ${path}\n  ${status.detail}`,
        );
        waitedFor = current;
        reported = waited;
      } else if (status.key !== lastStatus || waited - reported >= REPORT_MS) {
        log(`Waiting: ${Math.floor(waited / 1000)}s; ${status.detail}`);
        reported = waited;
      }
      lastStatus = status.key;
      await timers.setTimeout(POLL_MS);
    }
  } catch (error) {
    clear();
    queue?.leave();
    throw error;
  }
  phase("acquired");
  function release() {
    clear();
    // Remove only the own lock: a waiter may have taken over meanwhile. A lock
    // that became unreadable stays, so its error does not hide the land's own.
    try {
      if (readHolder(path)?.pid === process.pid) rmSync(path, { force: true });
    } catch {
      // The next land reports the unreadable lock.
    } finally {
      queue.leave();
    }
  }
  return { phase, release };
}
