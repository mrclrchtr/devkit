import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { loadConfig } from "./config.mjs";
import { git, runGit, worktreeOf } from "./git.mjs";
import { installCommand } from "./worktree/worktree.mjs";

export const USAGE = "Usage: devkit doctor [--standard [--json]]";

export function hasActiveHook(listing) {
  return listing.split("\n").some((line) => line && !/^(?:event-)?disabled\t/.test(line));
}

function hookInstalled(hook) {
  const result = runGit(["hook", "list", hook]);
  if (result.status === 0) return hasActiveHook(result.stdout);
  // Git versions without hook list support only executable hook files.
  if (result.status !== 129 && result.status !== 1) return undefined;
  const file = git(["rev-parse", "--path-format=absolute", "--git-path", `hooks/${hook}`]);
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function available(program, ...args) {
  return spawnSync(program, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
}

export function doctor(argv, log = console.log) {
  const json = argv.length === 2 && argv.includes("--json");
  if ((argv.length === 1 || json) && argv.includes("--standard")) {
    const root = git(["rev-parse", "--show-toplevel"]);
    return import("./doctor/standard.mjs").then(({ survey }) =>
      survey(root, hookInstalled, log, json),
    );
  }
  if (argv.length) throw new Error(USAGE);
  const root = git(["rev-parse", "--show-toplevel"]);
  let failures = 0;
  function check(name, ok, advice, optional = false) {
    if (!ok && !optional) failures++;
    log(ok ? `✓ ${name}` : `${optional ? "!" : "✗"} ${name}: ${advice}`);
  }

  log(`✓ Git worktree: ${root}`);
  check("main worktree", worktreeOf("main"), "check out main in a separate worktree");
  try {
    loadConfig(root);
    log("✓ devkit.toml or defaults");
  } catch (error) {
    check("devkit.toml", false, error.message);
  }

  for (const hook of ["pre-commit", "commit-msg", "pre-push"]) {
    check(hook, hookInstalled(hook), "check the Git hook configuration and run mise run hooks");
  }
  let commitlint = false;
  try {
    commitlint = existsSync(fileURLToPath(import.meta.resolve("@commitlint/cli/cli.js")));
  } catch {
    // A missing dependency must not hide the rest of the report.
  }
  check("commitlint", commitlint, "reinstall devkit and its dependencies");
  check("mise", available("mise", "--version"), "install mise and check PATH");
  for (const tool of ["hk", "gitleaks"]) {
    check(tool, available("mise", "which", tool), `pin ${tool} in mise and run mise install`);
  }
  const manager = installCommand(root)?.split(" ")[0];
  if (manager) check(manager, available(manager, "--version"), `install ${manager} and check PATH`);
  check("lsof", available("lsof", "-v"), "install lsof before removing worktrees", true);
  check(
    "GitHub authentication",
    available("gh", "auth", "status", "--hostname", "github.com"),
    "check connectivity and run gh auth login before using GitHub commands",
    true,
  );
  if (failures)
    throw new Error(
      "Setup incomplete; nothing changed. Fix the errors above and rerun devkit doctor.",
    );
}
