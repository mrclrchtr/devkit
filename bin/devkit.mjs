#!/usr/bin/env node
import { readFileSync } from "node:fs";

import { commitsCheck, USAGE as COMMITS_CHECK_USAGE } from "../src/commits/check.mjs";
import { commitMsg, USAGE as COMMIT_MSG_USAGE } from "../src/commits/commit-msg.mjs";
import { docsLinks, USAGE as DOCS_LINKS_USAGE } from "../src/docs/links.mjs";
import { runFailures, USAGE as RUN_FAILURES_USAGE } from "../src/github/run-failures.mjs";
import { runWatch, USAGE as RUN_WATCH_USAGE } from "../src/github/run-watch.mjs";
import { land, USAGE as LAND_USAGE } from "../src/land/land.mjs";
import { releaseCreate, USAGE as CREATE_USAGE } from "../src/release/create.mjs";
import { releasePlanCommand, USAGE as PLAN_USAGE } from "../src/release/plan.mjs";
import { releasePrepare, USAGE as PREPARE_USAGE } from "../src/release/prepare.mjs";
import { releasePublish, USAGE as PUBLISH_USAGE } from "../src/release/publish.mjs";
import { ADD_USAGE, addWorktree, REMOVE_USAGE, removeWorktree } from "../src/worktree/worktree.mjs";

// Command path → [run, usage]. The longest path that starts the arguments wins.
/** @type {Record<string, [run: (argv: string[]) => unknown, usage: string]>} */
const COMMANDS = {
  "worktree add": [addWorktree, ADD_USAGE],
  "worktree remove": [removeWorktree, REMOVE_USAGE],
  land: [land, LAND_USAGE],
  "commit-msg": [commitMsg, COMMIT_MSG_USAGE],
  "commits check": [commitsCheck, COMMITS_CHECK_USAGE],
  "docs links": [docsLinks, DOCS_LINKS_USAGE],
  "github run failures": [runFailures, RUN_FAILURES_USAGE],
  "github run watch": [runWatch, RUN_WATCH_USAGE],
  "release prepare": [releasePrepare, PREPARE_USAGE],
  "release plan": [releasePlanCommand, PLAN_USAGE],
  "release create": [releaseCreate, CREATE_USAGE],
  "release publish": [releasePublish, PUBLISH_USAGE],
};
const USAGE = [
  "Usage: devkit <command> [options]",
  "       devkit --version",
  "",
  "Commands:",
  ...Object.values(COMMANDS).map(([, usage]) => `  ${usage.replace("Usage: ", "")}`),
].join("\n");

const argv = process.argv.slice(2);
try {
  if (argv[0] === "--version") {
    // Read, not imported: JSON modules warn on stderr before Node.js 22.12, which engines allows.
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    console.log(version);
  } else {
    const path = Object.keys(COMMANDS)
      .filter((path) => `${argv.join(" ")} `.startsWith(`${path} `))
      .sort((a, b) => b.length - a.length)[0];
    if (!path) throw new Error(USAGE);
    await COMMANDS[path][0](argv.slice(path.split(" ").length));
  }
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
