import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { TextDecoder } from "node:util";

import { isSafeNotice, MAX_NOTICE_CHARS, PROGRESS_ENV } from "./progress.mjs";

// Reporting must never change the check's result or prevent cleanup.
function bestEffort(action) {
  try {
    action();
  } catch {
    // The channel or the caller's reporter may be unavailable.
  }
}

function reader(fd, report) {
  const chunk = Buffer.alloc(64 * 1024);
  const line = Buffer.alloc(MAX_NOTICE_CHARS * 4);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let offset = 0;
  let length = 0;

  function consume(bytes) {
    for (const byte of bytes) {
      if (byte !== 10) {
        // Keep the overflow marker until LF, even across reads.
        if (length < line.length) line[length] = byte;
        length++;
        continue;
      }
      if (length <= line.length) {
        bestEffort(() => {
          const message = decoder.decode(line.subarray(0, length));
          if (isSafeNotice(message)) report(message);
        });
      }
      length = 0;
    }
  }

  return function relay(final = false) {
    bestEffort(() => {
      // Bound the final drain even if a descendant keeps appending.
      const end = fstatSync(fd).size;
      while (offset < end) {
        const count = readSync(fd, chunk, 0, Math.min(chunk.length, end - offset), offset);
        if (!count) break;
        offset += count;
        consume(chunk.subarray(0, count));
        if (!final) break;
      }
    });
  };
}

export async function runWithRelay(run, env, report, { directory, prefix, warn }) {
  if (env[PROGRESS_ENV]) return run(env);
  let owner;
  let path;
  let fd;
  try {
    // Removing the directory prevents late writers from recreating the file.
    owner = mkdtempSync(resolve(directory ?? tmpdir(), `${prefix}-`));
    path = resolve(owner, "progress");
    fd = openSync(path, "wx+", 0o600);
  } catch (error) {
    if (owner) bestEffort(() => rmdirSync(owner));
    bestEffort(() => warn(error));
    return run(env);
  }

  function cleanup() {
    bestEffort(() => closeSync(fd));
    try {
      rmSync(path, { force: true });
      rmdirSync(owner);
    } catch (error) {
      bestEffort(() => warn(error, owner));
    }
  }

  process.once("exit", cleanup);
  let timer;
  try {
    const relay = reader(fd, report);
    timer = setInterval(relay, 100).unref();
    try {
      return await run({ ...env, [PROGRESS_ENV]: path });
    } finally {
      clearInterval(timer);
      relay(true);
    }
  } finally {
    process.off("exit", cleanup);
    cleanup();
  }
}
