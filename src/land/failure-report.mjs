import { randomUUID } from "node:crypto";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MAX_REPORT = 256 * 1024;

export function writeFailureReport(path, report) {
  if (!report.failures.length) return;
  const bytes = Buffer.from(JSON.stringify(report));
  if (bytes.length > MAX_REPORT) return;

  // A later run may share this destination. Never expose a partial replacement.
  const temporary = join(dirname(path), `.report-${randomUUID()}`);
  try {
    writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } catch (error) {
    if (error.code !== "EEXIST") unlinkSync(temporary);
    throw error;
  }
}
