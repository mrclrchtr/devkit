import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export function privateLog(common, prefix, filename, warn) {
  let directory;
  let fd;
  try {
    directory = mkdtempSync(join(resolve(common), prefix));
    fd = openSync(join(directory, filename), "wx", 0o600);
  } catch (error) {
    warn("log-unavailable", error);
  }

  // Keep the relative path for diagnostics even if writing stops partway through.
  let available = fd !== undefined;
  return {
    directory,
    path: available ? join(basename(directory), filename) : undefined,
    get available() {
      return available;
    },
    write(chunk) {
      if (!available) return;
      try {
        writeFileSync(fd, chunk);
      } catch (error) {
        available = false;
        warn("log-incomplete", error);
      }
    },
    finish(failed) {
      try {
        if (fd !== undefined) closeSync(fd);
        if (!failed && directory) rmSync(directory, { recursive: true, force: true });
        return true;
      } catch (error) {
        warn("diagnostics-unavailable", error);
        return false;
      }
    },
  };
}

// A child can write a single line of arbitrary length.
export function logChunks(stream, text, send) {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 4096, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    send({ type: "log", stream, text: text.slice(start, end) });
    start = end;
  }
}
