import { runWithRelay } from "./relay.mjs";

/** Relay capacity notices without taking over child launch or cancellation. */
export function withCapacityProgress(run, { env = process.env, report = console.error } = {}) {
  return runWithRelay(run, env, report, {
    directory: undefined,
    prefix: "devkit-capacity-progress",
    warn: (error, directory) => {
      if (directory) {
        console.error(
          `Cannot remove capacity progress directory (${error.code}); check result unchanged. Remove ${directory} if it remains.`,
        );
      } else {
        console.error(
          `Cannot create capacity progress file (${error.code}); check continues without live notices. Check temporary directory permissions.`,
        );
      }
    },
  });
}
