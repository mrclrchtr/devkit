import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { isCapacityName } from "../config.mjs";
import { notice, PROGRESS_ENV } from "./progress.mjs";

const execute = promisify(execFile);

const noReservation = "No capacity reservation was made.";

// Pitchfork exposes the full worker command. Only put public labels on it.
export function label({ project, checkout, phase, id }) {
  for (const [field, value] of Object.entries({ project, checkout, phase, id })) {
    if (!isCapacityName(value))
      throw new Error(
        `Invalid capacity ${field} label. ${noReservation} Use short ASCII identifiers.`,
      );
  }
  return (
    "dkcap1_" + Buffer.from(JSON.stringify([project, checkout, phase, id])).toString("base64url")
  );
}

function decode(text) {
  const match = /(?:^|\s)dkcap1_([A-Za-z0-9_-]{1,320})$/.exec(text);
  if (!match) return null;
  try {
    const values = JSON.parse(Buffer.from(match[1], "base64url").toString());
    if (Array.isArray(values) && values.length === 4 && values.every(isCapacityName)) {
      const [project, checkout, phase, id] = values;
      return { project, checkout, phase, id };
    }
  } catch {
    // A foreign command can end in anything, including a malformed token.
  }
  return null;
}

function invalidSnapshot() {
  return new Error(
    `Pitchfork returned an invalid resource snapshot. ${noReservation} Check the supervisor supports pitchfork resources --json.`,
  );
}

function reservation(item) {
  const { holder, request } = item ?? {};
  const { cpu, memory = 0 } = request ?? {};
  if (!Number.isFinite(cpu) || cpu < 0 || !Number.isSafeInteger(memory) || memory < 0)
    throw invalidSnapshot();
  const exec = holder?.Exec;
  if (Number.isSafeInteger(exec?.pid) && exec.pid > 0 && typeof exec.label === "string") {
    const own = decode(exec.label);
    return own
      ? { kind: "own", ...own, cpu, memory }
      : { kind: "foreign", type: "exec", pid: exec.pid, cpu, memory };
  }
  if (holder?.Daemon) return { kind: "foreign", type: "daemon", cpu, memory };
  throw invalidSnapshot();
}

export async function snapshot({ polling = false } = {}) {
  let stdout;
  try {
    ({ stdout } = await execute("pitchfork", ["resources", "--json"], {
      timeout: 5000,
      killSignal: "SIGKILL",
    }));
  } catch (error) {
    // Even error output may contain foreign commands or environment values.
    const reason =
      error.code === "ENOENT" ? "Pitchfork not found on PATH" : "Cannot read Pitchfork resources";
    throw new Error(
      `${reason}. ${noReservation} Install Pitchfork with resource reservations and check the running supervisor.`,
      { cause: error },
    );
  }
  let raw;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw invalidSnapshot();
  }
  const budget = raw?.budget?.cpu;
  if (!Number.isFinite(budget) || budget <= 0) {
    const hint =
      "Pitchfork has no positive CPU budget. " +
      "Run devkit capacity status in the same environment as the failing check and compare it with your normal shell. " +
      "An overridden HOME or a different Pitchfork state directory can select a different supervisor.";
    if (!polling && process.env[PROGRESS_ENV]) notice(hint);
    throw new Error(
      `${hint} ${noReservation} If the intended supervisor has no budget, configure settings.supervisor.resources.cpu in the user config and check the live supervisor.`,
    );
  }
  if (!Array.isArray(raw.granted) || !Array.isArray(raw.queued)) throw invalidSnapshot();
  return {
    budget,
    holders: raw.granted.map(reservation),
    queue: raw.queued.map((entry, index) => ({ ...reservation(entry), position: index + 1 })),
  };
}

function name(entry) {
  if (entry.kind === "own") return [entry.project, entry.checkout, entry.phase].join("/");
  return entry.pid ? `exec (pid ${entry.pid})` : "daemon";
}

function amount({ cpu, memory }) {
  return `${cpu} cpu` + (memory ? `, ${memory / 2 ** 30} GiB` : "");
}

export function waiting({ holders, queue }, id) {
  const wanted = decode(id)?.id ?? id;
  const own = queue.find((entry) => entry.id === wanted);
  if (own) {
    const held = holders.map((entry) => `${name(entry)} ${amount(entry)}`).join(", ");
    return `Waiting for capacity: position ${own.position} of ${queue.length} for ${name(own)}${held ? "; held by " + held : ""}.`;
  }
  const running = holders.find((entry) => entry.id === wanted);
  return running
    ? `Running ${name(running)} with ${amount(running)} reserved.`
    : "Waiting for capacity.";
}

export async function status(json) {
  const current = await snapshot();
  if (json) console.log(JSON.stringify(current));
  else {
    console.log(`Capacity budget: ${current.budget} cpu`);
    for (const [title, entries] of [
      ["Holding", current.holders],
      ["Waiting", current.queue],
    ]) {
      if (!entries.length) continue;
      console.log(title + ":");
      for (const entry of entries)
        console.log(
          `  ${entry.position ? entry.position + ". " : ""}${name(entry)}  ${amount(entry)}`,
        );
    }
  }
  return 0;
}
