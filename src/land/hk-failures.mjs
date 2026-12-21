import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
} from "node:fs";
import { join } from "node:path";

import { CAPACITY_TIMEOUT, HISTORY_WARNING } from "../capacity/progress.mjs";

const MAX_STEP_BYTES = 256 * 1024;
const capacityTimeout = `✗ ${CAPACITY_TIMEOUT}`;

// Only emit numbers from one complete, internally consistent reporter summary.
// A diff, test name or exception must never become part of the diagnosis.
export function stepDetail(body) {
  const output = body.replaceAll("\r\n", "\n").trim();
  if (output === capacityTimeout || output === HISTORY_WARNING + "\n" + capacityTimeout)
    return "capacity timeout — program not started";
  if (output.includes(capacityTimeout) || output.match(/^(?:ℹ tests | *\d+ pass$)/gm)?.length !== 1)
    return "failed";
  let counts;
  const node =
    /^ℹ tests (\d+)\nℹ suites \d+\nℹ pass (\d+)\nℹ fail (\d+)\nℹ cancelled (\d+)\nℹ skipped (\d+)\nℹ todo (\d+)\nℹ duration_ms \d+(?:\.\d+)?$/m.exec(
      output,
    );
  if (node) counts = node.slice(1).map(Number);
  else {
    const bun =
      /^ *(\d+) pass\n(?: *(\d+) skip\n)?(?: *(\d+) todo\n)? *(\d+) fail\n(?: *\d+ (?:errors?|expect\(\) calls?|snapshots?)\n)*Ran (\d+) tests? across \d+ files?\. \[\d+(?:\.\d+)?(?:ms|s)\]$/m.exec(
        output,
      );
    if (bun && output.endsWith(bun[0])) {
      const [, passed, skipped = "0", todo = "0", failed, total] = bun;
      counts = [total, passed, failed, skipped, todo].map(Number);
    }
  }
  if (!counts?.every(Number.isSafeInteger)) return "failed";
  const [total, passed, failed, ...other] = counts;
  if (!failed || passed + failed + other.reduce((a, b) => a + b, 0) !== total) return "failed";
  return `${failed} failed, ${passed} passed`;
}

function readStep(directory, name) {
  const fd = openSync(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return;
    const large = stat.size > MAX_STEP_BYTES;
    const bytes = Buffer.alloc(large ? 512 : stat.size);
    if (readSync(fd, bytes) !== bytes.length) return;
    const text = bytes.toString();
    const header = /^([a-zA-Z0-9._@:/ -]{1,200}) (?:stdout|stderr|output) \(failed\):\r?\n/.exec(
      text,
    );
    if (!header || decodeURIComponent(name) !== `${header[1]}.log`) return;
    return [header[1], large ? "failed" : stepDetail(text.slice(header[0].length))];
  } finally {
    closeSync(fd);
  }
}

// hk replaces these files on every run. Only inspect a directory allocated by
// this check, never the checkout's shared output or a user-supplied path.
export function hkFailures(directory, steps) {
  try {
    if (!lstatSync(directory).isDirectory()) return;
    const dir = opendirSync(directory);
    try {
      for (let i = 0; i < 256; i++) {
        const entry = dir.readSync();
        if (!entry) break;
        if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
        try {
          const result = readStep(directory, entry.name);
          if (result) steps.set(result[0], result[1]);
        } catch {
          // A malformed or vanished file does not invalidate its siblings.
        }
      }
    } finally {
      dir.closeSync();
    }
  } catch {
    // Missing or unreadable step logs leave the original evidence intact.
  }
}
