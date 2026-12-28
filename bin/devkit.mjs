#!/usr/bin/env node
import { readFileSync } from "node:fs";

import {
  capacityRun,
  capacityStats,
  capacityStatus,
  RUN,
  STATS,
  STATUS,
} from "../src/capacity/index.mjs";
import { commitsCheck, USAGE as COMMITS_CHECK_USAGE } from "../src/commits/check.mjs";
import { commitMsg, USAGE as COMMIT_MSG_USAGE } from "../src/commits/commit-msg.mjs";
import { docsLinks, USAGE as DOCS_LINKS_USAGE } from "../src/docs/links.mjs";
import { doctor, USAGE as DOCTOR_USAGE } from "../src/doctor.mjs";
import { runFailures, USAGE as RUN_FAILURES_USAGE } from "../src/github/run-failures.mjs";
import { runWatch, USAGE as RUN_WATCH_USAGE } from "../src/github/run-watch.mjs";
import { land, USAGE as LAND_USAGE } from "../src/land/land.mjs";
import { landStats, USAGE as STATS_USAGE } from "../src/land/stats.mjs";
import { releaseCreate, USAGE as CREATE_USAGE } from "../src/release/create.mjs";
import { releasePlanCommand, USAGE as PLAN_USAGE } from "../src/release/plan.mjs";
import { releasePrepare, USAGE as PREPARE_USAGE } from "../src/release/prepare.mjs";
import { releasePublish, USAGE as PUBLISH_USAGE } from "../src/release/publish.mjs";
import {
  ADD_USAGE,
  addWorktree,
  BEHIND_USAGE,
  behindMain,
  LIST_USAGE,
  listCommand,
  REMOVE_USAGE,
  removeWorktree,
  SETUP_USAGE,
  setupWorktree,
  STATUS_USAGE,
  statusCommand,
} from "../src/worktree/worktree.mjs";

/** @type {Record<string, [run: (argv: string[]) => unknown, usage: string, help: string]>} */
const COMMANDS = {
  "capacity run": [capacityRun, RUN, "Reserve capacity for one local phase and run its program."],
  "capacity status": [
    capacityStatus,
    STATUS,
    "Show machine capacity, holders and queue.\nUse --json for structured output.",
  ],
  "capacity stats": [
    capacityStats,
    STATS,
    "Compare local capacity profiles.\n--days sets the lookback (1–30 days, default 14). --purpose filters requests by purpose (default verification). --json prints the report as JSON.",
  ],
  doctor: [
    doctor,
    DOCTOR_USAGE,
    "Diagnose local tools, configuration, Git hooks and GitHub authentication.\n--standard surveys repository settings and versions instead. Add --json for one structured survey including original configuration values.",
  ],
  status: [
    statusCommand,
    STATUS_USAGE,
    "Show local changes, divergence from main, overlapping files and the land lock.\nUse --json for structured output.",
  ],
  "worktree list": [
    listCommand,
    LIST_USAGE,
    "List worktrees, branches and local changes.\nUse --json for structured output.",
  ],
  "worktree setup": [
    setupWorktree,
    SETUP_USAGE,
    "Repeat installation and setup in the current numbered worktree. --compact keeps child output in a private log on failure.",
  ],
  "worktree add": [
    addWorktree,
    ADD_USAGE,
    "Create and initialize a numbered worktree. --base selects its starting commit. --json prints one result; --jsonl streams progress and the result. --compact suppresses child output and retains a private log on failure.",
  ],
  "worktree remove": [
    removeWorktree,
    REMOVE_USAGE,
    "Remove a landed worktree. --force discards changes and unlanded commits.",
  ],
  "worktree behind": [
    behindMain,
    BEHIND_USAGE,
    "Compare with local main. --fail exits 1 when behind; --json includes overlapping files.",
  ],
  "land stats": [
    landStats,
    STATS_USAGE,
    "Summarize local land attempts across worktrees.\n--days sets the lookback (default 14). --purpose filters by purpose (default verification). --attempts includes individual invocations. --json prints the report as JSON.",
  ],
  land: [
    land,
    LAND_USAGE,
    `Rebase onto local main, check the final tip and fast-forward main.

  --dry-run          Preview all reversal matches without locking, rebasing or running hooks or checks.
  --plan             Really rebase unless --no-rebase is set. Run hooks but skip the final check and fast-forward.
  --expect <n>       Expect n intended commits (default 1, unrestricted in --dry-run).
  --each <command>   Run a command after each rebased commit.
  --no-rebase        Require current main and stop if it moves. Incompatible with --each.
  --allow-undo       Permit all reversals of recent main commits.
  --allow-undo-commit <sha>
                     Permit reversing one main commit (unique ID, 4+ hex digits). Repeat per commit.
  --json             Print the final result as JSON.
  --jsonl            Stream progress, check logs and the result as JSON Lines.
  --compact          Keep check output in a log instead of streaming it.
  --retries <n>      Retry if main prevents fast-forward (default 1, none with --no-rebase).
  --timeout <min>    Limit each step in minutes.
  --also <name>      Add a named check to land.selection. Repeat for more checks.
  --full             Add full coverage to land.selection without dropping extras.
  -- <command...>    Override land.check only without selection; quote a shell command as one argument.

Examples:
  devkit land
  devkit land --expect 2
  devkit land --expect 2 -- pnpm verify`,
  ],
  "commit-msg": [
    commitMsg,
    COMMIT_MSG_USAGE,
    "Check a commit message file against Conventional Commits rules.",
  ],
  "commits check": [
    commitsCheck,
    COMMITS_CHECK_USAGE,
    "Check commits after --from through --to (default HEAD). --strict rejects missing history.\nUse --json for structured output.",
  ],
  "docs links": [
    docsLinks,
    DOCS_LINKS_USAGE,
    "Check Markdown links and repository paths in the given files or the repository.",
  ],
  "ci inspect": [
    async (args) => (await import("../src/github/ci-inspect.mjs")).ciInspect(args),
    "Usage: devkit ci inspect <job-url> [--compare <attempt|previous-success>] [--step <number>] [--json]",
    [
      "Inspect the linked GitHub Actions job, not the latest attempt. Metadata only by default.",
      "  --compare <n>             Compare with attempt n of the same run.",
      "  --compare previous-success  Search earlier attempts, then up to 10 older runs of",
      "                            the same workflow and branch for a successful job.",
      "  --step <number>           Analyze hk markers in this job's step log (8 MiB maximum).",
      "                            Show up to 20 unmatched starts, not proof of a hang.",
      "                            Missing or truncated logs are inconclusive.",
      "  --json                    Print JSON instead of text. Unknown values are null.",
      "",
      "Examples:",
      "  devkit ci inspect https://github.com/owner/repo/actions/runs/123/job/456 --compare 2",
      "  devkit ci inspect https://github.com/owner/repo/actions/runs/123/job/456 --compare previous-success --step 8 --json",
    ].join("\n"),
  ],
  "ci stats": [
    async (args) => (await import("../src/github/ci-stats.mjs")).ciStats(args),
    "Usage: devkit ci stats --workflow <file|id> [--limit <n>] [--run <id>] [--json]",
    [
      "Compare GitHub Actions job and step durations using read-only gh access.",
      "  --workflow  Required workflow file name or numeric ID, including with --run.",
      "  --limit     Sample the latest 1–100 completed runs (default 20, latest attempts).",
      "  --run       Compare a completed run with earlier history, largest delays first.",
      "  --json      Print JSON instead of text. Unknown values are null.",
      "",
      "Only successful observations with valid times count toward median, p95 and max.",
      "Runner labels identify groups. Summed job minutes are not charges or elapsed time.",
      "",
      "Examples:",
      "  devkit ci stats --workflow checks.yml --limit 30",
      "  devkit ci stats --workflow checks.yml --run 123456 --json",
    ].join("\n"),
  ],
  "github issues publish": [
    async (args) => (await import("../src/github/issues-publish.mjs")).publish(args),
    "Usage: devkit github issues publish <batch.json> [--dry-run | --resume] | --schema",
    'Publish sub-issues in dependency order.\n--dry-run validates and previews the batch without writing. --resume continues a failed batch with the same inputs. --schema prints the JSON Schema.\nExample: {"parent":42,"issues":[{"key":"setup","title":"Setup"}]}\nPut each body in <key>.md beside the batch (here setup.md).',
  ],
  "github run failures": [
    runFailures,
    RUN_FAILURES_USAGE,
    "Show failed job excerpts. --attempt selects a run attempt.",
  ],
  "github run watch": [
    runWatch,
    RUN_WATCH_USAGE,
    "Wait for a run by ID or commit.\nWithout a run ID, watch --workflow (default ci.yml) for --commit (default HEAD). Poll every --interval seconds (default 30). Exit 2 after --timeout minutes (default 30) if still running. --json prints the result; --jsonl streams progress and the result.",
  ],
  "release prepare": [
    releasePrepare,
    PREPARE_USAGE,
    "Draft version and release notes.\n--unit selects npm or pkl. --version specifies the release version. --dry-run previews changes without writing files.",
  ],
  "release plan": [
    releasePlanCommand,
    PLAN_USAGE,
    "Select release steps for the current GitHub Actions event.",
  ],
  "release create": [
    releaseCreate,
    CREATE_USAGE,
    "Create the GitHub release for the Release Commit identified by --sha.",
  ],
  "release publish": [
    releasePublish,
    PUBLISH_USAGE,
    "Publish the packages of the Release Commit identified by --sha. --check validates without publishing.",
  ],
};

function commands(prefix = "") {
  return Object.entries(COMMANDS)
    .filter(([name]) => name.startsWith(prefix))
    .map(([, [, usage, help]]) => `  ${usage.replace("Usage: ", "")}\n    ${help.split("\n")[0]}`);
}

const USAGE = [
  "Usage: devkit <command> [options]",
  "       devkit <command> --help",
  "       devkit --version",
  "",
  "Commands:",
  ...commands(),
].join("\n");
const HELP = ["--help", "-h"];

const argv = process.argv.slice(2);
// A nested land must not pass the outer check's file to its hooks or checks.
if (argv[0] === "land") {
  delete process.env.DEVKIT_LAND_METRICS_FILE;
  delete process.env.DEVKIT_LAND_CAPACITY_FILE;
  delete process.env.DEVKIT_LAND_ROUND;
  delete process.env.DEVKIT_LAND_PHASE;
  delete process.env.DEVKIT_LAND_STEP_ID;
  delete process.env.DEVKIT_LAND_FAILURE_REPORT;
}
try {
  if (argv.length === 0 || HELP.includes(argv[0])) {
    console.log(USAGE);
  } else if (argv[0] === "--version") {
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    console.log(version);
  } else {
    const path = Object.keys(COMMANDS).find((name) =>
      name.split(" ").every((word, i) => argv[i] === word),
    );
    if (path) {
      const [run, usage, help] = COMMANDS[path];
      const args = argv.slice(path.split(" ").length);
      // Arguments after -- belong to another program.
      const separator = args.indexOf("--");
      const options = separator === -1 ? args : args.slice(0, separator);
      if (options.some((arg) => HELP.includes(arg))) console.log(`${usage}\n\n${help}`);
      else await run(args);
    } else {
      const group = argv.slice(0, -1).join(" ");
      const matches = commands(group + " ");
      if (!HELP.includes(argv[argv.length - 1]) || !matches.length) throw new Error(USAGE);
      console.log([`Usage: devkit ${group} <command> [options]`, "", ...matches].join("\n"));
    }
  }
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
