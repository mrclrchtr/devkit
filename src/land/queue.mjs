/** FIFO admission for local worktrees. Only the Land Lock grants ownership. */
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// A leading newline isolates a short write from the next append. Only the
// trailing semicolon commits a ticket. Never retry a suffix or rotate the file:
// another process may already have opened it for append.
function append(path, id) {
  const fd = openSync(path, "a", 0o660);
  try {
    const record = Buffer.from(`\n${id};`);
    if (writeSync(fd, record) !== record.length) throw new Error("incomplete queue registration");
  } finally {
    closeSync(fd);
  }
}

function readOrder(path) {
  const order = new Map();
  const records = readFileSync(path, "latin1").split("\n");
  if (records[0] !== "") throw new Error("invalid queue header");
  for (const record of records.slice(1)) {
    // A crashed writer can leave any prefix of a UUID, including an empty one.
    if (
      record.length <= 36 &&
      uuid.test(record + "00000000-0000-0000-0000-000000000000".slice(record.length))
    )
      continue;
    const id = record.slice(0, -1);
    if (!record.endsWith(";") || !uuid.test(id) || order.has(id))
      throw new Error("invalid or duplicate queue ticket");
    order.set(id, order.size);
  }
  return order;
}

function active(path, id) {
  let entry;
  try {
    entry = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (
    entry?.id !== id ||
    !Number.isInteger(entry.pid) ||
    entry.pid <= 0 ||
    !Number.isFinite(Date.parse(entry.since))
  ) {
    throw new Error(`invalid queue entry ${path}`);
  }
  return entry;
}

/** Publish identity before registration, so a later ticket can never miss a live predecessor. */
export function joinQueue(directory, holder, runs) {
  const journal = join(directory, "order");
  const path = join(directory, holder.id);
  function leave() {
    try {
      rmSync(path, { force: true });
    } catch {
      // The next reader also checks for a dead process.
    }
  }
  // Poll active files, not the whole history, until another ticket arrives.
  let size = -1;
  let order;
  function pending() {
    const current = statSync(journal).size;
    if (current !== size) {
      order = readOrder(journal);
      size = current;
    }
    const entries = [];
    for (const id of readdirSync(directory)) {
      if (!uuid.test(id)) continue;
      const file = join(directory, id);
      const entry = active(file, id);
      if (!entry) continue;
      if (id !== holder.id && !runs(entry)) rmSync(file, { force: true });
      else if (order.has(id)) entries.push(entry);
    }
    if (!entries.some((entry) => entry.id === holder.id))
      throw new Error("missing queue registration");
    return entries.sort((a, b) => order.get(a.id) - order.get(b.id));
  }
  try {
    // Allow a shared repository group to participate, subject to the user's umask.
    mkdirSync(directory, { recursive: true, mode: 0o770 });
    writeFileSync(path + ".tmp", JSON.stringify(holder), { mode: 0o640 });
    renameSync(path + ".tmp", path);
    append(journal, holder.id);
    return { pending, leave };
  } catch (error) {
    leave();
    rmSync(path + ".tmp", { force: true });
    throw error;
  }
}
