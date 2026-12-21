import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { parseStats, purposeOption, runPurpose } from "../purpose.mjs";

export const RUN = "Usage: devkit capacity run <phase> -- <program> [args...]";
export const STATUS = "Usage: devkit capacity status [--json]";
export const STATS = `Usage: devkit capacity stats [--days <n>] ${purposeOption} [--json]`;

export async function capacityRun(args) {
  const [phase, separator, ...command] = args;
  if (separator !== "--" || !command[0]) throw new Error(RUN);
  const purpose = runPurpose("program not started");
  const { project, phases } = loadConfig().capacity;
  if (!phases || !Object.hasOwn(phases, phase)) {
    throw new Error(
      "Unknown capacity phase. Check [capacity.phases] in devkit.toml; program not started.",
    );
  }
  const { run } = await import("./run.mjs");
  process.exitCode = await run({ project, phase, cpu: phases[phase].cpu, command, purpose });
}

export async function capacityStatus(args) {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" } } });
  const { status } = await import("./status.mjs");
  process.exitCode = await status(Boolean(values.json));
}

export async function capacityStats(args) {
  const values = parseStats(args, STATS, "json");
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 30)
    throw new Error(`Expected 1–30 whole days; history unchanged.\n${STATS}`);
  const { stats } = await import("./metrics.mjs");
  process.exitCode = await stats(days, Boolean(values.json), values.purpose);
}
