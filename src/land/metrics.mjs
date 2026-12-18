import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";

import { landWarning } from "./output.mjs";

export function isMetric(value) {
  return (
    typeof value?.name === "string" &&
    /^[A-Za-z0-9:._-]{1,80}$/.test(value.name) &&
    Number.isSafeInteger(value.durationMs) &&
    value.durationMs >= 0 &&
    typeof value.reused === "boolean"
  );
}

function warn(reporter, action, reason) {
  landWarning(
    reporter,
    "metrics-unavailable",
    `! Cannot ${action} land metrics (${reason}); land result unchanged. Check the report size and Git common directory permissions.`,
  );
}

export function openMetrics(common, reporter) {
  try {
    // Keep the original descriptor: never follow a replacement path after the check.
    const path = join(common, `devkit-land-${randomUUID()}.tmp`);
    return { path, reporter, fd: openSync(path, "wx+", 0o600) };
  } catch (error) {
    warn(reporter, "create", error.code);
    return undefined;
  }
}

export function collectMetrics({ path, fd, reporter }) {
  try {
    const { size } = fstatSync(fd);
    if (!size) return undefined;
    if (size > 256 * 1024) {
      warn(reporter, "read", "over 256 KiB");
      return undefined;
    }
    const buffer = Buffer.alloc(size);
    const bytes = readSync(fd, buffer, 0, size, 0);
    const metrics = [];
    for (const line of buffer.toString("utf8", 0, bytes).split("\n")) {
      if (!line) continue;
      try {
        const value = JSON.parse(line);
        if (!isMetric(value)) continue;
        const { name, durationMs, reused } = value;
        metrics.push({ name, durationMs, reused });
      } catch {
        // A broken line from one reporter must not discard other checks.
      }
    }
    return metrics;
  } catch (error) {
    warn(reporter, "read", error.code);
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      warn(reporter, "close", error.code);
    }
    try {
      rmSync(path, { force: true });
    } catch (error) {
      warn(reporter, "remove", error.code);
    }
  }
}
