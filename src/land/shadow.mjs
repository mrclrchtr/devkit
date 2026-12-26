import { CONFIG_FILE } from "../config.mjs";
import { runGit } from "../git.mjs";
import { currentMain } from "./fast-forward.mjs";
import { metricName } from "./metrics.mjs";

const shadowReasons = new Map([
  ["candidate", true],
  ["outside-pilot", false],
  ["not-single-edit", false],
  ["configuration-changed", false],
  ["main-moved", false],
  ["diff-unavailable", null],
  ["comparison-failed", null],
]);

export function shadowRun(value) {
  const expected = shadowReasons.get(value?.reason);
  if (expected === undefined) return null;
  const { candidate, reason, outcome, steps } = value;
  if (candidate !== expected || !["passed", "failed"].includes(outcome)) return null;
  const run = { candidate, reason, outcome };
  if (candidate && Array.isArray(steps)) {
    const labels = new Set();
    for (const step of steps) {
      if (metricName(step)) labels.add(step);
      if (labels.size === 32) break;
    }
    run.steps = [...labels];
  }
  return run;
}

// Only measure opportunities. A matching path cannot prove that the omitted
// steps have no new readers on main, so never return a command to execute.
export function shadowComparison(checked, policy) {
  try {
    const base = currentMain();
    const range = `${base.slice(0, 8)}..${checked.slice(0, 8)}`;
    const excluded = (reason, detail) => ({
      message: `${range}: ${detail}; no candidate`,
      candidate: shadowReasons.get(reason),
      reason,
    });
    const ancestor = runGit(["merge-base", "--is-ancestor", base, checked]);
    if (ancestor.error || (ancestor.status !== 0 && ancestor.status !== 1))
      return excluded(
        "comparison-failed",
        `ancestry comparison failed. Check git merge-base --is-ancestor ${base} ${checked}`,
      );
    if (ancestor.status === 1) return excluded("main-moved", "main moved");
    const diff = runGit([
      "diff",
      "--raw",
      "-z",
      "--no-renames",
      "--no-relative",
      "--no-ext-diff",
      "--ignore-submodules=none",
      base,
      checked,
      "--",
    ]);
    if (diff.status !== 0 || diff.error)
      return excluded("diff-unavailable", `diff unavailable. Check git diff ${base} ${checked}`);
    // A rename becomes two records. Require exactly one ordinary modification.
    const fields = diff.stdout.split("\0", 4);
    const [record, path] = fields;
    if (
      fields.length !== 3 ||
      fields[2] !== "" ||
      !/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(record)
    ) {
      return excluded("not-single-edit", "not a single regular file edit");
    }
    const steps = policy["shadow-steps"];
    if (path === CONFIG_FILE) return excluded("configuration-changed", "configuration changed");
    if (path !== policy["shadow-path"]) {
      return excluded("outside-pilot", "outside pilot");
    }
    return {
      candidate: true,
      reason: "candidate",
      steps,
      message: `${range}: only ${JSON.stringify(path)} changed; would omit ${JSON.stringify(steps)}`,
    };
  } catch {
    return {
      candidate: null,
      reason: "comparison-failed",
      message: `main..${checked.slice(0, 8)}: comparison failed; no candidate. Verify the local main ref and Git history.`,
    };
  }
}
