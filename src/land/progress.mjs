import { runWithRelay } from "../capacity/relay.mjs";
import { landWarning } from "./output.mjs";

export function withLandProgress(run, env, common, log, reporter) {
  return runWithRelay(run, env, log, {
    directory: common,
    prefix: "devkit-land-progress",
    warn(error, directory) {
      if (directory) {
        landWarning(
          reporter,
          "progress-cleanup",
          `! Cannot remove the land progress path (${error.code}); Land result unchanged. Remove ${directory} if it remains.`,
        );
      } else {
        landWarning(
          reporter,
          "progress-unavailable",
          `! Cannot create the land progress path (${error.code}); capacity notices from a buffered check may wait until it ends. Land result unchanged. Check Git common directory permissions.`,
        );
      }
    },
  });
}
