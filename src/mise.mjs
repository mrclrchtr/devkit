import { spawnSync } from "node:child_process";

import { tail } from "./text.mjs";

/**
 * Run a tool of the repository's mise configuration in `cwd` and return the
 * spawn result; only a mise that cannot start throws.
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string> }} [options]
 */
export function miseExec(args, { cwd, env } = {}) {
  const result = spawnSync("mise", ["exec", "--", ...args], {
    cwd,
    env: env && { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`mise could not start: ${result.error.message}.`);
  return result;
}

/** The end of a failed tool run's output, bounded for an error message. */
export const outputTail = (result) => tail(`${result.stdout}\n${result.stderr}`, 20);
