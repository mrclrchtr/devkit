#!/usr/bin/env node
import { USAGE as LAND_USAGE, land } from "../src/land/land.mjs";

const COMMANDS = { land };
const USAGE = [
  "Usage: devkit <command> [options]",
  "",
  "Commands:",
  `  ${LAND_USAGE.replace("Usage: ", "")}`,
].join("\n");

const [command, ...args] = process.argv.slice(2);
try {
  const run = COMMANDS[command];
  if (!run) throw new Error(USAGE);
  await run(args);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
