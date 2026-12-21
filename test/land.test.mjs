import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { formatFailures } from "../src/land/failures.mjs";
import { loadSampler, processSummary } from "../src/land/host-snapshot.mjs";
import { acquireLandLock } from "../src/land/lock.mjs";
import { landOutput } from "../src/land/output.mjs";
import {
  assertStatus,
  bin,
  COMMAND_OPTIONS,
  devkit,
  events as parseEvents,
  isolatedEnv,
  standIn,
  suiteTemporaryDirectory,
  temporaryDirectory,
} from "./helpers.mjs";

// Enough distinct lines for the revert guard to judge a commit.
const lines = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");

/** Whether the process whose ID `pid` holds still runs. */
function running(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

const seed = suiteTemporaryDirectory("devkit-land-seed-");
let seedReady = false;

/**
 * A repository with `main` checked out and a linked worktree on `feature`, one
 * commit ahead. The names select the directories and the worktree's branch.
 * Replacing the only line of a.txt on feature counts as a complete reversal
 * of the seed commit, so the revert guard reports a small reversal by default.
 */
function fixture({ repository = "main", worktree = "feature", branch = "feature" } = {}) {
  const root = temporaryDirectory("devkit-land-test-");
  const main = join(root, repository);
  const feature = join(root, worktree);
  const env = isolatedEnv();
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (cwd, file, content, message = `feat: change ${file}`) => {
    writeFileSync(join(cwd, file), content);
    git(cwd, "add", file);
    git(cwd, "commit", "-q", "--no-verify", "-m", message);
  };
  // Copy only the initial history. Linked worktrees store absolute paths,
  // so Git must create each one in its final location.
  if (!seedReady) {
    git(seed, "init", "-q", "-b", "main");
    git(seed, "config", "user.name", "Land test");
    git(seed, "config", "user.email", "land@example.invalid");
    commit(seed, "a.txt", "base\n");
    git(seed, "switch", "-q", "-c", "feature");
    commit(seed, "a.txt", "feature\n");
    git(seed, "switch", "-q", "main");
    seedReady = true;
  }
  cpSync(seed, main, { recursive: true });
  if (branch !== "feature") git(main, "branch", "-m", "feature", branch);
  git(main, "worktree", "add", "-q", feature, branch);
  // A leading object adds environment variables for this call.
  const land = (...args) => {
    const extra = typeof args[0] === "object" ? args.shift().env : {};
    return devkit(feature, { ...env, ...extra }, "land", ...args);
  };
  // A land that runs in the background: `output` resolves once stdout matches.
  const landAsync = (...args) => {
    const cwd = typeof args[0] === "object" ? args.shift().cwd : feature;
    const child = spawn(process.execPath, [bin, "land", ...args], { cwd, env });
    let stdout = "";
    let stderr = "";
    const waiters = [];
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      for (const waiter of waiters.splice(0)) {
        if (waiter.pattern.test(stdout)) waiter.resolve();
        else waiters.push(waiter);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    const done = new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr })),
    );
    const output = (pattern) =>
      pattern.test(stdout)
        ? Promise.resolve()
        : new Promise((resolve, reject) => {
            waiters.push({ pattern, resolve });
            done.then((result) =>
              reject(new Error(`land exited first:\n${result.stdout}${result.stderr}`)),
            );
          });
    return { output, done, kill: (signal) => child.kill(signal) };
  };
  const head = (cwd) => git(cwd, "rev-parse", "HEAD");
  return { main, feature, git, commit, land, landAsync, head };
}

function diagnose(result, cwd) {
  const command = result.stderr.trim().split("\n").at(-1);
  assert.match(command, /^ {2}\(cd /);
  return spawnSync("sh", ["-c", command], { cwd, env: isolatedEnv(), ...COMMAND_OPTIONS });
}

function events(run, outcome, jsonl = true) {
  assertStatus(run, outcome === "failed" ? 1 : 0);
  assert.equal(run.stderr, "");
  if (!jsonl) assert.equal(run.stdout.trimEnd().split("\n").length, 1);
  const parsed = parseEvents(run.stdout, outcome);
  if (outcome !== "landed") assert.ok(!("issueFollowUp" in parsed.result));
  return parsed;
}

describe("devkit land machine output", () => {
  it("bounds log chunks without splitting Unicode and deduplicates warnings", () => {
    const rows = [];
    const output = landOutput({ jsonl: true }, (line) => rows.push(JSON.parse(line)));
    const text = "a".repeat(4095) + "🔒\n";
    output.output(process.stdout, text);
    output.warn("log-incomplete");
    output.warn("log-incomplete");
    const chunks = rows.filter((row) => row.type === "log").map((row) => row.text);
    assert.ok(chunks.every((part) => part.length <= 4096 && part.isWellFormed()));
    assert.equal(chunks.join(""), text);
    assert.equal(rows.filter((row) => row.type === "warning").length, 1);
  });

  it("streams the JSONL check phase before release and ends with the landing", async () => {
    const { main, feature, landAsync, head } = fixture();
    const release = join(main, ".git", "release");
    const run = landAsync(
      "--jsonl",
      "--",
      `i=0; until test -f "${release}"; do i=$((i+1)); test "$i" -lt 200 || exit 1; sleep 0.05; done`,
    );
    await run.output(/"phase"\s*:\s*"check".*\n/);
    writeFileSync(release, "");
    const { rows } = events(await run.done, "landed");
    assert.ok(
      rows.some(
        (row) => row.v === 1 && row.type === "phase" && row.phase === "check" && row.attempt === 1,
      ),
    );
    assert.equal(head(main), head(feature));
  });

  it("keeps fake JSON results inside JSONL logs and hides check output in compact mode", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const fake = '{"v":1,"type":"result","outcome":"landed"}';
    for (const flags of [[], ["--compact"]]) {
      const run = land(
        "--jsonl",
        ...flags,
        "--",
        `echo '${fake}'; echo private-detail >&2; exit 7`,
      );
      const { rows, result } = events(run, "failed");
      assert.equal(result.code, "check-failed");
      assert.equal(result.exitCode, 7);
      assert.equal(head(main), before);
      const logs = rows.filter((row) => row.type === "log");
      if (flags.length) {
        assert.deepEqual(logs, []);
        assert.doesNotMatch(run.stdout, /private-detail/);
        assert.match(readFileSync(join(main, ".git", result.log), "utf8"), /private-detail/);
      } else {
        const output = (stream) =>
          logs
            .filter((row) => row.stream === stream)
            .map((row) => row.text)
            .join("");
        assert.ok(output("stdout").includes(fake));
        assert.match(output("stderr"), /private-detail/);
      }
    }
  });

  for (const format of ["--json", "--jsonl"]) {
    it(`reports closing references and the dependent query in compact ${format}`, () => {
      const { main, feature, commit, land, head } = fixture();
      commit(
        feature,
        "devkit.toml",
        "[land]\nremove-labels = ['claimed', 'in progress']\n",
        "fix: private subject\n\nCloses #8, fixes Other/lib#8",
      );
      commit(feature, "b.txt", "b\n", "feat: b\n\nResolves #8, closes other/lib#8, refs #9");
      const before = head(main);
      for (const [flag, outcome] of [
        ["--dry-run", "dry-run"],
        ["--plan", "planned"],
      ]) {
        const preview = land(format, "--compact", flag, "--expect", "3", "--", "true");
        events(preview, outcome, format === "--jsonl");
        assert.equal(head(main), before);
      }
      const run = land(format, "--compact", "--expect", "3", "--", "echo private-log");
      const { result } = events(run, "landed", format === "--jsonl");
      assert.equal(head(main), result.commit);
      assert.doesNotMatch(run.stdout, /private/);
      assert.deepEqual(result.issueFollowUp, {
        issues: [
          { repo: null, number: 8 },
          { repo: "Other/lib", number: 8 },
        ],
        removeLabels: ["claimed", "in progress"],
        openDependents: {
          command: ["gh", "issue", "view"],
          json: "blocking",
          jq: '.blocking.nodes[] | select(.state == "OPEN") | .url',
        },
      });
    });
  }

  it("reports the same reversals in JSON and JSONL previews and identifies the refusal", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "big.txt", `${lines}\n`);
    const big = head(main);
    commit(main, "small.txt", "small fix\n");
    const small = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "restore", "--source=main", "--staged", "--worktree", "a.txt");
    git(feature, "rm", "big.txt", "small.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    for (const format of ["--json", "--jsonl"]) {
      const run = land(format, "--dry-run", "--", "true");
      const { result, rows } = events(run, "dry-run", format === "--jsonl");
      const preview = (result.warnings ?? rows).find((w) => w.code === "revert-preview");
      assert.deepEqual(
        preview.reverts.sort((a, b) => a.files[0].localeCompare(b.files[0])),
        [
          {
            commit: big,
            files: ["big.txt"],
            total: { lines: 12, undone: 12 },
            omittedFiles: 0,
            kind: "refused",
          },
          {
            commit: small,
            files: ["small.txt"],
            total: { lines: 1, undone: 1 },
            omittedFiles: 0,
            kind: "noticed",
          },
        ],
      );
    }
    const { result } = events(land("--json", "--", "true"), "failed", false);
    assert.equal(result.code, "revert-guard");
    assert.ok(result.reverts.some((r) => r.commit === big));
    assert.equal(head(main), small);
  });

  it("rejects invalid or mixed undo approvals and warns about unused ones", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "unrelated.txt", "keep this\n");
    const before = head(main);
    const tip = head(feature);
    const approve = "--allow-undo-commit";
    const blob = git(main, "rev-parse", "HEAD:a.txt");
    for (const value of [before.slice(0, 3), before + "0", "main", "f".repeat(40), blob, tip]) {
      const { result } = events(land("--json", approve, value, "--", "true"), "failed", false);
      assert.equal(result.code, "invalid-undo-approval", value);
      assert.equal(result.approval, value);
      if (value === tip) assert.match(result.message, /remove stale approvals/);
    }
    const mixed = land("--json", "--allow-undo", approve, before, "--", "true");
    assert.equal(events(mixed, "failed", false).result.code, "invalid-options");
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);

    const unused = land("--json", approve, before, "--", "true");
    const { result } = events(unused, "landed", false);
    assert.deepEqual(result.warnings.find((w) => w.code === "unused-undo-approval").commits, [
      before,
    ]);
  });

  it("reports approvals first unused on a retry alongside earlier unused approvals", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "keep.txt", "keep this\n");
    const unused = head(main);
    commit(main, "remove.txt", `${lines}\n`);
    const removed = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "remove.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const run = land(
      "--jsonl",
      "--allow-undo-commit",
      unused,
      "--allow-undo-commit",
      removed,
      "--",
      `cd "${main}" && if test -f remove.txt; then git rm remove.txt && git commit -m 'feat: remove file'; fi`,
    );
    const { rows } = events(run, "landed");
    const warnings = rows.filter((row) => row.code === "unused-undo-approval");
    assert.deepEqual(
      warnings.map((w) => w.commits),
      [[unused, removed]],
    );
  });

  it("rejects a four-digit prefix shared by two commits on main", () => {
    const { main, feature, git, land, head } = fixture();
    // Fixed tree, identity and messages give both SHA-1 commits the prefix 8323.
    const tree = git(main, "rev-parse", "HEAD^{tree}");
    const who = "Land test <land@example.invalid> 1700000000 +0000";
    const parents = [2, 236].map((n) => {
      const raw = `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nfeat: ${n}\n`;
      writeFileSync(join(main, ".git", "raw"), raw);
      const id = git(main, "hash-object", "-w", "-t", "commit", ".git/raw");
      assert.ok(id.startsWith("8323"));
      return id;
    });
    const merge = git(
      main,
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-p",
      parents[0],
      "-p",
      parents[1],
      "-m",
      "feat: merge",
    );
    git(main, "merge", "--ff-only", merge);
    git(feature, "rebase", "-q", "main");
    const run = land("--json", "--allow-undo-commit", "8323", "--", "true");
    assert.equal(events(run, "failed", false).result.code, "invalid-undo-approval");
    assert.equal(head(main), merge);
  });

  it("returns one JSON result for previews, success and early refusals", () => {
    const { main, feature, land, head } = fixture();
    const before = head(main);
    function json(outcome, ...flags) {
      const run = land("--json", ...flags, "--", "echo check-output; echo diagnostic >&2");
      const { result } = events(run, outcome, false);
      return result;
    }
    const invalid = json("failed", "--jsonl");
    assert.equal(invalid.code, "invalid-options");
    assert.equal(invalid.phase, "preflight");
    assert.match(invalid.message, /--json or --jsonl/);
    assert.equal(json("failed", "--dry-run", "--expect", "2").code, "commit-count");
    json("dry-run", "--dry-run");
    json("planned", "--plan");
    assert.equal(head(main), before);
    mkdirSync(join(main, ".git", "devkit-land.jsonl"));
    const landed = json("landed");
    assert.deepEqual(landed.issueFollowUp.issues, []);
    assert.deepEqual(landed.issueFollowUp.removeLabels, []);
    assert.ok(landed.issueFollowUp.openDependents);
    assert.ok(landed.warnings.some((w) => w.code === "history-unavailable" && w.message));
    const tip = head(feature);
    assert.equal(head(main), tip);
    assert.equal(json("failed").code, "no-commits");
    assert.equal(head(main), tip);
  });

  it("keeps check failure and base movement distinct", () => {
    const { main, feature, land, head } = fixture();
    const tip = head(feature);
    const run = land(
      "--json",
      "--no-rebase",
      "--",
      `git -C "${main}" commit -q --allow-empty --no-verify -m 'feat: other' && exit 7`,
    );
    const { result } = events(run, "failed", false);
    assert.equal(result.phase, "check");
    assert.equal(result.code, "check-failed");
    assert.equal(result.mainMoved, true);
    assert.equal(result.exitCode, 7);
    assert.equal(head(feature), tip);
    assert.notEqual(head(main), tip);
  });

  it("identifies each check attempt when main moves", async () => {
    const { main, feature, commit, git, landAsync, head } = fixture();
    git(feature, "commit", "--amend", "-qm", "feat: feature\n\nCloses #42");
    const release = join(main, ".git", "release");
    const run = landAsync(
      "--jsonl",
      "--compact",
      "--",
      `i=0; until test -f "${release}"; do i=$((i+1)); test "$i" -lt 200 || exit 1; sleep 0.05; done`,
    );
    await run.output(/"phase":"check"/);
    try {
      commit(main, "new.txt", "new", "feat: other\n\nCloses #99");
    } finally {
      writeFileSync(release, "");
    }
    const { rows, result } = events(await run.done, "landed");
    assert.deepEqual(
      rows
        .filter((row) => row.phase === "check" || row.type === "retry")
        .map((row) => [row.type, row.attempt]),
      [
        ["phase", 1],
        ["retry", 2],
        ["phase", 2],
      ],
    );
    assert.equal(result.commit, head(feature));
    assert.deepEqual(result.issueFollowUp.issues, [{ repo: null, number: 42 }]);
    assert.equal(head(main), result.commit);
  });

  it("passes --json and --jsonl after -- to the check without changing human output", () => {
    const { land } = fixture();
    const run = land("--", "printf", "%s:%s\\n", "--json", "--jsonl");
    assertStatus(run, 0);
    assert.match(run.stdout, /^--json:--jsonl$/m);
  });
});

describe("devkit land stats", () => {
  it("shares only real attempts across worktrees without retaining commands or output", () => {
    const { main, land } = fixture();
    const history = join(main, ".git", "devkit-land.jsonl");
    for (const mode of ["--plan", "--dry-run"]) assertStatus(land(mode, "--", "true"), 0);
    assert.match(land("stats").stdout, /last 14 days: 0/);
    assert.equal(existsSync(history), false);

    assertStatus(land("--", "echo sensitive; exit 1"), 1);
    assertStatus(land("--", "true"), 0);
    const raw = readFileSync(history, "utf8");
    assert.doesNotMatch(raw, /sensitive|exit 1|echo/);
    const rows = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      rows.map((row) => row.worktree),
      ["feature", "feature"],
    );
    const report = devkit(main, isolatedEnv(), "land", "stats", "--days", "14");
    assertStatus(report, 0);
    assert.match(report.stdout, /last 14 days: 2/);
    assert.match(report.stdout, /Worktree "feature": n=2/);
    assert.match(report.stdout, /failed: check: n=1/);
    assert.match(report.stdout, /landed: n=1/);
    assert.match(report.stdout, /Check \(override\): n=2/);
  });

  it("accepts only safe check reports, separates reuse and removes the private file on failure", () => {
    const { main, land } = fixture();
    const result = land(
      { env: { DEVKIT_LAND_METRICS_FILE: "inherited" } },
      "--each",
      'test -z "$DEVKIT_LAND_METRICS_FILE"',
      "--",
      process.execPath,
      "-e",
      `
        const fs = require("node:fs");
        const path = process.env.DEVKIT_LAND_METRICS_FILE;
        console.log("metrics-path=" + path);
        if (fs.statSync(path).mode & 0o077) process.exit(2);
        const write = (fields) => fs.appendFileSync(path, JSON.stringify({
          name: "test:unit.v2_linux-x", durationMs: 1200, reused: false, ...fields
        }) + "\\n");
        write({other: "secret", reservation: "secret"});
        write({name: "unsafe command"});
        write({name: "x".repeat(81)});
        write({durationMs: -1});
        write({durationMs: 0.1});
        write({reused: "false"});
        fs.appendFileSync(path, "broken\\n");
        write({reused: true, durationMs: 9999});
        write({name: "suite:full", durationMs: 1700});
        process.exit(1);
      `,
    );
    assertStatus(result, 1);
    const path = result.stdout.match(/^metrics-path=(.+)$/m)?.[1];
    assert.ok(path);
    assert.equal(existsSync(path), false);
    const raw = readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8");
    assert.doesNotMatch(raw, /secret|unsafe|devkit-land-/);
    assert.equal(JSON.parse(raw).metrics.length, 3);
    const report = land("stats");
    assertStatus(report, 0);
    assert.match(report.stdout, /test:unit\.v2_linux-x \(reused 1\) executed: n=1, mean 1\.200s/);
    assert.match(report.stdout, /Elapsed with test:unit\.v2_linux-x: n=1/);
    assert.match(report.stdout, /Elapsed with suite:full: n=1/);
  });

  it("discards oversized reports without failing a successful check", () => {
    const { main, land, feature, head } = fixture();
    const result = land(
      "--",
      'echo "metrics-path=$DEVKIT_LAND_METRICS_FILE"; head -c 262145 /dev/zero >> "$DEVKIT_LAND_METRICS_FILE"',
    );
    assertStatus(result, 0);
    assert.match(result.stderr, /over 256 KiB/);
    assert.equal(head(main), head(feature));
    const path = result.stdout.match(/^metrics-path=(.+)$/m)?.[1];
    assert.ok(path);
    assert.equal(existsSync(path), false);
  });

  it("retains a fully reused verification and estimates only comparable leaf checks", () => {
    const { main, land } = fixture();
    const history = join(main, ".git", "devkit-land.jsonl");
    const step = {
      name: "test:app",
      context: "full",
      kind: "step",
      outcome: "passed",
      durationMs: 0,
      reused: true,
      reason: "validated-reuse",
    };
    const total = { ...step, name: "verify:full", kind: "total" };
    const rows = [step, { ...step, name: "lint" }, total];
    const result = land(
      "--",
      process.execPath,
      "-e",
      `
      const fs = require("node:fs");
      const rows = ${JSON.stringify(rows)};
      const report = row => fs.appendFileSync(process.env.DEVKIT_LAND_METRICS_FILE, JSON.stringify(row)+"\\n");
      process.on("exit", () => report(rows.pop()));
      for (const row of rows.slice(0,-1)) report(row);
    `,
    );
    assertStatus(result, 0);
    const entry = JSON.parse(readFileSync(history, "utf8"));
    assert.deepEqual(
      entry.metrics,
      rows.map((row) => ({ ...row, round: 1 })),
    );
    const cold = land("stats");
    assert.match(cold.stdout, /Estimated aggregate check time avoided: insufficient data/);
    const wait = { round: 1, phase: "check", stepId: "app", startMs: 1000, waitMs: 200 };
    const samples = [1000, 1200, 9000].map((durationMs) => ({
      ...entry,
      elapsedMs: 10000,
      lockMs: 0,
      capacity: [wait, { ...wait, startMs: 1100 }, { ...wait, stepId: "other", startMs: 1400 }],
      metrics: [step, total].map((m) => ({
        ...m,
        round: 1,
        durationMs,
        reused: false,
        stepId: m.kind === "step" ? "app" : undefined,
        reason: "previous-failure",
      })),
    }));
    const failed = {
      ...samples[0],
      metrics: [
        { ...samples[0].metrics[0], outcome: "failed" },
        { ...samples[0].metrics[0], context: "local" },
        { ...samples[0].metrics[0], outcome: "not-started", reason: "not-run" },
        { name: "test:app", reused: true, durationMs: 0 },
      ],
    };
    writeFileSync(
      history,
      [entry, ...samples, failed].map((row) => JSON.stringify(row)).join("\n"),
    );
    const report = land("stats", "--attempts");
    assertStatus(report, 0);
    assert.match(report.stdout, /landed · 10.000s · 0.000s · 0.500s/);
    assert.match(report.stdout, /Total: verify:full \(reused 1\) executed: n=3/);
    assert.match(report.stdout, /Legacy: test:app \(reused 1\)/);
    assert.match(report.stdout, /not-started 1/);
    assert.match(report.stdout, /baseline: median 0.900s \(n=3\)/);
    assert.match(report.stdout, /Estimated aggregate check time avoided: 0.900s/);
    assert.match(report.stdout, /Estimated for 1 of 2 reused steps; 1 insufficient data/);
  });

  it("keeps partial failure telemetry bounded and missing admission distinct from zero", () => {
    const { main, land } = fixture();
    const result = land(
      "--",
      process.execPath,
      "-e",
      `
      const fs=require("node:fs");
      for(const row of [
        {reservation:"id",round:1,phase:"check",startMs:123,waitMs:null,command:"secret"},
        {name:"app",kind:"step",outcome:"failed",durationMs:42,reused:false,reason:"/secret",context:"/secret",stepId:"/secret"},
        {name:"next",kind:"step",outcome:"not-started",durationMs:0,reused:false,reason:"not-run"}
      ]) fs.appendFileSync(process.env.DEVKIT_LAND_METRICS_FILE,JSON.stringify(row)+"\\n");
      process.exit(1);
    `,
    );
    assertStatus(result, 1);
    assert.match(result.stdout, /Capacity wait: n\/a/);
    assert.doesNotMatch(readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8"), /secret/);
    const report = land("stats");
    assert.match(report.stdout, /failed 1 · Reasons: unknown 1/);
    assert.match(report.stdout, /next \(reused 0\) executed: n=0/);
  });

  it("limits the window by completion time and ignores damaged records", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const history = join(main, ".git", "devkit-land.jsonl");
    const rows = [1, 2, 4, 9, 100].map((n) =>
      JSON.stringify({
        finished: Date.now() - n * 86_400_000,
        outcome: "landed",
        mainMoved: false,
        elapsedMs: n * 1000,
        lockMs: 0,
        selection: "configured",
        checksMs: [n * 500],
      }),
    );
    const raw = [...rows, "broken"].join("\n");
    writeFileSync(history, raw);
    const report = land("stats", "--days", "10");
    assertStatus(report, 0);
    assert.match(report.stdout, /Elapsed: n=4, mean 4.000s, median 3.000s, p90 9.000s/);
    assert.match(report.stdout, /Check \(configured\): n=4, mean 2.000s/);
    assert.match(report.stderr, /Skipped 1 invalid/);
    assertStatus(land("stats", "--days", "0"), 1);
    assert.equal(readFileSync(history, "utf8"), raw);
    assert.equal(head(main), before);
  });

  it("warns without changing a landing when history is unavailable", () => {
    const { main, feature, land, head } = fixture();
    mkdirSync(join(main, ".git", "devkit-land.jsonl"));
    const result = land("--", "true");
    assertStatus(result, 0);
    assert.match(result.stderr, /Cannot append/);
    assert.equal(head(main), head(feature));
    const report = land("stats");
    assertStatus(report, 1);
    assert.match(report.stderr, /Cannot read/);
    assert.equal(head(main), head(feature));
  });
});

describe("devkit land", () => {
  it("lands checked commits by fast-forwarding main in its worktree", () => {
    const { main, feature, commit, land, head, git } = fixture();
    writeFileSync(join(feature, "devkit.toml"), '[land]\ncheck = "test -f b.txt"\n');
    git(feature, "add", "devkit.toml");
    git(feature, "commit", "--amend", "--no-edit");
    commit(main, "b.txt", "b\n");

    const result = land();

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /land 1 commit:\n {2}\w+ feat: change a\.txt/);
    assert.match(result.stdout, /\(1 new commit on main\)/);
    assert.doesNotMatch(result.stdout, /close/);
    assert.equal(head(main), head(feature));
  });

  it("refuses core.bare = true in the shared Git config of a checkout", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    git(main, "config", "core.bare", "true");

    const result = land("--", "touch ran");

    assertStatus(result, 1);
    assert.ok(
      result.stderr.includes(
        `is damaged, as by a git init that inherited a hook's GIT_DIR; repair it and run land again. main unchanged.\n  core.bare = true, though ${main} is a checkout: git config --file "${join(main, ".git", "config")}" core.bare false`,
      ),
      result.stderr,
    );
    assert.equal(git(main, "config", "--get", "core.bare"), "true");
    assert.equal(head(main), mainBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("refuses a core.worktree in the shared Git config, also of a removed worktree", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    const gone = join(main, "..", "gone");
    git(main, "worktree", "add", "-q", "-b", "gone", gone);
    git(main, "worktree", "remove", gone);
    git(main, "config", "core.worktree", gone);

    const result = land("--", "touch ran");

    assertStatus(result, 1);
    assert.ok(
      result.stderr.includes(
        `core.worktree = ${gone}, not the checkout ${main}: git config --file "${join(main, ".git", "config")}" --unset core.worktree`,
      ),
      result.stderr,
    );
    assert.equal(git(main, "config", "--get", "core.worktree"), gone);
    assert.equal(head(main), mainBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("refuses before the checks when changes in main's checkout overlap the branch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(feature, "b.txt", "b\n");
    mkdirSync(join(feature, "new"));
    commit(feature, "new/c.txt", "c\n");
    mkdirSync(join(feature, "dir"));
    commit(feature, "dir/d.txt", "d\n");
    writeFileSync(join(main, "a.txt"), "local\n");
    mkdirSync(join(main, "new"));
    writeFileSync(join(main, "new", "c.txt"), "untracked\n");
    // A file where the branch adds a directory.
    writeFileSync(join(main, "dir"), "untracked\n");
    const mainBefore = head(main);

    const result = land("--expect", "4", "--", "touch ran");

    assertStatus(result, 1);
    assert.ok(result.stderr.includes(`Local changes in ${main} overlap`), result.stderr);
    assert.match(result.stderr, /main unchanged\..*\n {2}a\.txt\n {2}dir\n {2}new\/c\.txt\n$/);
    assert.doesNotMatch(result.stdout, /→ check/);
    assert.equal(head(main), mainBefore);
    assert.equal(git(main, "status", "--porcelain", "-uall"), "M a.txt\n?? dir\n?? new/c.txt");
  });

  it("lands while main's checkout has changes the branch does not touch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "z.txt", "z\n");
    git(feature, "rebase", "-q", "main");
    const base = head(main);
    writeFileSync(join(main, "a.txt"), "base\n"); // Same contents, stale index timestamps.
    standIn(join(main, ".git", "hooks"), "post-merge", ['echo "$1" > ../merged']);
    writeFileSync(join(main, "z.txt"), "local\n");
    writeFileSync(join(main, "stray.txt"), "stray\n");

    const result = land("--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "rev-parse", "ORIG_HEAD"), base);
    assert.equal(readFileSync(join(main, "..", "merged"), "utf8"), "0\n");
    assert.equal(git(main, "status", "--porcelain"), "M z.txt\n?? stray.txt");
  });

  it("names the changes in main's checkout that block the fast-forward", () => {
    const { main, land, head } = fixture();
    const mainBefore = head(main);

    // The checkout becomes dirty only while the check runs.
    const result = land("--", `echo local > ${join(main, "a.txt")}`);

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /main did not fast-forward: local changes in .* block the merge; main unchanged\. .*\n {2}a\.txt\n$/,
    );
    assert.equal(head(main), mainBefore);
  });

  it("refuses to fast-forward a branch switched into main's checkout during the check", () => {
    const { main, git, land, head } = fixture();
    const before = head(main);

    const result = land("--", "git", "-C", main, "switch", "-c", "other");

    assertStatus(result, 1);
    assert.match(result.stderr, /no longer has main checked out; main unchanged/);
    assert.equal(git(main, "branch", "--show-current"), "other");
    assert.equal(head(main), before);
    assert.equal(git(main, "rev-parse", "main"), before);
    assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
  });

  it("reports a shadow match without bypassing a failing check or matching mixed changes", () => {
    const { main, feature, commit, git, land, head } = fixture();
    commit(
      main,
      "devkit.toml",
      '[land]\ncheck = "exit 7"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n',
    );
    const before = head(main);
    git(feature, "rebase", "main");
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stdout, /only "a.txt" changed; would omit \["suite"\]/);
    assert.match(result.stdout, /→ check: exit 7/);
    assert.equal(head(main), before);

    commit(feature, "other.txt", "mixed");
    const plan = land("--expect", "2", "--plan");
    assertStatus(plan, 0);
    assert.match(plan.stdout, /not a single regular file edit; no candidate/);
    assert.equal(head(main), before);
  });

  it("rejects a deletion, a rename in either direction and a non-pilot edit in shadow mode", () => {
    const { main, feature, commit, git, land, head } = fixture();
    commit(main, "other.txt", "other");
    commit(
      main,
      "devkit.toml",
      '[land]\ncheck = "exit 7"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n',
    );
    const before = head(main);
    for (const change of [
      ["rm", "a.txt"],
      ["mv", "a.txt", "new.txt"],
      ["mv", "-f", "other.txt", "a.txt"],
      ["add", "--chmod=+x", "a.txt"],
    ]) {
      git(feature, "reset", "--hard", before);
      if (change[0] === "add") chmodSync(join(feature, "a.txt"), 0o755);
      git(feature, ...change);
      git(feature, "commit", "-qm", "feat: change report");
      const result = land();
      assertStatus(result, 1);
      assert.match(result.stdout, /not a single regular file edit; no candidate/);
      assert.match(result.stdout, /→ check: exit 7/);
      assert.equal(head(main), before);
    }
    git(feature, "reset", "--hard", before);
    commit(feature, "other.txt", "changed");
    const plan = land("--plan");
    assertStatus(plan, 0);
    assert.match(plan.stdout, /outside pilot; no candidate/);
    assert.equal(head(main), before);
  });

  it("compares the new base and tip again on retry", () => {
    const { main, feature, commit, git, land, head } = fixture();
    const move = `test -e ${main}/b.txt || { echo b > ${main}/b.txt && git -C ${main} add b.txt && git -C ${main} commit -q --no-verify -m 'feat: b'; }`;
    commit(
      main,
      "devkit.toml",
      `[land]\ncheck = "${move}"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n`,
    );
    git(feature, "rebase", "main");
    const first = head(main).slice(0, 8);
    const result = land();
    assertStatus(result, 0);
    const second = git(main, "rev-parse", "HEAD^").slice(0, 8);
    const reports = result.stdout.split("\n").filter((line) => line.includes("→ shadow"));
    assert.equal(reports.length, 2);
    assert.ok(reports[0].includes(first + ".."));
    assert.ok(reports[1].includes(second + ".." + head(main).slice(0, 8)));
  });

  it("rebases and checks again when main moves during the check, then lands", () => {
    const { main, feature, git, land, head } = fixture();
    const marker = join(main, "..", "moved");

    // Only the first check moves main.
    const moveOnce = `test -e ${marker} || { touch ${marker} && echo b > ${join(main, "b.txt")} && git -C ${main} add b.txt && git -C ${main} commit -q --no-verify -m 'feat: b'; }`;
    const result = land(
      "--",
      `echo '{"name":"test","durationMs":1,"reused":false}' >> "$DEVKIT_LAND_METRICS_FILE"
      printf '{"reservation":"r%s","round":%s,"phase":"check","startMs":%s00,"waitMs":10}\\n' "$DEVKIT_LAND_ROUND" "$DEVKIT_LAND_ROUND" "$DEVKIT_LAND_ROUND" >> "$DEVKIT_LAND_CAPACITY_FILE"
      ${moveOnce}`,
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /→ main moved during the check; these commits arrived:\n {2}\w+ feat: b\n→ retry 1 of 1: rebase and check again\n→ rebase feature onto main \(1 new commit on main\)/,
    );
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "log", "--format=%s", "-2"), "feat: change a.txt\nfeat: b");
    const report = land("stats");
    const entry = JSON.parse(readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8"));
    assert.deepEqual(
      entry.metrics.map((m) => m.round),
      [1, 2],
    );
    assert.deepEqual(
      entry.capacity.map((w) => w.round),
      [1, 2],
    );
    assert.match(result.stdout, /Capacity wait: 0\.020s/);
    assert.match(report.stdout, /Capacity wait: n=1, mean 0\.020s/);
    assert.match(report.stdout, /Main moved during 1 attempt/);
    assert.match(report.stdout, /landed: n=1/);
    assert.match(report.stdout, /Check \(override\): n=2/);
  });

  it("stops when main still moves after the last retry and names the commits that arrived", () => {
    const { main, feature, git, land, head } = fixture();

    const moveAlways = `git -C ${main} commit -q --no-verify --allow-empty -m 'chore: moved'`;
    const once = land("--retries", "0", "--", moveAlways);
    assertStatus(once, 1);
    assert.match(
      once.stderr,
      /main did not fast-forward: main moved during the check; these commits arrived:\n {2}\w+ chore: moved\nThe checked commit lacks them, so this branch is not landed\. Run land again\.\n$/,
    );
    assert.doesNotMatch(once.stdout, /retry/);

    const twice = land("--", moveAlways);
    assertStatus(twice, 1);
    assert.match(twice.stdout, /retry 1 of 1/);
    assert.match(twice.stderr, /not landed after 1 retry\. Run land again/);
    assert.equal(
      git(main, "log", "--format=%s", "-4"),
      "chore: moved\nchore: moved\nchore: moved\nfeat: change a.txt",
    );
    assert.notEqual(head(main), head(feature));
  });

  it("refuses a stale branch before running checks or rewriting it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    const base = head(main);
    const tip = head(feature);
    const result = land("--no-rebase", "--", "touch ran");

    assertStatus(result, 1);
    assert.match(result.stderr, /git rebase main.*rerun verification/);
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);
  });

  it("refuses the second of two queued landings even with the same commit count", async () => {
    const { main, feature, git, commit, landAsync, head } = fixture();
    const other = join(main, "..", "other");
    git(main, "worktree", "add", "-q", "-b", "other", other);
    commit(other, "b.txt", "b\n");
    const base = head(main);
    const tip = head(feature);
    const first = landAsync(
      { cwd: other },
      "--timeout",
      "0.5",
      "--",
      "while ! test -f ../go; do sleep 0.1; done",
    );
    await first.output(/→ check:/);
    const second = landAsync("--no-rebase", "--expect", "1", "--", "touch ran");
    try {
      await second.output(/→ wait for the land of other/);
    } finally {
      writeFileSync(join(other, "..", "go"), "");
    }
    const landed = await first.done;
    assert.equal(landed.status, 0, landed.stderr);
    const result = await second.done;
    assertStatus(result, 1);
    assert.ok(result.stderr.includes(base));
    assert.ok(result.stderr.includes(head(other)));
    assert.equal(head(main), head(other));
    const rows = readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const refused = rows.find((row) => row.outcome === "main-moved");
    assert.ok(refused.lockMs >= 400);
    assert.deepEqual(refused.checksMs, []);
    assert.equal(head(feature), tip);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  // Insert a competing command at a Git boundary, without relying on timing.
  function interceptGit(main, lines) {
    const tools = join(main, "..", "tools");
    standIn(tools, "git", ['export PATH="${PATH#*:}"', ...lines, 'exec git "$@"']);
    return { PATH: `${tools}:${process.env.PATH}`, TARGET: realpathSync(main) };
  }

  for (const when of ["during preview", "during the check", "at the final Git transaction"]) {
    it(`refuses a move to another ancestor ${when}`, () => {
      const { main, feature, git, commit, land, head } = fixture();
      const original = head(main);
      commit(main, "b.txt", "b\n");
      git(feature, "rebase", "-q", "main");
      const tip = head(feature);
      const env = interceptGit(main, [
        when === "during preview"
          ? 'if test "$1" = merge-base; then'
          : 'if test "$1" = update-ref && test "$PWD" = "$TARGET"; then',
        `  git -C "$TARGET" reset -q --hard ${original} || exit 1`,
        "fi",
      ]);
      const result =
        when === "during the check"
          ? land("--no-rebase", "--", "git", "-C", main, "reset", "--hard", original)
          : land(
              { env },
              "--no-rebase",
              ...(when === "during preview" ? ["--dry-run"] : []),
              "--",
              "true",
            );

      assertStatus(result, 1);
      assert.match(result.stderr, /main moved/);
      assert.equal(head(main), original);
      assert.equal(head(feature), tip);
      assert.equal(git(main, "status", "--porcelain"), "");
    });
  }

  it("keeps merge commits and reports a moving base even on a failed check", () => {
    const { main, feature, git, land, head } = fixture();
    const base = head(main);
    const side = git(feature, "commit-tree", "main^{tree}", "-p", base, "-m", "feat: side");
    git(feature, "merge", "--no-ff", "-m", "feat: merge side", side);
    const tip = head(feature);
    const each = land("--no-rebase", "--expect", "3", "--each", "true", "--", "true");
    assertStatus(each, 1);
    assert.match(each.stderr, /cannot run --each/);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);

    const result = land(
      "--no-rebase",
      "--expect",
      "3",
      "--",
      `git -C "${main}" commit --allow-empty -m 'feat: moved' && exit 7`,
    );
    assertStatus(result, 1);
    assert.notEqual(head(main), base);
    assert.ok(result.stderr.includes(base));
    assert.ok(result.stderr.includes(head(main)));
    assert.match(result.stderr, /Check failed .*7/);
    assert.doesNotMatch(result.stderr, /main unchanged/);
    assert.equal(head(feature), tip);
  });

  it("reports a missing local main without changing either checkout", () => {
    const { main, feature, git, land, head } = fixture();
    git(main, "branch", "-m", "other");
    const base = head(main);
    const tip = head(feature);
    const result = land("--no-rebase", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Restore and check out main/);
    assert.equal(head(main), base);
    assert.equal(head(feature), tip);
  });

  it("does not bypass Git's merge signature policy", () => {
    const { main, git, land, head } = fixture();
    const base = head(main);
    git(main, "config", "merge.verifySignatures", "true");
    const result = land("--no-rebase", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /merge.verifySignatures/);
    assert.equal(head(main), base);
    assert.equal(git(main, "status", "--porcelain"), "");
  });

  it("preserves an unfinished merge started during verification", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const base = head(main);
    git(main, "switch", "-c", "side");
    commit(main, "side.txt", "side\n");
    const side = head(main);
    git(main, "switch", "main");
    const tip = head(feature);
    const result = land(
      "--no-rebase",
      "--",
      "git",
      "-C",
      main,
      "merge",
      "--no-ff",
      "--no-commit",
      "side",
    );
    assertStatus(result, 1);
    assert.match(result.stderr, /MERGE_HEAD/);
    assert.equal(head(main), base);
    assert.equal(head(feature), tip);
    assert.equal(git(main, "rev-parse", "MERGE_HEAD"), side);
    assert.equal(git(main, "status", "--porcelain"), "A  side.txt");
    assert.equal(readFileSync(join(main, "side.txt"), "utf8"), "side\n");
  });

  it("refuses a non-descendant left by the pre-commit step", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const base = head(main);
    const other = git(main, "commit-tree", "HEAD^{tree}", "-m", "feat: unrelated");
    commit(feature, "hk.pkl", "// hooks\n");
    const tools = join(main, "..", "tools");
    standIn(tools, "mise", [`case "$*" in *pre-commit*) git reset --hard ${other} ;; esac`]);
    const env = { PATH: `${tools}:${process.env.PATH}` };
    const result = land({ env }, "--no-rebase", "--expect", "2", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Checked commit does not contain main/);
    assert.equal(head(main), base);
    assert.equal(git(main, "status", "--porcelain"), "");
    assert.equal(head(feature), other);
  });

  for (const [failure, command, message] of [
    ["lock failure", "exit 1", /Could not lock main/],
    ["checkout switch", "git switch -q -c other", /Restore the main checkout/],
    [
      "lost confirmation",
      "read -r start; read -r ref; read -r orig; read -r prepare; printf 'prepare: ok\\n'; read -r commit; exit 1",
      /Could not confirm/,
    ],
  ]) {
    it(`reports a transaction ${failure} without running post-merge`, () => {
      const { main, feature, git, land, head } = fixture();
      const base = head(main);
      const tip = head(feature);
      standIn(join(main, ".git", "hooks"), "post-merge", ["touch ../merged"]);
      const env = interceptGit(main, [
        'if test "$1" = update-ref && test "$PWD" = "$TARGET"; then',
        `  ${command}`,
        "fi",
      ]);
      const result = land({ env }, "--no-rebase", "--", "true");
      assertStatus(result, 1);
      assert.match(result.stderr, message);
      assert.equal(git(main, "rev-parse", "main"), base);
      assert.equal(head(feature), tip);
      assert.equal(
        git(main, "status", "--porcelain"),
        failure === "lost confirmation" ? "M  a.txt" : "",
      );
      assert.equal(existsSync(join(main, "..", "merged")), false);
    });
  }

  it("refreshes lock reports and keeps total wait time across holders", async (t) => {
    const lock = join(temporaryDirectory("devkit-lock-"), "land.lock");
    function hold(pid, branch, since) {
      writeFileSync(lock, JSON.stringify({ pid, branch, worktree: `/${branch}`, since }));
    }

    hold(process.pid, "first");
    const messages = [];
    // Keep simulated lock times after the real process start reported by ps.
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2099, 0, 1) });
    const pending = acquireLandLock(lock, { branch: "mine", worktree: "/mine" }, (message) =>
      messages.push(message),
    );

    async function advance(ms) {
      t.mock.timers.tick(ms);
      // Let the lock loop finish its poll and schedule the next one.
      await new Promise((resolve) => setImmediate(resolve));
    }

    await advance(60_000);
    await advance(60_000);
    hold(process.ppid, "second");
    await advance(500);
    hold(process.ppid, "third", new Date().toISOString());
    await advance(500);
    await advance(60_000);
    rmSync(lock);
    t.mock.timers.tick(500);
    const { release } = await pending;
    release();

    assert.equal(messages.length, 6, messages.join("\n"));
    assert.match(messages[0], /→ wait for the land of first in \/first .*; lock: /);
    assert.match(messages[1], /^Waiting: 60s;/);
    assert.match(messages[2], /^Waiting: 120s;/);
    assert.match(
      messages[3],
      /→ wait for the land of second in \/second .*\(waiting 2 min\); lock: /,
    );
    assert.match(messages[4], /→ wait for the land of third in \/third /);
    assert.match(messages[5], /^Waiting: 181s;/);
  });

  it("shows phase and waiter changes and hands off after a failed check", async () => {
    const { main, git, commit, landAsync, head } = fixture();
    const start = (branch) => {
      const cwd = join(main, "..", branch);
      git(main, "worktree", "add", "-q", "-b", branch, cwd);
      commit(cwd, branch, branch);
      return landAsync({ cwd }, "--", "true");
    };
    const holder = landAsync(
      "--timeout",
      "0.5",
      "--each",
      "while ! test -f ../rebased; do sleep 0.1; done",
      "--",
      "while ! test -f ../finish; do sleep 0.1; done; exit 1",
    );
    await holder.output(/→ rebase/);
    const next = start("next");
    try {
      await next.output(/Phase: rebase/);
      const peer = start("peer");
      try {
        await next.output(/queue position: 1 of 2\n {2}Ahead: none; behind: .*\/peer/);
      } finally {
        peer.kill("SIGKILL");
        await peer.done;
      }
      writeFileSync(join(main, "..", "rebased"), "");
      await next.output(/Phase: check .*queue position: 1 of 1/);
    } finally {
      writeFileSync(join(main, "..", "rebased"), "");
      writeFileSync(join(main, "..", "finish"), "");
    }
    const failed = await holder.done;
    assertStatus(failed, 1);
    assert.match(failed.stdout, /Total: .* · Waiting: .* · Execution: .* · Check: [\d.]+s/);
    const result = await next.done;
    assertStatus(result, 0);
    assert.equal(head(main), head(join(main, "..", "next")));
    const row = JSON.parse(
      readFileSync(join(main, ".git", "devkit-land.jsonl"), "utf8")
        .trim()
        .split("\n")
        .at(-1),
    );
    assert.ok(
      result.stdout.includes(
        `Waiting: ${(row.lockMs / 1000).toFixed(3)}s · Execution: ${((row.elapsedMs - row.lockMs) / 1000).toFixed(3)}s`,
      ),
    );
  });

  function queuedPair() {
    const { main, feature, git, commit, landAsync, head } = fixture();
    const peer = join(main, "..", "peer");
    git(main, "worktree", "add", "-q", "-b", "peer", peer);
    commit(peer, "peer", "peer");
    const lock = join(main, ".git", "devkit-land.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, branch: "other", worktree: "/other" }));
    const first = landAsync("--", "true");
    const second = (...flags) => landAsync({ cwd: peer }, ...flags, "--", "true");
    return { main, feature, git, head, lock, first, second };
  }

  it("queues behind a paused predecessor even with a free lock", async () => {
    const { main, feature, git, head, lock, first, second } = queuedPair();
    let next;
    try {
      await first.output(/queue position: 1 of 1/);
      first.kill("SIGSTOP");
      next = second();
      await next.output(/queue position: 2 of 2/);
      rmSync(lock);
      await next.output(/Lock: free; queue position: 2 of 2/);
      assert.equal(existsSync(lock), false);
      first.kill("SIGCONT");
      assertStatus(await first.done, 0);
      assertStatus(await next.done, 0);
      assert.equal(git(main, "rev-parse", "HEAD^"), head(feature));
      assert.equal(readFileSync(join(main, "peer"), "utf8"), "peer");
    } finally {
      first.kill("SIGKILL");
      next?.kill("SIGKILL");
    }
  });

  it("only lets the queue head take over a stale holder", async () => {
    const { main, feature, git, lock, first, second } = queuedPair();
    let next;
    try {
      await first.output(/queue position: 1 of 1/);
      first.kill("SIGSTOP");
      next = second();
      await next.output(/queue position: 2 of 2/);
      const stale = {
        pid: process.pid,
        branch: "stale",
        worktree: "/stale",
        since: "2000-01-01T00:00:00Z",
      };
      writeFileSync(lock + ".new", JSON.stringify(stale));
      renameSync(lock + ".new", lock);
      await next.output(/wait for the land of stale/);
      assert.deepEqual(JSON.parse(readFileSync(lock, "utf8")), stale);
      first.kill("SIGCONT");
      const result = await first.done;
      assertStatus(result, 0);
      assert.match(result.stdout, /take over the land lock/);
      assertStatus(await next.done, 0);
      assert.equal(git(main, "rev-parse", "HEAD^"), git(feature, "rev-parse", "HEAD"));
    } finally {
      first.kill("SIGKILL");
      next?.kill("SIGKILL");
    }
  });

  for (const signal of ["SIGTERM", "SIGKILL"]) {
    it(`queues the next land after ${signal} without bypassing the holder`, async () => {
      const { main, head, lock, first, second } = queuedPair();
      const before = head(main);
      let next;
      try {
        await first.output(/queue position: 1 of 1/);
        next = second("--jsonl", "--compact");
        await next.output(/"type":"queue","position":2,"total":2/);
        first.kill(signal);
        await first.done;
        await next.output(/"type":"queue","position":1,"total":1/);
        assert.equal(head(main), before);
        assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, process.pid);
        rmSync(lock);
        const result = await next.done;
        assertStatus(result, 0);
        const rows = result.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(rows.filter((row) => row.type === "wait").length, 1);
        assert.notEqual(head(main), before);
      } finally {
        first.kill("SIGKILL");
        next?.kill("SIGKILL");
      }
    });
  }

  it("refuses a corrupt queue before changing main or taking the lock", () => {
    const { main, head, land } = fixture();
    const before = head(main);
    const lock = join(main, ".git", "devkit-land.lock");
    mkdirSync(lock + ".queue");
    writeFileSync(join(lock + ".queue", "order"), "\nbroken;");
    const result = land("--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Cannot use the land queue .*main unchanged/);
    const machine = land("--jsonl", "--compact", "--", "true");
    assertStatus(machine, 1);
    const failure = JSON.parse(machine.stdout.trim().split("\n").at(-1));
    assert.equal(failure.code, "queue");
    assert.match(failure.message, /invalid or duplicate queue ticket.*stop all lands/);
    assert.equal(head(main), before);
    assert.equal(existsSync(lock), false);
  });

  it("waits for the land lock of a running land and releases its own", async () => {
    const { main, feature, landAsync, head } = fixture();
    const lock = join(main, ".git", "devkit-land.lock");
    const holder = { pid: process.pid, branch: "other", worktree: "/elsewhere" };
    writeFileSync(lock, JSON.stringify(holder));

    const running = landAsync("--", "true");
    await running.output(/→ wait for the land of other in \/elsewhere \(pid \d+\)/);
    assert.notEqual(head(main), head(feature));
    rmSync(lock);
    const result = await running.done;

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
    assert.equal(existsSync(lock), false);
  });

  it("takes over the land lock when its process ID belongs to a process started later", () => {
    const { main, feature, land, head } = fixture();
    const lock = join(main, ".git", "devkit-land.lock");
    // This test process runs, but started long after the recorded time.
    const holder = {
      pid: process.pid,
      branch: "other",
      worktree: "/elsewhere",
      since: "2000-01-01T00:00:00Z",
    };
    writeFileSync(lock, JSON.stringify(holder));

    const result = land("--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /→ take over the land lock of the land of other in \/elsewhere/);
    assert.equal(head(main), head(feature));
  });

  // Allow for Git and process startup under load, independently of Land's 1.8 s deadline.
  const runnerTimeout = { timeout: 15_000 };
  it(
    "stops a check that runs longer than --timeout with every process it started",
    runnerTimeout,
    () => {
      const { main, feature, land, head } = fixture();
      const pidFile = join(main, "..", "sleep.pid");
      const mainBefore = head(main);
      const featureBefore = head(feature);

      const tools = temporaryDirectory("devkit-ps-");
      standIn(tools, "ps", ["echo private-probe >&2", "exit 1"]);
      const result = land(
        { env: isolatedEnv(tools) },
        "--timeout",
        "0.03",
        "--",
        `sleep 300 & echo $! > ${pidFile}; wait`,
      );
      assert.match(result.stderr, /Host snapshot .*context only/);
      assert.match(result.stderr, /start [\d.]+ \/ sampled peak [\d.]+ \/ end [\d.]+/);
      assert.doesNotMatch(result.stderr, /private-probe/);
      assert.ok(existsSync(result.stderr.match(/Full log: (.+)/)[1]));

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /Check stopped: it did not finish within 0\.03 min; main unchanged\. Find what hangs, or raise --timeout or land\.timeout in devkit\.toml, then run land again\./,
      );
      assert.equal(running(readFileSync(pidFile, "utf8")), false);
      assert.equal(head(main), mainBefore);
      assert.equal(head(feature), featureBefore);
      assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
    },
  );

  it(
    "stops an --each command after the timeout of devkit.toml and aborts the rebase",
    runnerTimeout,
    () => {
      const { main, feature, git, commit, land, head } = fixture();
      commit(main, "b.txt", "b\n");
      commit(feature, "devkit.toml", "[land]\ntimeout = 0.03\n");
      const mainBefore = head(main);
      const featureBefore = head(feature);

      const result = land("--expect", "2", "--each", "sleep 300", "--", "true");

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /`sleep 300` after \w+ feat: change a\.txt was stopped: it did not finish within 0\.03 min per commit\.\nRebase onto main aborted; main and this branch unchanged\. No rebase is pending\. Find what hangs/,
      );
      assert.equal(head(main), mainBefore);
      assert.equal(head(feature), featureBefore);
      assert.equal(git(feature, "status", "--porcelain"), "");
    },
  );

  it("stops pre-commit steps that run longer than --timeout", runnerTimeout, () => {
    const { main, feature, commit, land, head } = fixture();
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", ['case "$*" in *pre-commit*) sleep 300 ;; esac']);
    commit(feature, "hk.pkl", "// hk configuration\n");
    const mainBefore = head(main);

    const result = land(
      { env: { PATH: `${bin}:${process.env.PATH}` } },
      "--expect",
      "2",
      "--timeout",
      "0.03",
      "--",
      "touch ran",
    );

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /The pre-commit steps were stopped: it did not finish within 0\.03 min; main unchanged\. Find what hangs/,
    );
    assert.doesNotMatch(result.stdout, /→ check/);
    assert.equal(head(main), mainBefore);
  });

  it("forwards a signal to the running check and releases the land lock", async () => {
    const { main, feature, landAsync, head } = fixture();
    const pidFile = join(main, "..", "sleep.pid");
    const mainBefore = head(main);

    const landing = landAsync("--", `sleep 300 & echo $! > ${pidFile}; wait`);
    await landing.output(/→ check/);
    while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim()) await sleep(20);
    landing.kill("SIGTERM");
    const result = await landing.done;

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /Check stopped: land received SIGTERM; main unchanged\. Run land again\./,
    );
    assert.equal(running(readFileSync(pidFile, "utf8")), false);
    assert.equal(head(main), mainBefore);
    assert.notEqual(head(main), head(feature));
    assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
  });

  it("refuses a land lock that names no process", () => {
    const { main, feature, land, head } = fixture();
    const lock = join(main, ".git", "devkit-land.lock");
    const mainBefore = head(main);
    const featureBefore = head(feature);

    for (const content of ["{", "null"]) {
      writeFileSync(lock, content);
      const result = land("--", "true");
      assertStatus(result, 1);
      assert.ok(result.stderr.includes(`Cannot read the land lock ${lock}`), result.stderr);
      assert.match(result.stderr, /main unchanged\. Remove the file if no land runs/);
    }
    assert.equal(head(main), mainBefore);
    assert.equal(head(feature), featureBefore);
  });

  it("takes over the land lock of a land that no longer runs", () => {
    const { main, feature, land, head } = fixture();
    const lock = join(main, ".git", "devkit-land.lock");
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(lock, JSON.stringify({ pid, branch: "other", worktree: "/elsewhere" }));

    const result = land("--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /→ take over the land lock of the land of other in \/elsewhere/);
    assert.equal(head(main), head(feature));
    assert.equal(existsSync(lock), false);
  });

  it("prompts for an outcome comment before closing each issue and listing the issues it blocks", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\nremove-labels = ['claimed']\n", "fix: x\n\nCloses #8");
    commit(feature, "b.txt", "b\n", "feat: b\n\nFixes: other/lib#9, refs #10");

    const result = land("--expect", "3", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
    assert.match(
      result.stdout,
      /→ landed commits close #8, other\/lib#9; comment on each issue with the outcome and its impact, then close it:\n {2}gh issue close 8 && gh issue edit 8 --remove-label claimed\n {2}gh issue close 9 -R other\/lib && gh issue edit 9 -R other\/lib --remove-label claimed\n→ list the open issues they block; .+ once the user agrees:\n {2}gh issue view 8 --json blocking --jq '[^\n]+'\n {2}gh issue view 9 -R other\/lib --json blocking --jq '[^\n]+'\nTotal: /,
    );
  });

  function rewrittenMain() {
    const repo = fixture();
    const { main, feature, git, commit } = repo;
    commit(feature, "b.txt", "b\n", "feat: add b");
    commit(main, "c.txt", "c\n");
    git(main, "cherry-pick", "feature~1", "feature");
    commit(feature, "d.txt", "d\n", "feat: add d");
    return repo;
  }

  it("previews two skips without moving refs and lands only the new patch", () => {
    const { main, feature, git, land, head } = rewrittenMain();
    const before = git(main, "show-ref");
    const start = head(main);
    const preview = land("--dry-run", "--expect", "1", "--", "false");
    assertStatus(preview, 0);
    assert.match(
      preview.stdout,
      /skip 2 commits already on main:\n {2}\w+ feat: change a.txt\n {2}\w+ feat: add b\n→ dry-run 1 commit:\n {2}\w+ feat: add d/,
    );
    assert.equal(git(main, "show-ref"), before);

    const result = land("--expect", "1", "--", "true");
    assertStatus(result, 0);
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "log", "--format=%s", `${start}..HEAD`), "feat: add d");
  });

  for (const reason of [
    "no-rebase",
    "extra commit",
    "different patch",
    "whitespace",
    "duplicate",
  ]) {
    it(`refuses to reconcile a rewritten main: ${reason}`, () => {
      const { main, feature, git, commit, land } = rewrittenMain();
      if (reason === "extra commit") commit(feature, "extra", "extra");
      if (reason === "different patch" || reason === "whitespace") {
        git(main, "reset", "--hard", "HEAD^");
        commit(main, "b.txt", reason === "whitespace" ? " b\n" : "different\n");
      }
      if (reason === "duplicate") {
        git(main, "revert", "--no-edit", "HEAD");
        git(main, "cherry-pick", "feature~1");
      }
      const before = git(main, "show-ref");
      const result = land(
        ...(reason === "no-rebase" ? ["--no-rebase"] : []),
        "--expect",
        "1",
        "--",
        "true",
      );
      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /Expected 1 commit, found \d; main unchanged.*under other hashes/s,
      );
      assert.equal(git(main, "show-ref"), before);
    });
  }

  for (const each of [
    "git reset --hard HEAD^",
    "echo changed > d.txt && git commit -am changed --amend",
  ]) {
    it(`checks the replay before running checks after: ${each}`, () => {
      const { main, feature, land, head } = rewrittenMain();
      const before = head(main);
      const result = land("--each", each, "--", "touch ran");
      assertStatus(result, 1);
      assert.match(result.stderr, /Rebase did not preserve/);
      assert.equal(head(main), before);
      assert.equal(existsSync(join(feature, "ran")), false);
    });
  }

  for (const [hook, target, reason] of [
    ["pre-push", "main", /main was rewritten again/],
    ["pre-push", "feature", /HEAD moved before rebase/],
    ["pre-commit", "feature", /HEAD moved during pre-commit/],
  ]) {
    it(`refuses a move of ${target} by ${hook} during reconciliation`, () => {
      const { main, feature, commit, land, head, git } = rewrittenMain();
      commit(feature, "hk.pkl", "// hooks\n");
      const base = head(main);
      const tip = head(feature);
      const moved = git(main, "rev-parse", "HEAD^");
      const tools = join(main, "..", "tools");
      standIn(tools, "mise", [
        `case "$*" in *${hook}*) git -C "${target === "main" ? main : feature}" reset --hard ${moved} ;; esac`,
      ]);
      const env = { PATH: `${tools}:${process.env.PATH}` };
      const result = land({ env }, "--expect", "2", "--", "touch ran");
      assertStatus(result, 1);
      assert.match(result.stderr, reason);
      assert.equal(head(main), target === "main" ? moved : base);
      assert.equal(head(feature), target === "feature" ? moved : tip);
      assert.equal(existsSync(join(feature, "ran")), false);
    });
  }

  it("names the manual rebase needed for signature verification with predicted skips", () => {
    const { main, git, land } = rewrittenMain();
    git(main, "config", "merge.verifySignatures", "true");
    const refs = git(main, "show-ref");
    const result = land("--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /merge.verifySignatures.*Rebase manually/);
    assert.equal(git(main, "show-ref"), refs);
  });

  it("reports a move by a failed check after skipping copies", () => {
    const { main, git, land, head } = rewrittenMain();
    const base = head(main);
    const result = land("--", `git -C "${main}" commit --allow-empty -m 'feat: moved' && exit 7`);
    assertStatus(result, 1);
    assert.match(result.stderr, /main moved.*expected.*found/);
    assert.match(result.stderr, /Check failed .*7/);
    assert.doesNotMatch(result.stderr, /main unchanged/);
    assert.equal(git(main, "rev-parse", "HEAD^"), base);
    assert.notEqual(head(main), base);
  });

  it("checks the preserved patch again on an advanced main", () => {
    const { main, feature, git, land, head } = rewrittenMain();
    const result = land(
      "--",
      `git rev-parse HEAD >> ../checks && { test -f ../moved || { touch ../moved && git -C "${main}" commit --allow-empty -m 'feat: moved'; }; }`,
    );
    assertStatus(result, 0);
    const checks = readFileSync(join(main, "..", "checks"), "utf8")
      .trim()
      .split("\n");
    assert.equal(checks.length, 2);
    assert.notEqual(checks[0], checks[1]);
    assert.equal(checks[1], head(main));
    assert.equal(head(feature), head(main));
    assert.equal(git(main, "log", "--format=%s", "-2"), "feat: add d\nfeat: moved");
  });

  it("rejects a retry that loses the intended patch when main advances", () => {
    const { main, git, land, head } = rewrittenMain();
    const start = head(main);
    const result = land(
      "--",
      `git -C "${main}" cherry-pick feature && git -C "${main}" rev-parse HEAD > ../advanced`,
    );
    assertStatus(result, 1);
    assert.match(result.stdout, /retry 1 of 1/);
    assert.match(result.stderr, /Rebase did not preserve/);
    assert.notEqual(head(main), start);
    assert.equal(head(main), readFileSync(join(main, "..", "advanced"), "utf8").trim());
    assert.equal(git(main, "rev-list", "--count", `${start}..HEAD`), "1");
  });

  it("refuses an empty branch, a wrong --expect, and untracked files", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);

    const expect = land("--expect", "2", "--", "true");
    assertStatus(expect, 1);
    assert.match(expect.stderr, /Expected 2 commits, found 1; main unchanged/);

    const timeout = land("--timeout", "0", "--", "true");
    assertStatus(timeout, 1);
    assert.match(timeout.stderr, /--timeout needs a positive number of minutes/);

    const retries = land("--retries", "two", "--", "true");
    assertStatus(retries, 1);
    assert.match(retries.stderr, /--retries needs a number of 0 or more/);

    writeFileSync(join(feature, "stray.txt"), "stray\n");
    const untracked = land("--", "true");
    assertStatus(untracked, 1);
    assert.match(
      untracked.stderr,
      /uncommitted or untracked files before landing; .*\n {2}\?\? stray\.txt {2}\(modified less than 1 min ago\)\n/,
    );
    rmSync(join(feature, "stray.txt"));

    // The setting hides untracked files from a plain `git status --porcelain`.
    git(feature, "config", "status.showUntrackedFiles", "no");
    mkdirSync(join(feature, "docs"));
    writeFileSync(join(feature, "docs", "scan.pdf"), "pdf\n");
    const hidden = land("--", "true");
    assertStatus(hidden, 1);
    assert.match(hidden.stderr, /\n {2}\?\? docs\/ {2}\(modified less than 1 min ago\)\n/);
    rmSync(join(feature, "docs"), { recursive: true });

    git(feature, "reset", "-q", "--hard", "main");
    const empty = land("--", "true");
    assertStatus(empty, 1);
    assert.match(empty.stderr, /feature has no commits ahead of main/);
    assert.equal(head(main), mainBefore);
  });

  /**
   * A fixture whose `devkit.toml` allows the local-only files `settings.json`
   * (tracked) and `.local/*.json`, with a local change to each, and a commit on
   * main that the branch lacks, so land rebases.
   */
  function localOnlyFixture() {
    const repo = fixture();
    const { main, feature, git, commit } = repo;
    commit(main, "devkit.toml", "[land]\nallow-dirty = ['settings.json', '.local/*.json']\n");
    commit(main, "settings.json", "shared\n");
    git(feature, "rebase", "-q", "main");
    commit(main, "b.txt", "b\n");
    writeFileSync(join(feature, "settings.json"), "mine\n");
    mkdirSync(join(feature, ".local"));
    writeFileSync(join(feature, ".local", "profile.json"), "{}\n");
    return repo;
  }

  for (const localOnly of [true, false]) {
    const conflict = localOnly ? "a local-only file" : "local changes in main";
    it(
      `refuses before rebasing from a subdirectory with diff.relative and a conflict with ${conflict}`,
      runnerTimeout,
      () => {
        const { main, feature, git, commit, head } = localOnlyFixture();
        git(main, "config", "diff.relative", "true");
        const sub = join(feature, "sub");
        mkdirSync(sub);
        if (localOnly) {
          commit(main, "settings.json", "incoming\n");
        } else {
          // The first diff path must retain its leading space.
          commit(feature, " leading.txt", "branch\n", "feat: add file");
          writeFileSync(join(main, " leading.txt"), "local\n");
        }
        const mainBefore = head(main);
        const featureBefore = head(feature);

        const expected = localOnly ? "1" : "2";
        const result = devkit(sub, isolatedEnv(), "land", "--expect", expected, "--", "touch ran");

        assertStatus(result, 1);
        assert.match(
          result.stderr,
          localOnly ? /rebase cannot keep them/ : /overlap files the branch changes/,
        );
        assert.doesNotMatch(result.stdout, /→ rebase|→ check/);
        assert.equal(head(main), mainBefore);
        assert.equal(head(feature), featureBefore);
        assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
        if (!localOnly) assert.equal(readFileSync(join(main, " leading.txt"), "utf8"), "local\n");
      },
    );
  }

  it("distinguishes same-named files in different directories with diff.relative", () => {
    const { main, feature, git, commit, head } = fixture();
    git(main, "config", "diff.relative", "true");
    const sub = join(feature, "sub");
    mkdirSync(sub);
    commit(feature, "sub/file.txt", "branch\n");
    writeFileSync(join(main, "file.txt"), "local\n");

    const result = devkit(sub, isolatedEnv(), "land", "--expect", "2", "--", "true");

    assertStatus(result, 0);
    assert.equal(head(main), head(feature));
    assert.equal(readFileSync(join(main, "file.txt"), "utf8"), "local\n");
    assert.equal(readFileSync(join(main, "sub/file.txt"), "utf8"), "branch\n");
  });

  it("lands with the local-only files of land.allow-dirty and keeps them in place", () => {
    const { main, feature, git, land, head } = localOnlyFixture();

    const result = land("--", "test -f b.txt && grep -q mine settings.json");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /keep local-only files of land\.allow-dirty out of the landing:\n {2} M settings\.json\n {2}\?\? \.local\/profile\.json {2}\(modified less than 1 min ago\)\n/,
    );
    assert.equal(head(main), head(feature));
    assert.equal(git(main, "show", "HEAD:settings.json"), "shared");
    assert.equal(git(main, "ls-files", ".local"), "");
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(existsSync(join(feature, ".local", "profile.json")), true);
    assert.equal(git(feature, "stash", "list"), "");
  });

  it("keeps the local-only files in place when the rebase or the check fails", () => {
    const { main, feature, git, land, head } = localOnlyFixture();
    const mainBefore = head(main);

    // A failing --each aborts the rebase, which applies the autostash again.
    const rebase = land("--each", "false", "--", "true");
    assertStatus(rebase, 1);
    assert.match(rebase.stderr, /Rebase onto main aborted; main and this branch unchanged/);
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");

    const result = land("--", "false");

    assertStatus(result, 1);
    assert.match(result.stderr, /Check failed \(exit 1\); main unchanged/);
    assert.equal(head(main), mainBefore);
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(git(feature, "stash", "list"), "");
  });

  it("refuses other changes, staged local-only files, and a rebase that changes them", () => {
    const { main, feature, git, commit, land, head } = localOnlyFixture();
    const mainBefore = head(main);

    writeFileSync(join(feature, ".local", "notes.txt"), "notes\n");
    writeFileSync(join(feature, "a.txt"), "changed\n");
    const other = land("--", "touch ran");
    assertStatus(other, 1);
    assert.match(
      other.stderr,
      /files before landing besides unstaged local-only files of land\.allow-dirty in devkit\.toml; commit, unstage, or remove them first .*main unchanged\.\n {2} M a\.txt\n {2}\?\? \.local\/ {2}\(modified less than 1 min ago\)\n/,
    );
    git(feature, "checkout", "--", "a.txt");
    rmSync(join(feature, ".local", "notes.txt"));

    git(feature, "add", "settings.json");
    const staged = land("--", "touch ran");
    assertStatus(staged, 1);
    assert.match(staged.stderr, /\n {2}M {2}settings\.json\n/);
    git(feature, "reset", "-q", "settings.json");
    assert.equal(head(main), mainBefore);

    commit(main, "settings.json", "new shared\n");
    const mainMoved = head(main);
    const touched = land("--", "touch ran");
    assertStatus(touched, 1);
    assert.match(
      touched.stderr,
      /The branch or main changes local-only files of land\.allow-dirty in devkit\.toml, so the rebase cannot keep them; main unchanged\..*\n {2}settings\.json\n$/s,
    );
    assert.equal(head(main), mainMoved);
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(readFileSync(join(feature, "settings.json"), "utf8"), "mine\n");
    assert.equal(git(feature, "stash", "list"), "");
  });

  it("rejects messages the repository's commit-msg hook rejects", () => {
    const { main, feature, git, commit, land, head } = fixture();
    git(main, "config", "hook.conventional.event", "commit-msg");
    const hook = join(main, "..", "commit-msg.sh");
    writeFileSync(hook, 'grep -q "^feat" "$1" || { echo "not feat"; exit 1; }\n');
    git(main, "config", "hook.conventional.command", `sh ${hook}`);
    commit(feature, "c.txt", "c\n", "wip");
    const mainBefore = head(main);

    const plan = land("--expect", "2", "--plan", "--", "true");
    assertStatus(plan, 1);
    assert.match(plan.stderr, /commit-msg hook rejects these messages/);
    assert.equal(head(main), mainBefore);

    const result = land("--expect", "2", "--", "true");

    assertStatus(result, 1);
    assert.match(result.stderr, /commit-msg hook rejects these messages/);
    assert.match(result.stderr, /\w+ wip\n {2}not feat/);
    assert.doesNotMatch(result.stderr, /change a\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("aborts a conflicting rebase, names the files, and leaves both branches unchanged", () => {
    const { main, feature, git, commit, head } = fixture();
    git(main, "config", "diff.relative", "true");
    const sub = join(feature, "sub");
    mkdirSync(sub);
    commit(main, "a.txt", "main\n");
    const before = head(feature);
    const mainBefore = head(main);

    const result = devkit(sub, isolatedEnv(), "land", "--each", "true", "--", "true");

    assertStatus(result, 1);
    assert.equal(head(main), mainBefore);
    assert.match(result.stderr, /Rebase onto main aborted/);
    assert.match(result.stderr, /conflicts in:\n {2}a\.txt/);
    assert.match(result.stderr, /Rebase onto main by hand, resolve them, and run land again\.\s*$/);
    assert.equal(head(feature), before);
    assert.equal(git(feature, "status", "--porcelain"), "");
  });

  it("runs --each after every commit and stops at the first commit that fails it", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(feature, "bad.txt", "bad\n");
    commit(feature, "c.txt", "c\n");
    const mainBefore = head(main);
    const featureBefore = head(feature);
    const each = "test ! -f bad.txt || { printf '%1200s\\n' noise; echo 'bad file'; exit 1; }";

    const failed = land("--expect", "3", "--each", each, "--", "true");

    assertStatus(failed, 1);
    assert.match(failed.stderr, /noise\nbad file/);
    assert.match(
      failed.stderr.slice(-950),
      /failed after \w+ feat: change bad\.txt\.\nRebase onto main aborted; main and this branch unchanged\. No rebase is pending\. Fix the failing check and run land again\.\s*$/,
    );
    assert.equal(head(feature), featureBefore);
    assert.equal(head(main), mainBefore);
    assert.equal(git(feature, "status", "--porcelain"), "");

    const landed = land("--expect", "3", "--each", "test -f a.txt", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("keeps the check failure when git cannot abort the rebase", () => {
    const { main, feature, git, land, head } = fixture();
    const mainBefore = head(main);
    const before = head(feature);
    const each = 'touch "$(git rev-parse --git-path index.lock)"; echo broken; exit 1';

    const result = land("--each", each, "--", "true");

    assertStatus(result, 1);
    assert.match(result.stderr, /\nbroken\n/);
    assert.match(result.stderr, /git rebase --abort failed:/);
    assert.match(result.stderr, /Could not abort the rebase; main unchanged\. Run git status/);
    assert.doesNotMatch(result.stderr, /No rebase is pending/);
    assert.equal(head(main), mainBefore);
    assert.equal(git(feature, "rev-parse", "feature"), before);
  });

  it("runs --each without the repository variables git exports in a linked worktree", () => {
    const { main, feature, land, head } = fixture();
    // Config overrides stay, as when git itself runs a command in another repository.
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "devkit.marker",
      GIT_CONFIG_VALUE_0: "kept",
    };
    const each =
      'test -z "${GIT_DIR+set}${GIT_PREFIX+set}" && test "$(git config devkit.marker)" = kept';

    const result = land({ env }, "--each", each, "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
  });

  it("runs the hk pre-commit steps on the changed files and refuses when they fail", () => {
    const { main, feature, git, commit, land, head } = fixture();
    // A stand-in for mise that prints its arguments; pre-commit fails while bad.txt exists.
    const bin = join(main, "..", "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "mise"),
      '#!/bin/sh\necho "mise $*"\ncase "$*" in *pre-commit*) test ! -f bad.txt ;; esac\n',
    );
    chmodSync(join(bin, "mise"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(feature, "hk.pkl", "// hk configuration\n");
    commit(feature, "bad.txt", "bad\n");
    const mainBefore = head(main);

    const failed = land({ env }, "--expect", "3", "--", "true");

    assertStatus(failed, 1);
    assert.match(failed.stderr, /The pre-commit steps fail on the changed files/);
    assert.match(
      failed.stderr,
      /mise exec -- hk run pre-commit --check --from-ref main --to-ref HEAD/,
    );
    assert.equal(head(main), mainBefore);

    git(feature, "rm", "-q", "bad.txt");
    git(feature, "commit", "-q", "--no-verify", "-m", "fix: drop bad.txt");
    const landed = land({ env }, "--expect", "4", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("refuses before the rebase when the hk pre-push hook rejects the commits", () => {
    const { main, feature, commit, land, head } = fixture();
    // A stand-in for mise that prints its arguments; pre-push fails while leak.txt exists.
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", ['echo "mise $*"', 'case "$*" in *pre-push*) test ! -f leak.txt ;; esac']);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(main, "b.txt", "b\n");
    commit(feature, "hk.pkl", "// hk configuration\n");
    commit(feature, "leak.txt", "secret\n");
    const mainBefore = head(main);
    const featureBefore = head(feature);

    const result = land({ env }, "--expect", "3", "--", "touch ran");

    assertStatus(result, 1);
    assert.match(result.stderr, /The pre-push hook rejects the commits; .* main unchanged\./);
    assert.match(result.stderr, /mise exec -- hk run pre-push --from-ref main --to-ref HEAD/);
    assert.equal(head(main), mainBefore);
    assert.equal(head(feature), featureBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("warns about a breaking commit that counts for several Release Units and lands", () => {
    const { main, feature, commit, land, head } = fixture();
    // A stand-in for mise whose git-cliff counts HEAD as breaking for every unit.
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", [
      'case "$*" in *git-cliff*) echo "[{\\"commits\\":[{\\"id\\":\\"$(git rev-parse HEAD)\\",\\"breaking\\":true}]}]" ;; esac',
    ]);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(feature, "devkit.toml", '[release]\npkl = "pkl"\n', "feat!: change both units");

    const result = land({ env }, "--expect", "2", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! These breaking commits count for several Release Units, .*\n {2}\w+ feat!: change both units \(npm, pkl\)/,
    );
    assert.equal(head(main), head(feature));
  });

  it("groups busy processes without disclosing paths or arguments on check failure", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    // On busy macOS hosts a freshly written script can exceed the probe's 500 ms timeout.
    const tools = join(import.meta.dirname, "fixtures", "busy-processes");
    const result = land({ env: isolatedEnv(tools) }, "--", "echo original; exit 7");
    assertStatus(result, 1);
    assert.match(result.stderr, /Check failed \(exit 7\); main unchanged\./);
    assert.match(result.stderr, /Top CPU groups: busy ×2, node ×1, vitest ×2/);
    assert.match(result.stderr, /Test runner names: vitest ×2/);
    assert.doesNotMatch(result.stderr, /private diagnostic|private\/tool|--private|TOKEN=/);
    assert.equal(head(main), before);
  });

  it("keeps the check failure and releases the lock when ps hangs", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const tools = temporaryDirectory("devkit-ps-");
    standIn(tools, "ps", ['test "$1" = -A || exit 1', "echo '80 partial'", "exec sleep 5"]);
    const result = land({ env: isolatedEnv(tools) }, "--", "exit 7");
    assertStatus(result, 1);
    assert.match(result.stderr, /Check failed \(exit 7\); main unchanged/);
    assert.match(result.stderr, /Available parallelism: \d+/);
    assert.doesNotMatch(result.stderr, /partial/);
    assert.equal(head(main), before);
    assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
  });

  it("takes each from devkit.toml unless the command line sets it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\neach = 'test ! -f bad.txt'\n");
    commit(feature, "bad.txt", "bad\n");
    const mainBefore = head(main);

    const each = land("--expect", "3", "--", "true");

    assertStatus(each, 1);
    assert.match(each.stderr, /`test ! -f bad\.txt` failed after/);

    assert.equal(head(main), mainBefore);

    const landed = land("--expect", "3", "--each", "true", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("rejects a devkit.toml with an unknown key", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\nech = 'true'\n");
    const mainBefore = head(main);

    const result = land("--", "true");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /devkit\.toml: unknown key land\.ech; known keys: allow-dirty, check, each, /,
    );
    assert.equal(head(main), mainBefore);
  });

  it("refuses a branch that reverts a commit on main unless --allow-undo is given", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "big.txt", `${lines}\n`);
    // A squash onto the old base: the branch tree lacks big.txt, so after the
    // rebase it deletes what main added.
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "-q", "big.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /reverts most of these commits on main/);
    assert.match(refused.stderr, /feat: change big\.txt/);
    assert.equal(head(main), mainBefore);

    const allowed = land("--allow-undo", "--", "true");
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("does not preview main-only additions as reversals on a behind branch", () => {
    const { main, feature, git, commit, land, head } = fixture();
    writeFileSync(join(feature, "a.txt"), "base\nfeature\n");
    git(feature, "commit", "-q", "-a", "--amend", "--no-edit");
    commit(main, "main-only.txt", `${lines}\n`);
    const before = head(feature);
    const preview = land("--dry-run", "--", "true");
    assertStatus(preview, 0);
    assert.doesNotMatch(preview.stdout, /main-only\.txt/);
    assert.match(preview.stdout, /A rebase may change/);
    const json = land("--dry-run", "--json", "--", "true");
    assertStatus(json, 0);
    const warning = JSON.parse(json.stdout).warnings.find((w) => w.code === "revert-preview");
    assert.equal(warning.behind, true);
    assert.deepEqual(warning.reverts, []);
    assert.equal(head(feature), before);
  });

  it("approves only the named reversals and still reports unrelated small ones", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "first.txt", `${lines}\n`);
    const first = head(main);
    commit(main, "second.txt", `${lines}\n`);
    const second = head(main);
    commit(main, "small.txt", "small fix\n");
    const before = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "first.txt", "second.txt", "small.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const approve = "--allow-undo-commit";
    const short = git(main, "rev-parse", "--short=4", first);
    const refused = land(approve, short, "--", "true");
    assertStatus(refused, 1);
    assert.ok(refused.stderr.includes(`${second.slice(0, 9)} feat: change second.txt`));
    assert.ok(refused.stderr.includes(`${approve} ${second}`));
    assert.doesNotMatch(refused.stderr, /feat: change first\.txt/);
    assert.match(refused.stdout, /feat: change small\.txt/);
    assert.equal(head(main), before);

    const allowed = land(approve, short, approve, second, "--", "true");
    assertStatus(allowed, 0);
    assert.ok(allowed.stdout.includes(`${before.slice(0, 9)} feat: change small.txt`));
    assert.equal(head(main), head(feature));
  });

  it("requires a fresh approval when main deletes the same lines again during the check", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "revert", "--no-edit", "HEAD");
    const approved = head(main);
    git(feature, "rebase", "-q", "main");
    // Keep the feature edit in the patch so rebase cannot skip it as a cherry-pick.
    writeFileSync(join(feature, "old.txt"), `${lines}\n`);
    git(feature, "add", "old.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const run = land(
      "--allow-undo-commit",
      approved,
      "--",
      `cd "${main}" && git revert --no-edit HEAD && git revert --no-edit HEAD`,
    );
    assertStatus(run, 1);
    assert.match(run.stdout, /retry 1 of 1/);
    assert.equal(git(main, "rev-parse", "HEAD~2"), approved);
    assert.ok(run.stderr.includes(`--allow-undo-commit ${head(main)}`));
    assert.equal(existsSync(join(main, "old.txt")), false);
  });

  it("excludes generated files from both sides of the revert guard only", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const lock = "infra/.terraform.lock.hcl";
    const version = (n) => {
      const hashes = Array.from({ length: 27 }, (_, i) => `  "zh:${n}-${i}",`);
      return [`version = "1.0.${n}"`, "hashes = [", ...hashes, "]", ""].join("\n");
    };
    mkdirSync(join(main, "infra"));
    commit(main, lock, version(0));
    commit(main, "code.txt", `${lines}\n`);
    git(main, "rm", "code.txt");
    commit(main, lock, version(1), "feat: upgrade provider and remove code");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    commit(feature, lock, version(2));

    const unfiltered = land("--expect", "2", "--", "true");
    assertStatus(unfiltered, 1);
    assert.match(unfiltered.stderr, /upgrade provider and remove code/);
    assert.equal(head(main), mainBefore);

    writeFileSync(join(feature, "code.txt"), `${lines}\n`);
    git(feature, "add", "code.txt");
    commit(feature, "devkit.toml", '[land]\nrevert-exclude = ["**/.terraform.lock.hcl"]\n');
    const preview = land("--dry-run", "--expect", "3", "--", "true");
    assertStatus(preview, 0);
    assert.match(
      preview.stdout,
      /Revert preview[\s\S]*12\/12 countable lines reversed\n {4}code\.txt/,
    );
    assert.doesNotMatch(preview.stdout.split("Revert preview").at(-1), /\.terraform\.lock\.hcl/);
    const refused = land("--expect", "3", "--", "true");
    assertStatus(refused, 1);
    assert.match(refused.stderr, /12\/12 countable lines reversed\n {4}code\.txt/);
    assert.equal(head(main), mainBefore);

    git(feature, "rm", "code.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");
    const allowed = land("--expect", "3", "--", "true");
    assertStatus(allowed, 0);
    assert.equal(readFileSync(join(main, lock), "utf8"), version(2));
  });

  it("lists only files contributing to a partial reversal after moves", () => {
    const { main, feature, git, commit, land, head } = fixture();
    writeFileSync(join(main, "first.txt"), `${lines}\n`);
    writeFileSync(join(main, "second.txt"), "another line\n");
    writeFileSync(join(main, "moved.txt"), "moved line\n");
    git(main, "add", ".");
    commit(main, "kept.txt", "kept line\n", "feat: add examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "first.txt", "second.txt");
    git(feature, "mv", "moved.txt", "elsewhere.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.ok(refused.stderr.includes(`${mainBefore.slice(0, 9)} feat: add examples`));
    assert.match(
      refused.stderr,
      /13\/15 countable lines reversed\n {4}first\.txt\n {4}second\.txt\n/,
    );
    assert.doesNotMatch(refused.stderr, /(?:kept|moved|elsewhere)\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("rounds shared moves only for the reported reversal counts", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "other.txt", "shared\nshared\n");
    commit(main, "big.txt", `${lines}\nshared\n`);
    const before = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "big.txt", "other.txt");
    commit(feature, "moved.txt", "shared\n");
    const run = land("--json", "--expect", "2", "--", "true");
    const { result } = events(run, "failed", false);
    assert.deepEqual(result.reverts, [
      {
        commit: before,
        files: ["big.txt"],
        omittedFiles: 0,
        total: { undone: 12.67, lines: 13 },
      },
    ]);
    assert.equal(head(main), before);
  });

  it("explains a one-sided refusal and limits its file list", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "rm", "old.txt");
    for (let i = 10; i < 32; i++) writeFileSync(join(main, `${i}.txt`), `example ${i}\n`);
    git(main, "add", ".");
    git(main, "commit", "-qm", "feat: replace examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "[123]?.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(
      refused.stderr,
      /22\/34 countable lines reversed\n {4}22\/22 added lines reversed/,
    );
    assert.match(refused.stderr, /29\.txt\n {4}… and 2 more/);
    assert.doesNotMatch(refused.stderr, /(?:30|31|old)\.txt/);
    for (const format of ["--json", "--jsonl"]) {
      const run = land(format, "--compact", "--", "true");
      const { result } = events(run, "failed", format === "--jsonl");
      assert.equal(result.code, "revert-guard");
      assert.match(result.message, /git merge-base HEAD main.*--allow-undo/);
      assert.doesNotMatch(run.stdout, /replace examples/);
      assert.deepEqual(result.reverts, [
        {
          commit: mainBefore,
          files: Array.from({ length: 20 }, (_, i) => `${i + 10}.txt`),
          omittedFiles: 2,
          total: { undone: 22, lines: 34 },
          side: { name: "added", undone: 22, lines: 22 },
        },
      ]);
    }
    assert.equal(head(main), mainBefore);
  });

  it("explains a refusal triggered only by restored deletions", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(main, "rm", "old.txt");
    commit(main, "new.txt", "one\ntwo\nthree\nfour\n", "feat: replace old examples");
    const mainBefore = head(main);
    git(feature, "rebase", "-q", "main");
    commit(feature, "old.txt", `${lines}\n`);

    const refused = land("--expect", "2", "--", "true");

    assertStatus(refused, 1);
    assert.match(
      refused.stderr,
      /12\/16 countable lines reversed\n {4}12\/12 deleted lines reversed/,
    );
    assert.equal(head(main), mainBefore);
  });

  it("refuses a branch amended onto a moved main that brings back a file main deleted", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "old.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    git(main, "rm", "-q", "old.txt");
    git(main, "commit", "-q", "--no-verify", "-m", "refactor: remove old.txt");
    commit(main, "tip.txt", "tip\n");
    // The stale tree still has old.txt; the amend replaces main's tip commit.
    git(feature, "reset", "-q", "--soft", "main");
    git(feature, "commit", "-q", "--no-verify", "--amend", "-m", "feat: change a.txt");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /reverts most of these commits on main/);
    assert.match(refused.stderr, /refactor: remove old\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("refuses a branch that moves back a file main renamed", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "x.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    git(main, "mv", "x.txt", "y.txt");
    git(main, "commit", "-q", "--no-verify", "-m", "refactor: rename x.txt to y.txt");
    // A squash onto the moved main: Git's rename detection shows y.txt => x.txt
    // without changed lines, so the guard must compare without it.
    git(feature, "reset", "-q", "--soft", "main");
    git(feature, "commit", "-q", "--no-verify", "-m", "feat: change a.txt");
    const mainBefore = head(main);

    const refused = land("--", "true");

    assertStatus(refused, 1);
    assert.match(refused.stderr, /refactor: rename x\.txt to y\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("names a small commit on main that the branch reverts completely and still lands", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "chart.txt", "show the whole chart\n", "fix: show the whole chart");
    git(feature, "rebase", "-q", "main");
    commit(feature, "chart.txt", "", "feat: crop the chart");

    const result = land("--expect", "2", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! The branch reverses all lines of these recent commits on main;.*\n {2}\w{9} fix: show the whole chart\n {4}chart\.txt\n/,
    );
    assert.equal(head(main), head(feature));
  });

  it("lands a branch that moves content main added recently", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "rules.txt", `${lines}\n`);
    git(feature, "rebase", "-q", "main");
    // As in issue #5: the rules move into a shared file, the old file stays.
    commit(feature, "rules.txt", "extends shared.txt\n");
    commit(feature, "shared.txt", `${lines}\n`, "refactor: move the rules to shared.txt");

    const result = land("--expect", "3", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
  });

  it("requires a check in every mode and never falls back for an empty override", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    const base = head(main);
    const refuse = (...args) => {
      const tip = head(feature);
      const result = land(...args);
      assertStatus(result, 1);
      assert.match(result.stderr, /non-empty check is required; main unchanged/);
      assert.equal(head(main), base);
      assert.equal(head(feature), tip);
    };
    refuse();
    refuse("--plan");
    refuse("--dry-run");
    commit(feature, "devkit.toml", '[land]\ncheck = "true"\n');
    refuse("--");
    refuse("--", "");
    refuse("--", "  ", "true");
  });

  it("runs land.check in a shell unless the command line overrides it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", '[land]\ncheck = "echo configured && exit 7"\n');
    const base = head(main);

    const tip = head(feature);
    const refused = land();
    assertStatus(refused, 1);
    assert.match(refused.stderr, /Expected 1 commit, found 2; main unchanged.*\n.*--expect 2/);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);

    const failed = land("--expect", "2");
    assertStatus(failed, 1);
    assert.match(failed.stderr, /Check failed \(exit 7\); main unchanged\./);
    assert.equal(head(main), base);

    const landed = land("--expect", "2", "--", "test", "-f", "a.txt");
    assertStatus(landed, 0);
    assert.equal(head(main), head(feature));
  });

  it("--dry-run checks local preconditions without hooks, checks, locking or rebase", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    commit(feature, "hk.pkl", "// hooks\n");
    commit(feature, "devkit.toml", '[land]\ncheck = "touch checked"\neach = "touch each"\n');
    const base = head(main);
    const tip = head(feature);
    const bin = join(main, "..", "bin");
    const trace = join(main, "..", "trace");
    standIn(bin, "mise", ['touch "$TRACE"']);
    git(main, "config", "hook.trace.event", "commit-msg");
    git(main, "config", "hook.trace.command", 'touch "$TRACE"');
    const env = { PATH: `${bin}:${process.env.PATH}`, TRACE: trace };
    const lock = join(main, ".git", "devkit-land.lock");
    writeFileSync(lock, "invalid");

    const preview = land({ env }, "--dry-run");
    assertStatus(preview, 0);
    assert.match(preview.stdout, /dry-run 3 commits:/);
    assert.match(preview.stdout, /check \(will not run\): touch checked/);
    assert.match(preview.stdout, /would rebase feature onto main with --each "touch each"/);

    const mixed = land({ env }, "--dry-run", "--plan");
    assertStatus(mixed, 1);
    assert.match(mixed.stderr, /either --plan or --dry-run/);
    writeFileSync(join(main, "a.txt"), "local");
    const blocked = land({ env }, "--dry-run");
    assertStatus(blocked, 1);
    assert.match(blocked.stderr, /overlap files the branch changes/);
    assert.equal(readFileSync(join(main, "a.txt"), "utf8"), "local");
    assert.equal(readFileSync(lock, "utf8"), "invalid");
    assert.equal(existsSync(trace), false);
    assert.equal(git(feature, "status", "--porcelain"), "");
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);
  });

  it("keeps failures from several suites and an early hk step next to the replay", () => {
    const { main, feature, land, head, commit } = fixture();
    const base = head(main);
    const report = {
      version: 1,
      totals: { failed: 2, passed: 6412, skipped: 3 },
      failures: ["one", "two"].map((suite) => ({
        step: "test",
        file: suite + ".test.ts",
        name: "same name",
        reason: "unexpected-resolution",
        message: "TOKEN=private",
      })),
    };
    commit(feature, "report.json", JSON.stringify(report));
    const diff = "TOKEN=private" + "+".repeat(220000);
    commit(
      feature,
      "check.txt",
      ["@scope/lint stderr (failed):", diff, ...Array(30).fill("unrelated")].join("\n"),
    );
    const result = land(
      "--compact",
      "--expect",
      "3",
      "--",
      'cp report.json "$DEVKIT_LAND_FAILURE_REPORT"; cat check.txt >&2; exit 7',
    );
    assertStatus(result, 1);
    assert.equal(head(main), base);
    assert.doesNotMatch(result.stdout + result.stderr, /TOKEN=private|unrelated/);
    const end = result.stderr.slice(-2300);
    assert.match(end, /2 failed, 6412 passed, 3 skipped/);
    assert.match(end, /one.test.ts — same name — unexpected-resolution/);
    assert.match(end, /two.test.ts — same name — unexpected-resolution/);
    assert.match(end, /@scope\/lint: +failed/);
    assert.deepEqual(JSON.parse(readFileSync(end.match(/Report: (.+)/)[1], "utf8")), report);
    assert.equal(
      readFileSync(end.match(/Full log: (.+)/)[1], "utf8"),
      readFileSync(join(feature, "check.txt"), "utf8"),
    );
  });

  it("discards successful check logs without changing streaming", () => {
    const { land } = fixture();
    const result = land("--", 'echo "$DEVKIT_LAND_FAILURE_REPORT"');
    assertStatus(result, 0);
    const directory = result.stdout.match(/^(.+devkit-check-[^/]+)\/failures.json$/m)[1];
    assert.equal(existsSync(directory), false);
  });

  it("ignores stale, malformed and oversized reports and keeps the failed check log", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const stale = join(main, ".git", "old.json");
    writeFileSync(stale, JSON.stringify({ version: 1, failures: [{ step: "stale" }] }));
    for (const command of ["true", "echo invalid > ", "printf '%0300000d' 1 > ", 'ln -s "$OLD" ']) {
      const setup = command === "true" ? command : command + '"$DEVKIT_LAND_FAILURE_REPORT"';
      const result = land(
        { env: { DEVKIT_LAND_FAILURE_REPORT: stale, OLD: stale } },
        "--compact",
        "--",
        setup + "; echo fallback; exit 3",
      );
      assertStatus(result, 1);
      assert.equal(head(main), before);
      assert.doesNotMatch(result.stderr, /Report: |stale:/);
      assert.equal(result.stderr.includes("Ignored invalid failure report"), command !== "true");
      assert.equal(readFileSync(result.stderr.match(/Full log: (.+)/)[1], "utf8"), "fallback\n");
    }
  });

  it("diagnoses the rebased check with literal arguments only at the checked HEAD", () => {
    const { main, feature, land, head, commit } = fixture({ worktree: "a user's worktree" });
    const original = head(feature);
    commit(main, "b.txt", "new base\n");
    const base = head(main);
    const arg = "it's literal: $HOME *";
    const result = land("--", "sh", "-c", 'echo "$1"; cat a.txt; exit 7', "check", arg);
    assertStatus(result, 1);
    assert.equal(head(main), base);
    const checked = head(feature);
    assert.notEqual(checked, original);
    assert.ok(result.stderr.includes(`Checked HEAD: ${checked}\n  Main base: ${base}`));
    const replay = diagnose(result, main);
    assertStatus(replay, 7);
    assert.equal(replay.stdout, `${arg}\nfeature\n`);
    commit(feature, "c.txt", "later\n");
    const refused = diagnose(result, main);
    assertStatus(refused, 1);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /HEAD differs; check not run/);
    assert.equal(head(main), base);
  });

  it("runs a single-argument check through the shell and reports a check that cannot start", () => {
    const { main, feature, land, head } = fixture();
    const mainBefore = head(main);

    const missing = land("--", "devkit-test-missing-command", "arg");
    assertStatus(missing, 1);
    assert.match(missing.stderr, /Check could not start: .*devkit-test-missing-command/);
    assert.equal(head(main), mainBefore);

    const failed = land("--", "echo first; echo 'verify: FAIL (lint)'; false");
    assertStatus(failed, 1);
    assert.match(failed.stdout, /verify: FAIL \(lint\)/);
    const path = failed.stderr.match(/Full log: (.+)/)[1];
    assert.equal(readFileSync(path, "utf8"), "first\nverify: FAIL (lint)\n");
    const replay = diagnose(failed, main);
    assertStatus(replay, 1);
    assert.equal(replay.stdout, "first\nverify: FAIL (lint)\n");
    assert.equal(head(main), mainBefore);

    const landed = land("--", "test -f a.txt && true");
    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("refuses to land main itself", () => {
    const { main } = fixture();
    const result = devkit(main, isolatedEnv(), "land", "--", "true");
    assertStatus(result, 1);
    assert.match(result.stderr, /Run land on a worktree branch other than main, not main/);
  });

  describe("in a Numbered Worktree", () => {
    const numbered = (branch) => fixture({ repository: "repo", worktree: "repo-wt1", branch });
    const current = ({ git, feature }) => git(feature, "branch", "--show-current");
    const exists = ({ git, main }, name) => git(main, "branch", "--list", name) !== "";

    it("--plan rebases with --each and runs hooks without checking or landing", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, commit, land, head } = repo;
      commit(main, "b.txt", "b\n");
      commit(feature, "hk.pkl", "// hooks\n", "feat: add hooks\n\nCloses #42");
      const base = head(main);
      const bin = join(main, "..", "bin");
      const trace = join(main, "..", "trace");
      standIn(bin, "mise", ['echo "$*" >> "$TRACE"']);
      const env = { PATH: `${bin}:${process.env.PATH}`, TRACE: trace };

      const result = land(
        { env },
        "--expect",
        "2",
        "--plan",
        "--each",
        'echo each >> "$TRACE"',
        "--",
        "touch ran",
      );

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /feat: add hooks/);
      assert.match(result.stdout, /check \(will not run\): touch ran/);
      assert.doesNotMatch(result.stdout, /gh issue close|main is at/);
      assert.match(readFileSync(trace, "utf8"), /pre-push.*\neach\neach\n.*pre-commit --check/);
      assert.equal(existsSync(join(feature, "ran")), false);
      assert.equal(head(main), base);
      assert.equal(git(feature, "rev-parse", "HEAD~2"), base);
      assert.equal(current(repo), "feature-x");
      assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
    });

    it("switches to the Worktree Branch at main and deletes the landed branch", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, commit, land, head } = repo;
      const base = head(main);
      git(main, "branch", "repo-wt1", base);
      git(main, "branch", "stale", base);
      // An upstream without the landed commit: `git branch -d` refuses such a branch.
      git(feature, "branch", "--set-upstream-to", "stale");
      commit(main, "b.txt", "b\n");

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /switched to the Worktree Branch repo-wt1 at main/);
      assert.match(result.stdout, /deleted feature-x, which main contains/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("switches even when a post-checkout hook fails", () => {
      const repo = numbered("feature-x");
      const { main, feature, git, land, head } = repo;
      git(main, "branch", "repo-wt1", head(main));
      standIn(join(main, ".git", "hooks"), "post-checkout", ["exit 1"]);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("keeps the branch of a worktree named after another repository", () => {
      const repo = fixture({ repository: "repo", worktree: "other-wt1", branch: "feature-x" });
      const { main, feature, git, land, head } = repo;
      git(main, "branch", "other-wt1", head(main));

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /Worktree Branch/);
      assert.equal(current(repo), "feature-x");
      assert.equal(head(feature), head(main));
    });

    it("keeps landing on the Worktree Branch itself as before", () => {
      const repo = numbered("repo-wt1");
      const { main, feature, land, head } = repo;

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /Worktree Branch/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(head(feature), head(main));
    });

    it("creates a missing Worktree Branch", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /created and switched to the Worktree Branch repo-wt1 at main/);
      assert.equal(current(repo), "repo-wt1");
      assert.equal(git(main, "rev-parse", "repo-wt1"), head(main));
      assert.equal(exists(repo, "feature-x"), false);
    });

    it("leaves a Worktree Branch with commits that main lacks", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;
      const own = git(main, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "feat: own");
      git(main, "branch", "repo-wt1", own);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.match(
        result.stdout,
        /! The Worktree Branch repo-wt1 has commits that main lacks, so land leaves it; the worktree stays on feature-x\./,
      );
      assert.equal(git(main, "rev-parse", "repo-wt1"), own);
      assert.equal(current(repo), "feature-x");
      assert.equal(exists(repo, "feature-x"), true);
      assert.equal(head(main), head(repo.feature));
    });

    it("leaves a Worktree Branch that another worktree has checked out", () => {
      const repo = numbered("feature-x");
      const { main, git, land, head } = repo;
      const base = head(main);
      const other = join(main, "..", "other");
      git(main, "worktree", "add", "-q", "-b", "repo-wt1", other);

      const result = land("--", "true");

      assert.equal(result.status, 0, result.stderr);
      assert.ok(
        result.stdout.includes(
          `! The Worktree Branch repo-wt1 is checked out in ${realpathSync(other)}; the worktree stays on feature-x.`,
        ),
        result.stdout,
      );
      assert.equal(git(main, "rev-parse", "repo-wt1"), base);
      assert.equal(current(repo), "feature-x");
      assert.equal(exists(repo, "feature-x"), true);
    });
  });
});

it("keeps a sampled peak after load drops, even across a missed sample", () => {
  const values = [12.3, 78.4, null, 50.8];
  const load = loadSampler(() => {
    const value = values.shift();
    if (value == null) throw new Error("unavailable");
    return [value, 42, 28];
  });
  load.sample();
  load.sample();
  assert.deepEqual(load.summary(), [
    "Load average (1m): start 12.3 / sampled peak 78.4 / end 50.8",
    "Load average (5m/15m): 42.0 / 28.0",
  ]);
});

it("ranks five groups by combined CPU and still names less busy test runners", () => {
  const rows =
    " 80.0 node\n45.5 busy\n45 busy\n30 git\n20 make\n10 bun\n5 sixth\n1 vitest\n0 vitest";
  assert.deepEqual(processSummary(rows), [
    "Top CPU groups: busy ×2, node ×1, git ×1, make ×1, bun ×1",
    "Test runner names: vitest ×2",
  ]);
});

it("bounds individual failure fields and the entire summary, counting omissions", () => {
  const failures = Array.from({ length: 60 }, (_, i) => ({
    step: "test",
    name: "x".repeat(800) + " case " + i,
    reason: "Expected TOKEN=private",
    file: "suite/".repeat(40) + "a.test.ts",
  }));
  const lines = formatFailures([], { failures }, ["Full log: /log"]);
  const text = lines.join("\n  ");
  assert.ok(text.length <= 1500);
  assert.doesNotMatch(text, /x{101}|private/);
  assert.match(text, /case 0/);
  assert.match(text, /case 1/);
  const shown = lines.filter((line) => line.includes("a.test.ts")).length;
  assert.ok(shown > 0);
  assert.ok(lines.includes(`… ${60 - shown} more failures`));
});
