import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { landWarning } from "./output.mjs";

const MAX_REPORT = 256 * 1024;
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
  for (const step of steps) if (!groups.has(step)) groups.set(step, []);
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
    for (const item of items.length ? items : [{ step }]) {
      const line = `${header}  ${describe(item)}`;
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
  const steps = new Set();
  const pending = new Map();
  let directory;
  let fd;
  let log;
  delete env.DEVKIT_LAND_FAILURE_REPORT;
  try {
    directory = mkdtempSync(join(common, "devkit-check-"));
    log = join(directory, "check.log");
    fd = openSync(log, "wx", 0o600);
    env.DEVKIT_LAND_FAILURE_REPORT = join(directory, "failures.json");
  } catch (error) {
    log = undefined;
    landWarning(
      reporter,
      "log-unavailable",
      `! Cannot open check log (${error.code}); streaming instead. Check Git directory permissions. Land result unchanged.`,
    );
  }

  function header(line) {
    if (line.length > 512 || steps.size >= 256 || !line.includes("(failed)")) return;
    const match = /^([^\s=]+) (?:stdout|stderr) \(failed\):\r?$/.exec(
      stripVTControlCharacters(line),
    );
    if (match && field(match[1])) steps.add(match[1]);
  }

  function output(target, chunk) {
    if (log) {
      try {
        writeFileSync(fd, chunk);
      } catch (error) {
        log = undefined;
        landWarning(
          reporter,
          "log-incomplete",
          `! Check log incomplete (${error.code}); streaming instead. Check disk space. Land result unchanged.`,
        );
      }
    }
    if (reporter) reporter.output(target, chunk);
    else if (!compact || !log) target.write(chunk);
    const lines = ((pending.get(target) ?? "") + chunk).split("\n");
    pending.set(target, lines.pop().slice(0, 513));
    for (const line of lines) header(line);
  }

  function finish(failed) {
    try {
      if (fd !== undefined) closeSync(fd);
      if (!failed) {
        if (directory) rmSync(directory, { recursive: true, force: true });
        return [];
      }
      for (const line of pending.values()) header(line);
      const path = env.DEVKIT_LAND_FAILURE_REPORT;
      const report = path && readReport(path);
      if (reporter) {
        if (report === null) reporter.warn("invalid-report");
        return {
          ...(fd !== undefined ? { log: join(basename(directory), "check.log") } : {}),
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
      if (log) locations.push(`Full log: ${display(log)}`);
      return formatFailures(steps, report, locations);
    } catch (error) {
      landWarning(
        reporter,
        "diagnostics-unavailable",
        `! Cannot finalize check diagnostics (${error.code}); inspect ${directory}. Land result unchanged.`,
      );
      return [];
    }
  }
  return { output, finish };
}
