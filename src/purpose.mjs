import { parseArgs } from "node:util";

const purposes = ["verification", "diagnostic", "benchmark"];
export const purposeOption = `[--purpose <${purposes.join("|")}>]`;

// Only a missing marker denotes legacy verification. Never promote malformed data.
export function validPurpose(value) {
  return value === undefined || purposes.includes(value);
}

export function runPurpose(unchanged) {
  const value = process.env.DEVKIT_CAPACITY_PURPOSE;
  if (!validPurpose(value)) {
    const message = `Invalid DEVKIT_CAPACITY_PURPOSE; ${unchanged}. Use ${purposes.join(", ")} or unset it.`;
    throw Object.assign(new Error(message), { failure: { message } });
  }
  return value ?? "verification";
}

export function parseStats(args, usage, extraOptions = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        ...extraOptions,
        json: { type: "boolean" },
        days: { type: "string", default: "14" },
        purpose: { type: "string", default: "verification" },
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}; history unchanged.\n${usage}`, { cause: error });
  }
  if (!validPurpose(values.purpose))
    throw new Error(`Invalid --purpose; history unchanged. Choose ${purposes.join(", ")}.`);
  return values;
}

export function selectPurpose(history, purpose = "verification") {
  const excluded = Object.fromEntries(purposes.filter((p) => p !== purpose).map((p) => [p, 0]));
  const rows = history.filter(({ purpose: current = "verification" }) => {
    if (current === purpose) return true;
    if (Object.hasOwn(excluded, current)) excluded[current]++;
    return false;
  });
  return { rows, excluded };
}

export function printPurpose(log, purpose, excluded) {
  log(`Purpose: ${purpose}`);
  const counts = Object.entries(excluded).map(([name, count]) => `${name} ${count}`);
  log(`Excluded: ${counts.join(", ")}. Use --purpose <name> to inspect another purpose.`);
}
