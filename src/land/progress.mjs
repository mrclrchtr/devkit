/**
 * Relay sanitized progress notices of a buffered check to land's visible
 * output. Land creates a private file and passes its path to the check, so
 * notices bypass a check that buffers its own output.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";

import { isSafeNotice, notice, PROGRESS_ENV } from "../capacity/progress.mjs";
import { landWarning } from "./output.mjs";

const MAX_PENDING_BYTES = 8192;

export function openLandProgress(common, log, reporter) {
  const path = join(common, `devkit-land-progress-${randomUUID()}.tmp`);
  try {
    return {
      path,
      fd: openSync(path, "wx+", 0o600),
      offset: 0,
      pending: Buffer.alloc(0),
      log,
      reporter,
    };
  } catch (error) {
    landWarning(
      reporter,
      "progress-unavailable",
      `! Cannot create the land progress path (${error.code}); capacity notices from a buffered check may wait until it ends. Land result unchanged. Check Git common directory permissions.`,
    );
    return undefined;
  }
}

function emit(progress, line) {
  // Also forward to a wrapping runner that set its own progress path.
  if (process.env[PROGRESS_ENV]) notice(line);
  progress.log(line);
}

export function relayLandProgress(progress) {
  if (!progress) return;
  try {
    const { size } = fstatSync(progress.fd);
    if (size > progress.offset) {
      const buffer = Buffer.alloc(Math.min(size - progress.offset, 64 * 1024));
      const bytes = readSync(progress.fd, buffer, 0, buffer.length, progress.offset);
      if (bytes > 0) {
        progress.offset += bytes;
        const chunk = buffer.subarray(0, bytes);
        progress.pending = progress.pending.length
          ? Buffer.concat([progress.pending, chunk])
          : chunk;
      }
    }
  } catch {
    return;
  }
  let start = 0;
  let end;
  while ((end = progress.pending.indexOf(0x0a, start)) !== -1) {
    const line = progress.pending.toString("utf8", start, end);
    if (isSafeNotice(line)) emit(progress, line);
    start = end + 1;
  }
  progress.pending = progress.pending.subarray(start);
  if (progress.pending.length > MAX_PENDING_BYTES) progress.pending = Buffer.alloc(0);
}

export function closeLandProgress(progress) {
  if (!progress) return;
  relayLandProgress(progress);
  const rest = progress.pending.toString("utf8");
  if (isSafeNotice(rest)) emit(progress, rest);
  progress.pending = Buffer.alloc(0);
  try {
    closeSync(progress.fd);
  } catch {
    // The check already ended; cleanup must not decide its result.
  }
  try {
    rmSync(progress.path, { force: true });
  } catch (error) {
    landWarning(
      progress.reporter,
      "progress-cleanup",
      `! Cannot remove the land progress path (${error.code}); Land result unchanged. Remove ${progress.path} if it remains.`,
    );
  }
}
