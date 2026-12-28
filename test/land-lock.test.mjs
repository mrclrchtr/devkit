import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { acquireLandLock } from "../src/land/lock.mjs";
import { assertStatus, landFixture, temporaryDirectory } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land lock", () => {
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
    commit(main, "other.txt", "new base\n");
    git(main, "config", "hook.wait.event", "pre-rebase");
    git(main, "config", "hook.wait.command", "while ! test -f ../rebased; do sleep 0.1; done; :");
    const holder = landAsync(
      "--timeout",
      "0.5",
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
});
