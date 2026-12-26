import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { experiment } from "./experiment.mjs";

await experiment(2, async ({ start, status, root, env }) => {
  const marker = join(root, "unexpected");
  const phase = (project, code) =>
    start({ project, cpu: 2, command: [process.execPath, "-e", code, marker] });
  const held = phase("holder", "setTimeout(() => {}, 60000)");
  await until(() => status().holders[0]?.project === "holder");

  const cancelled = phase("cancelled", "require('node:fs').writeFileSync(process.argv[1], 'ran')");
  await until(() => status().queue[0]?.project === "cancelled");
  const snapshot = status();
  assert.doesNotMatch(JSON.stringify(snapshot), /unexpected|writeFileSync/);
  const resources = JSON.parse(
    execFileSync("pitchfork", ["resources", "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 5000,
    }),
  );
  assert.equal(
    resources.granted[0].holder.Exec.name,
    `holder/${snapshot.holders[0].checkout}/check`,
  );
  assert.equal(
    resources.queued[0].holder.Exec.name,
    `cancelled/${snapshot.queue[0].checkout}/check`,
  );
  cancelled.stop();
  assert.equal((await cancelled.done).code, 143);
  await until(() => status().queue.length === 0);
  assert.equal(existsSync(marker), false);

  const failed = phase("failure", "process.exitCode = 42");
  await until(() => status().queue[0]?.project === "failure");
  assert.equal(status().holders[0].project, "holder");
  held.stop();
  assert.equal((await held.done).code, 143);
  assert.equal((await failed.done).code, 42);
  assert.equal((await phase("success", "void 0").done).code, 0);
  assert.equal(existsSync(marker), false);
  await until(() => status().holders.length === 0 && status().queue.length === 0);
  // Probe the upstream hard-kill limitation, not a guarantee of overlap.
  // Kill only our own client. Its synthetic child has a bounded lifetime.
  const worker = join(root, "probe.mjs");
  writeFileSync(
    worker,
    `
    import { existsSync, writeFileSync } from "node:fs";
    import { setTimeout as sleep } from "node:timers/promises";
    writeFileSync("ready", "");
    const end=Date.now()+15000;
    while(!existsSync("release") && Date.now()<end)await sleep(50);
    writeFileSync("finished", "");
  `,
  );
  const client = spawn("pitchfork", ["exec", "--cpu", "2", "--", process.execPath, worker], {
    cwd: root,
    env,
    stdio: "ignore",
  });
  const exit = once(client, "close");
  void exit.catch(() => {});
  try {
    await until(() => existsSync(join(root, "ready")));
    assert.ok(client.kill("SIGKILL"));
    assert.equal((await exit)[1], "SIGKILL");
    const successor = phase("successor", "void 0");
    assert.equal((await successor.done).code, 0);
    console.log(
      "Successor admitted before the surviving worker finished:",
      !existsSync(join(root, "finished")),
    );
  } finally {
    if (client.exitCode === null && client.signalCode === null) client.kill("SIGTERM");
    writeFileSync(join(root, "release"), "");
    if (existsSync(join(root, "ready"))) await until(() => existsSync(join(root, "finished")));
  }
  console.log("Passed: shared budget, queue cancellation, holder cancellation, failure and reuse.");
});

async function until(predicate) {
  const deadline = performance.now() + 10000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error("Timed out waiting for Pitchfork state.");
    await sleep(100);
  }
}
