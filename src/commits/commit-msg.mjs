/**
 * Check one commit message file against the shared commit-message rules
 * (`commitlint.config.mjs`) with commitlint, for the Hook Baseline's
 * `commit-msg` hook. commitlint is devkit's dependency, and pnpm links the
 * bins of direct dependencies only, so devkit starts commitlint's CLI itself.
 * The CLI, unlike the library, skips comment lines, the scissors line and
 * everything below it, and the titles Git writes (`fixup!`, merges, reverts).
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const USAGE = "Usage: devkit commit-msg <file>";

const CONFIG = fileURLToPath(new URL("commitlint.config.mjs", import.meta.url));

export function commitMsg(argv) {
  if (argv.length !== 1 || argv[0].startsWith("-")) throw new Error(USAGE);
  const [file] = argv;
  // Resolved here, not on import: bin/devkit.mjs imports every command, and a
  // missing commitlint must not break the others.
  let cli;
  try {
    cli = fileURLToPath(import.meta.resolve("@commitlint/cli/cli.js"));
  } catch (error) {
    throw new Error(
      `commitlint is not installed next to devkit (${error.message}); run the repository's install command and try again.`,
      { cause: error },
    );
  }
  const result = spawnSync(process.execPath, [cli, "--config", CONFIG, "--edit", file], {
    stdio: "inherit",
  });
  if (result.error) {
    throw new Error(
      `commitlint could not start: ${result.error.message}; run the repository's install command and try again.`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`commitlint rejects the commit message in ${file}; reword it as shown above.`);
  }
}
