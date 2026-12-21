/**
 * Sanitized progress notices for buffered runners. A runner that buffers the
 * output of `devkit capacity run` sets DEVKIT_CAPACITY_PROGRESS_FILE to a
 * private file and relays complete safe lines while the command still runs.
 * Without the variable, notices go to stderr.
 * For Land's relay, see src/land/progress.mjs and test/capacity-land.test.mjs.
 */
import { appendFileSync, writeSync } from "node:fs";

export const PROGRESS_ENV = "DEVKIT_CAPACITY_PROGRESS_FILE";
export const MAX_NOTICE_CHARS = 500;
export const CAPACITY_TIMEOUT =
  "Capacity wait exceeded ten minutes; program not started. Inspect devkit capacity status and retry.";
export const HISTORY_WARNING =
  "Cannot update private capacity history. Check state directory permissions; check result unchanged.";

// Control and format characters could inject terminal sequences or lines on a
// relay; line and paragraph separators could split a notice visually.
const UNSAFE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const SAFE = /^[^\p{Cc}\p{Cf}\u2028\u2029]{1,500}$/u;

/** Whether `value` is one safe notice line a relay may print. */
export function isSafeNotice(value) {
  return typeof value === "string" && SAFE.test(value);
}

function clean(value) {
  if (typeof value !== "string") {
    throw new TypeError("A capacity progress notice must be a string.");
  }
  return value.replace(UNSAFE, " ").replace(/ {2,}/gu, " ").trim().slice(0, MAX_NOTICE_CHARS);
}

/**
 * Write one pre-sanitized notice synchronously, so an observer can read it
 * before the command finishes. Reporting never fails the reserved command.
 */
export function notice(message) {
  const line = clean(message);
  if (!line) return;
  const path = process.env[PROGRESS_ENV];
  try {
    if (!path) {
      writeSync(2, `${line}\n`);
      return;
    }
    appendFileSync(path, `${line}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // A lost progress path must not turn a passing check into a failure.
  }
}
