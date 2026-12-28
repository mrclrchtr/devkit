import { parse } from "smol-toml";

import { CONFIG_FILE, parseConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";
import { refusal } from "./commit-checks.mjs";
import { assertMergeReady, MainMovedError } from "./fast-forward.mjs";
import { matchesInput, selectChecks } from "./selection.mjs";
import { TIMEOUT_ADVICE } from "./step.mjs";

/** @returns {never} */
function stop(reason) {
  const message = `${reason} Land did not update main.`;
  throw refusal("selection", message, { message });
}

// Read from the commit, never from a possibly dirty checkout of main. Don't
// impose today's schema on historical configurations without selection.
/** @returns {import('../config.mjs').Config['land']} */
export function committedLand(ref, worktree) {
  const entry = git(["ls-tree", ref, "--", CONFIG_FILE], { cwd: worktree });
  if (!entry) return {};
  const text = git(["show", `${ref}:${CONFIG_FILE}`], { cwd: worktree });
  let land;
  try {
    land = parse(text).land;
  } catch {
    // Allow a branch to repair malformed legacy TOML only if there cannot
    // be a selection key (including one written with Unicode escapes).
    if (!/selection|\\[uU]/.test(text)) return {};
    stop(
      `Cannot read policy at ${ref}:${CONFIG_FILE}. Repair it through a separately reviewed migration.`,
    );
  }
  if (!land || typeof land !== "object") return {};
  if (!("selection" in land))
    return "check" in land && typeof land.check === "string" ? { check: land.check } : {};
  try {
    return parseConfig(text, `${ref}:${CONFIG_FILE}`).land;
  } catch (error) {
    stop(`${error.message} Correct the invalid policy through a separately reviewed migration.`);
  }
}

function validateSelection(base, candidate, { check, also, full }) {
  if (!base.selection && !candidate.selection) {
    if (also.length || full) stop("Remove --also and --full: they require land.selection.");
    return false;
  }
  if (check) stop("Remove the replacement command after --; it cannot bypass land.selection.");
  if (!base.check?.trim())
    stop("No trusted land.check on main. Establish full coverage before opting in.");
  const checks = base.selection?.checks ?? {};
  for (const name of also) {
    if (!Object.hasOwn(checks, name))
      stop(
        `Unknown --also check. Use a name from main (${Object.keys(checks).join(", ") || "none"}) or omit --also.`,
      );
  }
  if (git(["rev-parse", "--show-prefix"]))
    stop("Run Land from the repository root for reviewed checks.");
  assertRunner();
  return true;
}

export function selectionPreflight(start, worktree, target, defaults, options) {
  if (!validateSelection(committedLand(start, worktree), defaults, options)) return false;
  try {
    assertMergeReady(target);
  } catch (error) {
    if (error.failure?.code !== "merge-signatures") throw error;
    stop(
      "Land selection cannot enforce merge.verifySignatures. Use a separately reviewed signed integration without selection.",
    );
  }
  return true;
}

// A full command from main still executes the candidate's scripts. A changed
// implementation needs a separately reviewed migration, not a string comparison.
const runnerFiles = [
  "hk.pkl",
  "hk-baseline.json",
  "mise.toml",
  ".mise.toml",
  "mise.lock",
  "package.json",
  ".gitattributes",
];

function assertRunner() {
  const override = Object.keys(process.env).find(
    (key) =>
      process.env[key] && /^HK_(?:SKIP_.*|PROFILES?|EXCLUDE|FILE|CONFIG_DIR|BASELINE)$/.test(key),
  );
  const config = runGit(["config", "--get-regexp", "^hk\\.(skip|profile|exclude|file|baseline)"]);
  if (override || config.status !== 1)
    stop(
      `Cannot verify mandatory coverage with ${override ?? "hk Git overrides"}. Remove overrides and retry.`,
    );
}

export function explainPlan({ base, tip, names, reasons, commands }, options, log) {
  log(`→ selection ${base}..${tip}: ${names.join(", ")}`);
  for (const reason of reasons) log(`  ${reason}`);
  options.reporter?.selection({ base, tip, names, reasons });
  if (options.plan) for (const command of commands) log(`→ check (will not run): ${command}`);
}

export function* plannedCommands(plan, options, started) {
  if (!plan) {
    yield options;
    return;
  }
  for (const command of plan.commands) {
    if (git(["rev-parse", "HEAD"]) !== plan.tip)
      stop("HEAD moved between checks. Review the branch and retry.");
    assertRunner();
    options.assertClean("before selected check", [], options.worktree);
    if (performance.now() - started >= options.timeout * 60_000) {
      const message = `Shared check deadline exceeded; nothing landed. ${TIMEOUT_ADVICE}`;
      throw refusal("check-timeout", message, { message });
    }
    yield { ...options, check: [command], checkStarted: started };
  }
}

function moved(reason) {
  const message = `${reason} Land did not update main.`;
  throw Object.assign(new MainMovedError(message), { failure: { code: "main-moved", message } });
}

export function roundPolicy(base, previousBase, options) {
  const land = committedLand(base, options.worktree);
  if (!options.selecting && land.selection)
    moved("Main enabled selection. Run Land again with the new policy.");
  if (options.selecting && runGit(["merge-base", "--is-ancestor", previousBase, base]).status !== 0)
    moved("Main was rewritten. Review the intended commits and rebase manually before retrying.");
  return land;
}

export function checkPlan(base, tip, previous, options) {
  const candidate = committedLand(tip, options.worktree);
  if (!validateSelection(previous, candidate, { ...options, check: options.replacement })) {
    if (options.selecting)
      stop("The rebase removed selection. Run Land again with the updated configuration.");
    return;
  }
  options.assertClean("before selected range checks", [], options.worktree);
  if (runGit(["merge-base", "--is-ancestor", base, tip]).status !== 0)
    stop("Cannot verify the Land base. Rebase and retry.");
  const policy = previous.selection ?? candidate.selection;
  const implementations = [
    ...policy.implementations,
    ...(candidate.selection?.implementations ?? []),
  ];
  const diff = runGit(
    [
      "diff",
      "--raw",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--ignore-submodules=none",
      base,
      tip,
      "--",
    ],
    { cwd: options.worktree, encoding: null },
  );
  if (diff.status !== 0 || diff.error || !Buffer.isBuffer(diff.stdout))
    stop("Cannot verify check implementations. Inspect git diff main HEAD and retry.");
  let records;
  try {
    records = new TextDecoder("utf-8", { fatal: true }).decode(diff.stdout).split("\0");
  } catch {
    stop(
      "Cannot verify non-UTF-8 Git paths. Inspect git diff --name-only main HEAD and review the path migration separately.",
    );
  }
  if (records.pop() !== "" || records.length % 2)
    stop("Incomplete Git comparison. Inspect git diff main HEAD and retry.");
  const paths = [];
  let reason = options.full ? "--full" : undefined;
  for (let i = 0; i < records.length; i += 2) {
    const path = records[i + 1];
    if (runnerFiles.includes(path) || matchesInput(implementations, path))
      stop(
        `Check implementation changed: ${JSON.stringify(path)}. Review the migration separately; trusted full coverage unavailable.`,
      );
    if (!/^:(?:100644|000000) (?:100644|000000) [a-f0-9]+ [a-f0-9]+ [ADM]$/.test(records[i]))
      reason = "unsupported file mode or change";
    paths.push(path);
  }
  if (!previous.selection) reason = "new Land configuration";
  const { names, reasons } = selectChecks(policy, paths, options.also, reason);
  return {
    base,
    tip,
    names,
    reasons,
    commands: names.map((name) => (name === "full" ? previous.check : policy.checks[name].run)),
  };
}
