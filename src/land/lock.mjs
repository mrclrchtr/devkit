/**
 * The Land Lock: one land at a time per repository, so a land does not move
 * `main` under another land's checks. The lock is a file in the Git common
 * directory, shared by all worktrees, that names its holder.
 *
 * The lock only spares wasted checks: `git merge --ff-only` still refuses a
 * `main` that moved, so a lost race never lands an unchecked commit.
 */
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const POLL_MS = 500;
const REPORT_MS = 60_000;

/** Whether a process with `pid` exists; EPERM means it exists under another user. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The holder recorded in the lock file at `path`, or null when the file is gone. */
function readHolder(path, lockPath = path) {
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
  if (found?.pid === stale.pid && found.since === stale.since) {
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

const describe = (holder) =>
  `the land of ${holder.branch} in ${holder.worktree} (pid ${holder.pid})`;

/**
 * Take the lock at `path`, waiting while a live process holds it; take over the
 * lock of a process that no longer runs. Returns the function that releases it.
 */
export async function acquireLandLock(path, { branch, worktree }, log) {
  const holder = { pid: process.pid, branch, worktree, since: new Date().toISOString() };
  const started = Date.now();
  let reported = 0;
  let waitedFor = null;
  while (!tryCreate(path, holder)) {
    const current = readHolder(path);
    if (!current) continue;
    if (!alive(current.pid)) {
      log(`→ take over the land lock of ${describe(current)}, which no longer runs`);
      removeStale(path, current);
      continue;
    }
    const waited = Date.now() - started;
    if (current.pid !== waitedFor || waited - reported >= REPORT_MS) {
      const minutes = Math.round(waited / 60_000);
      log(
        `→ wait for ${describe(current)}${minutes > 0 ? ` (waiting ${minutes} min)` : ""}; lock: ${path}`,
      );
      waitedFor = current.pid;
      reported = waited;
    }
    await sleep(POLL_MS);
  }
  return () => {
    // Remove only the own lock: a waiter may have taken over meanwhile. A lock
    // that became unreadable stays, so its error does not hide the land's own.
    try {
      if (readHolder(path)?.pid === process.pid) rmSync(path, { force: true });
    } catch {
      // The next land reports the unreadable lock.
    }
  };
}
