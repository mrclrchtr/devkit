import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { hkActivity } from "../src/land/hk-activity.mjs";
import {
  assertStatus,
  isolatedEnv,
  landEvents,
  landFixture,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const fixture = landFixture();
const quietCheck = "hk check --all --quiet --format jsonl";

function event(sequence, kind, data) {
  return JSON.stringify({ schema_version: 1, sequence, event: kind, data }) + "\n";
}

const starts =
  event(0, "run_started", { hook: "check" }) +
  event(1, "run_planned", { steps: [{ name: "lint" }, { name: "tests" }, { name: "types" }] }) +
  event(2, "step_started", { name: "lint", status: "running" }) +
  event(3, "step_completed", { name: "lint", status: "passed", diagnostics: ["private-detail"] }) +
  event(4, "step_started", { name: "tests", status: "running" }) +
  event(5, "step_started", { name: "types", status: "running" });

it("requires a complete contiguous hk stream, not fragments or unrelated JSON", () => {
  for (const stream of [
    starts.slice(0, -2),
    starts + starts,
    starts.replace("lint", "unsafe name"),
    starts + event(7, "step_completed", { name: "tests", status: "passed" }),
    "not json\n" + starts,
  ]) {
    const activity = hkActivity([quietCheck]);
    activity.write(stream);
    assert.equal(activity.snapshot(performance.now()), null);
  }
  const activity = hkActivity(["mise exec -- " + quietCheck]);
  activity.write(starts.slice(0, 15));
  activity.write(
    starts.slice(15) +
      event(6, "step_completed", { name: "types", status: "passed" }) +
      event(7, "step_completed", { name: "tests", status: "passed" }),
  );
  activity.write(event(8, "run_completed", { status: "passed", output: "x".repeat(80000) }));
  assert.deepEqual(activity.snapshot(performance.now()), []);
  activity.write(starts);
  assert.equal(activity.snapshot(performance.now()), null);
});

it("keeps tracking when hk cancels a pending step or fails during setup", () => {
  const activity = hkActivity([quietCheck]);
  activity.write(
    starts.split("\n").slice(0, 2).join("\n") +
      "\n" +
      event(2, "step_completed", { name: "lint", status: "failed" }) +
      event(3, "step_completed", { name: "types", status: "cancelled" }) +
      event(4, "step_started", { name: "tests", status: "running" }),
  );
  assert.deepEqual(
    activity.snapshot(performance.now()).map((step) => step.name),
    ["tests"],
  );
});

/** Whether the process whose ID `pid` holds still runs. */
function running(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

describe("devkit land process", () => {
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
      assert.match(result.stderr, /Active hk steps: unavailable/);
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

  for (const jsonl of [true, false]) {
    it(
      `captures concurrent quiet hk steps before cancellation (jsonl: ${jsonl})`,
      runnerTimeout,
      () => {
        const { main, land, head } = fixture();
        const before = head(main);
        const tools = temporaryDirectory("devkit-hk-");
        const cancelled = event(6, "step_completed", { name: "tests", status: "cancelled" });
        standIn(tools, "hk", [
          '[ "$1" = check ] || exit 0',
          `printf '%s' '${starts}'`,
          "echo 'private-step stderr (failed):' >&2",
          `trap 'echo ${JSON.stringify(cancelled.trim())}; exit 143' TERM`,
          "sleep 300",
        ]);
        const run = land(
          { env: isolatedEnv(tools) },
          "--compact",
          ...(jsonl ? ["--jsonl"] : []),
          "--timeout",
          "0.03",
          "--",
          quietCheck,
        );
        assertStatus(run, 1);
        assert.equal(head(main), before);
        assert.doesNotMatch(run.stdout + run.stderr, /private-detail|private-step/);
        if (jsonl) {
          const { result } = landEvents(run, "failed");
          assert.equal(result.code, "check-timeout");
          assert.equal(result.budgetMs, 1800);
          assert.ok(result.elapsedMs >= 1790);
          assert.deepEqual(
            result.activeSteps.map((step) => step.name),
            ["tests", "types"],
          );
          for (const step of result.activeSteps)
            assert.ok(step.elapsedMs > 0 && step.elapsedMs <= result.elapsedMs);
          assert.ok(existsSync(join(main, ".git", result.log)));
        } else {
          assert.match(run.stderr, /Checked HEAD: [a-f0-9]+\s+Main base: [a-f0-9]+/);
          assert.match(run.stderr, /Failure markers also found/);
          assert.match(run.stderr, /Check elapsed: \d+ ms \(budget: 1800 ms\)/);
          assert.match(run.stderr, /Active hk steps: tests \(\d+ ms\), types \(\d+ ms\)/);
        }
      },
    );
  }

  it(
    "stops an --each command after the timeout of devkit.toml and aborts the rebase",
    runnerTimeout,
    () => {
      const { main, feature, git, commit, land, head } = fixture();
      commit(main, "b.txt", "b\n");
      commit(feature, "devkit.toml", "[land]\ntimeout = 0.03\n");
      const mainBefore = head(main);
      const featureBefore = head(feature);

      const each = "git rev-parse HEAD > ../active-commit && sleep 300";
      const run = land("--json", "--expect", "2", "--each", each, "--", "true");

      const { result } = landEvents(run, "failed", false);
      assert.equal(result.step, "timeout");
      assert.equal(result.aborted, true);
      assert.equal(result.commit, readFileSync(join(main, "..", "active-commit"), "utf8").trim());
      assert.match(
        result.message,
        /Land did not update main.*--timeout or land\.timeout in devkit\.toml/,
      );
      assert.doesNotMatch(run.stdout, /sleep 300/);
      assert.match(
        readFileSync(join(main, ".git", result.log), "utf8"),
        /sleep 300` after \w+ feat: change a\.txt was stopped: it did not finish within 0\.03 min per commit\.\nRebase onto main aborted; Land did not update main, branch restored to its pre-rebase tip\. No rebase is pending\. Find what hangs/,
      );
      assert.equal(head(main), mainBefore);
      assert.equal(head(feature), featureBefore);
      assert.equal(git(feature, "status", "--porcelain"), "");
    },
  );

  it("reports a timeout before the pre-rebase hook creates sequencer state", runnerTimeout, () => {
    const { main, feature, git, head, commit, land } = fixture();
    commit(main, "other", "other\n");
    git(main, "config", "hook.slow.event", "pre-rebase");
    git(main, "config", "hook.slow.command", "sleep 300; :");
    const before = head(main);
    const tip = head(feature);
    const run = land("--json", "--timeout", "0.03", "--", "true");
    const { result } = landEvents(run, "failed", false);
    assert.equal(result.step, "timeout");
    assert.equal(result.aborted, undefined);
    assert.match(result.message, /--timeout or land\.timeout/);
    assert.doesNotMatch(result.message, /aborted/);
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);
  });

  it("stops pre-commit steps that run longer than --timeout", runnerTimeout, () => {
    const { main, feature, commit, land, head } = fixture();
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", ['case "$*" in *pre-commit*) sleep 300 ;; esac']);
    commit(feature, "hk.pkl", "// hk configuration\n");
    const mainBefore = head(main);

    const run = land(
      { env: { PATH: `${bin}:${process.env.PATH}` } },
      "--json",
      "--expect",
      "2",
      "--timeout",
      "0.03",
      "--",
      "touch ran",
    );

    const { result } = landEvents(run, "failed", false);
    assert.equal(result.step, "pre-commit");
    assert.match(
      result.message,
      /pre-commit steps were stopped: it did not finish within 0\.03 min.*--timeout or land\.timeout/,
    );
    assert.ok(readFileSync(join(main, ".git", result.log), "utf8").includes(result.message));
    assert.equal(existsSync(join(feature, "ran")), false);
    assert.equal(head(main), mainBefore);
  });

  it(
    "does not turn an interruption into a timeout while waiting for cleanup",
    runnerTimeout,
    async () => {
      const { main, landAsync, head } = fixture();
      const before = head(main);
      const landing = landAsync(
        "--jsonl",
        "--timeout",
        "0.03",
        "--",
        "trap 'sleep 2; exit 143' TERM; echo ready-for-interrupt; sleep 300",
      );
      await landing.output(/ready-for-interrupt/);
      landing.kill("SIGTERM");
      const { result } = landEvents(await landing.done, "failed");
      assert.equal(result.code, "check-interrupted");
      assert.ok(!("activeSteps" in result));
      assert.equal(head(main), before);
    },
  );

  it("keeps timeout evidence when interrupted during cleanup", runnerTimeout, async () => {
    const { main, landAsync, head } = fixture();
    const before = head(main);
    const landing = landAsync(
      "--jsonl",
      "--timeout",
      "0.03",
      "--",
      "trap 'echo cleaning-up; sleep 2; exit 143' TERM; sleep 300",
    );
    await landing.output(/cleaning-up/);
    landing.kill("SIGINT");
    const { result } = landEvents(await landing.done, "failed");
    assert.equal(result.code, "check-timeout");
    assert.equal(result.budgetMs, 1800);
    assert.equal(result.activeSteps, null);
    assert.equal(head(main), before);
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
});
