import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { runGit } from "../git.mjs";
import { privateLog } from "../output.mjs";
import { MAX_REPORT } from "./failure-report.mjs";
import { hkFailures } from "./hk-failures.mjs";
import { landWarning } from "./output.mjs";

// Preserve the human diagnosis, not arbitrary child output in the machine stream.
// Unlike the final check, these steps already keep a bounded tail in the error.
export function phaseFailure(common, reporter, phase, error) {
  const details = error.failure ?? {};
  if (
    phase === "check" ||
    details.log ||
    details.report ||
    details.reverts ||
    (details.message && !details.step)
  )
    return details;
  const log = privateLog(common, "devkit-land-", "failure.log", (code) => reporter.warn(code));
  log.write(error.message);
  log.finish(true);
  return { ...details, log: log.path };
}

// A normal failure leaves the exec in both done and the rescheduled todo.
// A group stop can kill Git before rescheduling. In that case done alone
// identifies the last attempted commit, not the cause of the stop.
function lastExec(command, stopped) {
  const dir = runGit(["rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"]);
  if (dir.status !== 0) return false;
  const entry = Buffer.from(`exec ${command}\n`);
  function matches(file, last) {
    const fd = openSync(
      join(dir.stdout.trimEnd(), file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size < entry.length) return false;
      const bytes = Buffer.alloc(entry.length);
      const start = last ? stat.size - entry.length : 0;
      return readSync(fd, bytes, 0, bytes.length, start) === bytes.length && bytes.equals(entry);
    } finally {
      closeSync(fd);
    }
  }
  try {
    return matches("done", true) && (stopped || matches("git-rebase-todo", false));
  } catch {
    return false;
  }
}

// Capture the original pick or replayed HEAD before abort discards that state.
export function rebaseFailure(result, command) {
  const diff = runGit(["diff", "--name-only", "--no-relative", "--diff-filter=U"]);
  // Git quotes embedded newlines. Remove only the final record separator.
  const conflicts = diff.status === 0 ? diff.stdout.replace(/\n$/, "") : "";
  const each = command && lastExec(command, result.timedOut || result.interrupted);
  let step = "rebase";
  if (result.interrupted) step = "interrupted";
  else if (result.timedOut) step = "timeout";
  else if (each) step = "each";
  else if (conflicts) step = "conflict";
  const revision = runGit(["rev-parse", "--verify", "--quiet", each ? "HEAD" : "REBASE_HEAD"]);
  const details = { step, exitCode: result.status, signal: result.signal };
  if (revision.status === 0) details.commit = revision.stdout.trim();
  if (conflicts) {
    const files = conflicts.split("\n");
    details.files = files.slice(0, 20);
    details.omittedFiles = files.length - details.files.length;
  }
  return { details, conflicts };
}

const MAX_SUMMARY = 1500;

// Never follow a link to another run or wait on a pipe left by a stopped check.
function readReport(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_REPORT) return null;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) return null;
      offset += count;
    }
    const report = JSON.parse(bytes.toString());
    if (report?.version !== 1 || !Array.isArray(report.failures)) return null;
    if (!report.failures.every((item) => field(item?.step))) return null;
    return report;
  } catch (error) {
    // A check without a reporter is normal; a rejected report merits a note.
    return error.code === "ENOENT" ? undefined : null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function field(value, limit = 64) {
  if (typeof value !== "string" || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return "";
  const text = value.trim();
  if (text.length <= limit) return text;
  const half = Math.floor((limit - 1) / 2);
  return `${text.slice(0, half)}…${text.slice(-half)}`.toWellFormed();
}

// The producer supplies identifiers, not exceptions or assertion text.
function describe(item) {
  const reason =
    typeof item.reason === "string" && /^[a-z][a-z-]{0,47}$/.test(item.reason) ? item.reason : "";
  const file = field(item.file, 100);
  const name = field(item.name, 100);
  return [file, name, reason].filter(Boolean).join(" — ") || "failed";
}

export function formatFailures(steps, report, locations) {
  const groups = new Map();
  for (const item of report?.failures ?? []) {
    if (!groups.has(item.step)) groups.set(item.step, []);
    groups.get(item.step).push(item);
  }
  for (const step of steps.keys()) if (!groups.has(step)) groups.set(step, []);
  const lines = [];
  const totals = ["failed", "passed", "skipped", "errors"].flatMap((key) => {
    const n = report?.totals?.[key];
    return Number.isSafeInteger(n) && n >= 0 ? [`${n} ${key}`] : [];
  });
  if (totals.length) lines.push(totals.join(", "));
  let omitted = 0;
  let remaining = MAX_SUMMARY - [...lines, ...locations].join("\n  ").length - 64;
  for (const [step, items] of groups) {
    let header = `${field(step)}:`;
    for (const item of items.length ? items : [null]) {
      const line = `${header}  ${item ? describe(item) : steps.get(step)}`;
      if (line.length + 3 > remaining) {
        omitted++;
        continue;
      }
      lines.push(line);
      header = "";
      remaining -= line.length + 3;
    }
  }
  if (omitted) lines.push(`… ${omitted} more failures`);
  return [...lines, ...locations];
}

// Collect hk headers without holding the entire log in memory. Each pipe
// can split a line independently, even in the middle of an ANSI sequence.
export function checkEvidence(common, env, compact, reporter) {
  const steps = new Map();
  const pending = new Map();
  delete env.DEVKIT_LAND_FAILURE_REPORT;
  const log = privateLog(common, "devkit-check-", "check.log", warn);
  const { directory } = log;
  if (log.available) env.DEVKIT_LAND_FAILURE_REPORT = join(directory, "failures.json");

  const hkDir =
    log.available && compact && !reporter && env.HK_OUTPUT_DIR === undefined
      ? join(directory, "hk")
      : undefined;
  if (hkDir) env.HK_OUTPUT_DIR = hkDir;

  function warn(code, error) {
    let message;
    if (code === "log-unavailable")
      message = `! Cannot open check log (${error.code}); streaming instead. Check Git directory permissions.`;
    else if (code === "log-incomplete")
      message = `! Check log incomplete (${error.code}); streaming instead. Check disk space.`;
    else message = `! Cannot finalize check diagnostics (${error.code}); inspect ${directory}.`;
    landWarning(reporter, code, `${message} Land result unchanged.`);
  }

  function header(line) {
    if (line.length > 512 || steps.size >= 256 || !line.includes("(failed)")) return;
    const match = /^([^\s=]+) (?:stdout|stderr|output) \(failed\):\r?$/.exec(
      stripVTControlCharacters(line),
    );
    if (match && field(match[1])) steps.set(match[1], "failed");
  }

  function output(target, chunk) {
    log.write(chunk);
    if (reporter) reporter.output(target, chunk);
    else if (!compact || !log.available) target.write(chunk);
    const lines = ((pending.get(target) ?? "") + chunk).split("\n");
    pending.set(target, lines.pop().slice(0, 513));
    for (const line of lines) header(line);
  }

  function finish(result) {
    const stopped =
      !result || result.error || result.timedOut || result.interrupted || result.signal;
    const failed = stopped || result.status !== 0;
    if (!log.finish(failed) || !failed) return [];
    try {
      for (const line of pending.values()) header(line);
      const path = env.DEVKIT_LAND_FAILURE_REPORT;
      const report = path && readReport(path);
      if (reporter) {
        if (report === null) reporter.warn("invalid-report");
        return {
          ...(log.path ? { log: log.path } : {}),
          ...(report ? { report: join(basename(directory), "failures.json") } : {}),
        };
      }
      const locations = [];
      // Keep unusually long or unsafe checkout names out of the summary.
      const display = (file) =>
        field(file, 320) === file
          ? file
          : `<git-common-dir>/${basename(directory)}/${basename(file)}`;
      if (report === null)
        locations.push("Ignored invalid failure report. Check the v1 format and 256 KiB limit.");
      if (report) locations.push(`Report: ${display(path)}`);
      if (log.available) locations.push(`Full log: ${display(join(directory, "check.log"))}`);
      // A timeout is not evidence that a step failed.
      if (result.timedOut && compact) {
        if (steps.size || report?.failures.length)
          locations.unshift("Failure markers also found. Inspect the log or report separately.");
        return locations;
      }
      // A stopped outer hook can leave only a nested hook's files behind.
      if (hkDir && !stopped && result.status > 0) hkFailures(hkDir, steps);
      return formatFailures(steps, report, locations);
    } catch (error) {
      warn("diagnostics-unavailable", error);
      return [];
    }
  }
  return { output, finish };
}
