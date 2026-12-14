import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";

export function isMetric(value) {
  return (
    typeof value?.name === "string" &&
    /^[A-Za-z0-9:._-]{1,80}$/.test(value.name) &&
    Number.isSafeInteger(value.durationMs) &&
    value.durationMs >= 0 &&
    typeof value.reused === "boolean"
  );
}

function warn(action, reason) {
  console.warn(
    `! Cannot ${action} land metrics (${reason}); land result unchanged. Check the report size and Git common directory permissions.`,
  );
}

export function openMetrics(common) {
  try {
    // Keep the original descriptor: never follow a replacement path after the check.
    const path = join(common, `devkit-land-${randomUUID()}.tmp`);
    return { path, fd: openSync(path, "wx+", 0o600) };
  } catch (error) {
    warn("create", error.code);
    return undefined;
  }
}

export function collectMetrics({ path, fd }) {
  try {
    const { size } = fstatSync(fd);
    if (!size) return undefined;
    if (size > 256 * 1024) {
      warn("read", "over 256 KiB");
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
    warn("read", error.code);
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      warn("close", error.code);
    }
    try {
      rmSync(path, { force: true });
    } catch (error) {
      warn("remove", error.code);
    }
  }
}
