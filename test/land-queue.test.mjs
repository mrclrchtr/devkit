import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { joinQueue } from "../src/land/queue.mjs";
import { temporaryDirectory } from "./helpers.mjs";

function attempt() {
  return { id: randomUUID(), pid: process.pid, since: new Date().toISOString() };
}

it("orders by complete appends, not publication time, across interrupted registrations", () => {
  const dir = temporaryDirectory("land-queue-");
  const journal = join(dir, "order");
  const early = attempt();
  const dead = attempt();
  const first = attempt();
  const history = Array.from({ length: 10_000 }, () => `\n${randomUUID()};`).join("");
  writeFileSync(journal, history + "\n1234\n" + dead.id);
  for (const entry of [early, dead]) writeFileSync(join(dir, entry.id), JSON.stringify(entry));
  const queue = joinQueue(dir, first, (entry) => entry.id !== dead.id);
  assert.deepEqual(queue.pending(), [first]);
  assert.equal(existsSync(join(dir, dead.id)), false);
  appendFileSync(journal, `\n${early.id};`);
  assert.deepEqual(queue.pending(), [first, early]);
  const last = attempt();
  const other = joinQueue(dir, last, () => true);
  assert.deepEqual(other.pending(), [first, early, last]);
  queue.leave();
  assert.deepEqual(other.pending(), [early, last]);
});

it("refuses ambiguous registration and unreadable active identities", () => {
  const dir = temporaryDirectory("land-queue-");
  const first = attempt();
  const queue = joinQueue(dir, first, () => true);
  const next = joinQueue(dir, attempt(), () => true);
  assert.equal(next.pending()[0].id, first.id);
  writeFileSync(join(dir, first.id), "{}");
  assert.throws(() => next.pending(), /invalid queue entry/);
  queue.leave();
  appendFileSync(join(dir, "order"), `\n${first.id};`);
  assert.throws(() => next.pending(), /duplicate queue ticket/);
});
