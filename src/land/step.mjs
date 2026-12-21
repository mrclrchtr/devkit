/**
 * A hung step would hold the Land Lock forever, so every step has a time limit.
 */
import { CONFIG_FILE } from "../config.mjs";
import { runProcess } from "../process.mjs";

const KEPT_OUTPUT = 200_000;

export const TIMEOUT_ADVICE = `Find what hangs, or raise --timeout or land.timeout in ${CONFIG_FILE}, then run land again.`;

/**
 * Run `command` with `args`, or as a shell command line with `shell`. Returns
 * `{ status, signal, output, timedOut, interrupted, error }`; `output` is the
 * end of stdout and stderr unless `onOutput` handles both streams instead.
 */
export async function runStep(command, args, options) {
  let output = "";
  const result = await runProcess(command, args, {
    ...options,
    onOutput(stream, chunk) {
      if (options.onOutput) options.onOutput(process[stream], chunk);
      else output = (output + chunk).slice(-KEPT_OUTPUT);
    },
  });
  return { ...result, output };
}

/** Why a step was stopped, or null when it ended by itself; `limit` names the time limit. */
export function stopReason(result, limit) {
  if (result.interrupted) return `land received ${result.interrupted}`;
  if (result.timedOut) return `it did not finish within ${limit}`;
  return null;
}
