import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { CAPACITY_TIMEOUT, HISTORY_WARNING } from "../src/capacity/progress.mjs";
import { formatFailures } from "../src/land/failures.mjs";
import { stepDetail } from "../src/land/hk-failures.mjs";
import { loadSampler, processSummary } from "../src/land/host-snapshot.mjs";
import {
  assertStatus,
  COMMAND_OPTIONS,
  isolatedEnv,
  landFixture,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const fixture = landFixture();

const nodeCounts = `ℹ tests 388
ℹ suites 31
ℹ pass 387
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 95948.465292`;
const bunCounts = " 0 pass\n 1 fail\nRan 1 test across 1 file. [12.00ms]";
const timeout = `✗ ${CAPACITY_TIMEOUT}`;

it("only describes one complete, consistent test result or a standalone capacity expiry", () => {
  assert.equal(stepDetail(bunCounts), "1 failed, 0 passed");
  const withSkips =
    " 0 pass\n 1 skip\n 1 todo\n 1 fail\n 1 expect() calls\nRan 3 tests across 1 file. [5.00ms]";
  assert.equal(stepDetail(withSkips), "1 failed, 0 passed");
  assert.equal(
    stepDetail(HISTORY_WARNING + "\n" + timeout),
    "capacity timeout — program not started",
  );
  for (const body of [
    nodeCounts + "\n" + nodeCounts,
    nodeCounts.replace("388", "4"),
    nodeCounts.split("ℹ todo")[0],
    timeout + "\n" + nodeCounts,
    bunCounts + "\n" + nodeCounts,
  ]) {
    assert.equal(stepDetail(body), "failed");
  }
});

function diagnose(result, cwd) {
  const command = result.stderr.trim().split("\n").at(-1);
  assert.match(command, /^ {2}\(cd /);
  return spawnSync("sh", ["-c", command], { cwd, env: isolatedEnv(), ...COMMAND_OPTIONS });
}

describe("devkit land diagnostics", () => {
  it("uses only failed hk file headers and safe details, not the quiet stream or child output", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const tools = temporaryDirectory("devkit-hk-");
    standIn(tools, "hk", [
      `
      set -e
      mkdir "$HK_OUTPUT_DIR"
      echo 'noise stderr:' >&2
      cd "$HK_OUTPUT_DIR"
      echo 'noise stderr (passed):
fake stderr (failed):' >noise.log
      echo 'other stdout (cancelled):' >other.log
      echo 'wrong stderr (failed):' >broken.log
      echo 'malformed output (failed):' >bad%.log
      echo 'lint/js output (failed):' >lint%2Fjs.log
      echo 'test-bun stderr (failed):
${timeout}' >test-bun.log
      echo 'test stderr (failed):
TOKEN=secret
${nodeCounts}
AssertionError: private diff' >test.log
      echo invalid >"$DEVKIT_LAND_FAILURE_REPORT"
      exit 7`,
    ]);
    const result = land({ env: isolatedEnv(tools) }, "--compact", "--", "hk check --quiet");
    assertStatus(result, 1);
    assert.equal(head(main), before);
    assert.match(result.stderr, /Check failed \(exit 7\); main unchanged/);
    assert.match(result.stderr, /lint\/js: +failed/);
    assert.match(result.stderr, /test-bun: +capacity timeout — program not started/);
    assert.match(result.stderr, /test: +1 failed, 387 passed/);
    assert.match(result.stderr, /Ignored invalid failure report/);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /TOKEN=|private diff|noise:|fake:|other:|wrong:/,
    );
  });

  it("leaves a configured hk output directory alone and ignores nested logs on signal", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const dir = temporaryDirectory("devkit-user-hk-");
    writeFileSync(join(dir, "nested.log"), "nested stderr (failed):\n");
    for (const path of [dir, ""]) {
      const result = land(
        { env: { HK_OUTPUT_DIR: path, EXPECTED: path } },
        "--compact",
        "--",
        'test "$HK_OUTPUT_DIR" = "$EXPECTED" && exit 7; exit 8',
      );
      assertStatus(result, 1);
      assert.match(result.stderr, /Check failed \(exit 7\)/);
      assert.doesNotMatch(result.stderr, /nested:/);
    }
    const stopped = land(
      "--compact",
      "--",
      'mkdir "$HK_OUTPUT_DIR"; echo "nested stderr (failed):" >"$HK_OUTPUT_DIR/nested.log"; kill -TERM $$',
    );
    assertStatus(stopped, 1);
    assert.match(stopped.stderr, /SIGTERM/);
    assert.doesNotMatch(stopped.stderr, /nested: +failed/);
    assert.equal(head(main), before);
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
  const lines = formatFailures(new Map(), { failures }, ["Full log: /log"]);
  const text = lines.join("\n  ");
  assert.ok(text.length <= 1500);
  assert.doesNotMatch(text, /x{101}|private/);
  assert.match(text, /case 0/);
  assert.match(text, /case 1/);
  const shown = lines.filter((line) => line.includes("a.test.ts")).length;
  assert.ok(shown > 0);
  assert.ok(lines.includes(`… ${60 - shown} more failures`));
});
