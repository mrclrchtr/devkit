import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isCapacityName } from "../config.mjs";
import { validPurpose } from "../purpose.mjs";
import { HISTORY_WARNING } from "./progress.mjs";

const day = 86_400_000;
const directory = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "devkit", "capacity");
const fileDay = (time) => new Date(time).toISOString().slice(0, 10);
const files = (root) => readdirSync(root).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name));

// Append once per request. Daily files let concurrent writers expire old data
// without locking or rewriting another checkout's current measurements.
export function appendRecord(record) {
  try {
    const root = directory();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    appendFileSync(join(root, fileDay(record.finished) + ".jsonl"), JSON.stringify(record) + "\n", {
      mode: 0o600,
    });
    const oldest = fileDay(record.finished - 30 * day);
    for (const file of files(root)) {
      if (file.slice(0, 10) < oldest) {
        try {
          unlinkSync(join(root, file));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
  } catch {
    console.warn(HISTORY_WARNING);
  }
}

function historyError(error) {
  return new Error(
    `Cannot read capacity history (${error.code}); history unchanged. Check state directory permissions and retry.`,
    { cause: error },
  );
}

function valid(row) {
  return (
    [row?.project, row?.phase].every(isCapacityName) &&
    validPurpose(row.purpose) &&
    Number.isFinite(row.finished) &&
    Number.isFinite(row.cpu) &&
    Number.isFinite(row.budget) &&
    (row.workers == null || (Number.isSafeInteger(row.workers) && row.workers > 0)) &&
    typeof row.contended === "boolean" &&
    ["land", "standalone"].includes(row.origin) &&
    ["passed", "failed", "cancelled", "timeout"].includes(row.outcome) &&
    row.measurement
  );
}

export function readHistory(days) {
  const root = directory();
  const now = Date.now();
  const since = now - days * day;
  const rows = [];
  let skipped = 0;
  let names;
  try {
    names = files(root);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw historyError(error);
  }
  for (const name of names) {
    if (name.slice(0, 10) < fileDay(since)) continue;
    let content;
    try {
      content = readFileSync(join(root, name), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw historyError(error);
    }
    for (const line of content.split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (!valid(row)) skipped++;
        else if (row.finished >= since && row.finished <= now) rows.push(row);
      } catch {
        skipped++;
      }
    }
  }
  if (skipped)
    console.warn(`Skipped ${skipped} invalid capacity records. Check the local history.`);
  return rows;
}
