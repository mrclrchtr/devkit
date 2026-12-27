import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { withCapacityProgress } from "@mrclrchtr/devkit/capacity";

import {
  assertStatus,
  COMMAND_OPTIONS,
  isolatedEnv,
  temporaryDirectory,
  waitFor,
} from "./helpers.mjs";

it("relays buffered child notices once, across reads and nested wrappers", async () => {
  const lines = [];
  let path;
  const result = await withCapacityProgress(
    async (env) => {
      path = env.DEVKIT_CAPACITY_PROGRESS_FILE;
      assert.equal(statSync(path).mode & 0o077, 0);
      const status = await withCapacityProgress(
        async (nested) => {
          assert.equal(nested, env);
          const child = spawn(
            process.execPath,
            [
              "-e",
              `
        const { appendFileSync } = require('node:fs');
        const path = process.env.DEVKIT_CAPACITY_PROGRESS_FILE;
        process.stdout.write('buffered');
        process.stdin.once('data', () => {
          appendFileSync(path, 'waiting\\n');
          process.stdin.once('data', () => {
            appendFileSync(path, 'running\\n');
            process.exit(7);
          });
        });
      `,
            ],
            { env: nested },
          );
          const closed = once(child, "close");
          try {
            await once(child.stdout, "data");
            child.stdin.write("next");
            await waitFor(() => lines.includes("waiting"), "missing live notice");
            assert.equal(child.exitCode, null);
            child.stdin.end("finish");
            return (await closed)[0];
          } finally {
            child.kill();
            await closed;
          }
        },
        { env, report: (line) => lines.push(`duplicate ${line}`) },
      );
      assert.ok(existsSync(path));
      return status;
    },
    { env: isolatedEnv(), report: (line) => lines.push(line) },
  );
  assert.equal(result, 7);
  assert.deepEqual(lines, ["waiting", "running"]);
  assert.ok(!existsSync(path));
});

it("drains a fixed snapshot across UTF-8 and block boundaries, rejecting malformed lines", async () => {
  const lines = [];
  let path;
  const limit = "🚀".repeat(500);
  await withCapacityProgress(
    async (env) => {
      path = env.DEVKIT_CAPACITY_PROGRESS_FILE;
      // The first read ends inside an oversized line. The second splits a code point.
      appendFileSync(path, "x".repeat(65536) + "tail\n" + "a\n".repeat(32765) + "🚀\n");
      appendFileSync(path, Buffer.from([0xff, 10]));
      appendFileSync(
        path,
        `bad\r\nbad\u001b\nbad\u200b\nbad\u2028\nbad\u2029\n${limit}a\n${limit}\nlast\npartial`,
      );
    },
    {
      env: isolatedEnv(),
      report(line) {
        if (!lines.length) appendFileSync(path, "later\n");
        lines.push(line);
      },
    },
  );
  assert.equal(lines.length, 32768);
  assert.deepEqual(lines.slice(-3), ["🚀", limit, "last"]);
});

it("isolates live and final reporter failures and cleans up after cancellation", async () => {
  const listeners = process.listenerCount("exit");
  const failure = new Error("cancelled");
  const seen = [];
  let path;
  await assert.rejects(
    withCapacityProgress(
      async (env) => {
        path = env.DEVKIT_CAPACITY_PROGRESS_FILE;
        appendFileSync(path, "waiting\n");
        await waitFor(() => seen.length, "missing live report");
        appendFileSync(path, "stopped\n");
        throw failure;
      },
      {
        env: isolatedEnv(),
        report(line) {
          seen.push(line);
          throw new Error("broken reporter");
        },
      },
    ),
    (error) => error === failure,
  );
  assert.deepEqual(seen, ["waiting", "stopped"]);
  assert.equal(process.listenerCount("exit"), listeners);
  assert.ok(!existsSync(path));
});

it("keeps stdout structured and runs even when the temporary directory is unavailable", () => {
  const root = temporaryDirectory("devkit-no-progress-");
  const script = `
    import { withCapacityProgress } from '@mrclrchtr/devkit/capacity';
    import { appendFileSync } from 'node:fs';
    process.exitCode = await withCapacityProgress(async (env) => {
      if (env.DEVKIT_CAPACITY_PROGRESS_FILE) appendFileSync(env.DEVKIT_CAPACITY_PROGRESS_FILE, 'waiting\\n');
      console.log('{}');
      return 9;
    });`;
  for (const TMPDIR of [root, join(root, "missing")]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      ...COMMAND_OPTIONS,
      env: { ...isolatedEnv(), TMPDIR },
    });
    assertStatus(result, 9);
    assert.equal(result.stdout, "{}\n");
    assert.match(result.stderr, TMPDIR === root ? /waiting/ : /Cannot create/);
  }
});

it("removes the owned file when the caller exits from its signal handler", async () => {
  const marker = join(temporaryDirectory("devkit-progress-exit-"), "path");
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { withCapacityProgress } from '@mrclrchtr/devkit/capacity';
    import { writeFileSync } from 'node:fs';
    process.once('SIGTERM', () => process.exit(143));
    await withCapacityProgress(async (env) => {
      writeFileSync(${JSON.stringify(marker)}, env.DEVKIT_CAPACITY_PROGRESS_FILE);
      await new Promise(resolve => setTimeout(resolve, 30000));
    });`,
    ],
    { env: isolatedEnv() },
  );
  const closed = once(child, "close");
  try {
    await waitFor(
      () => existsSync(marker) && readFileSync(marker, "utf8"),
      "missing progress path",
    );
    const path = readFileSync(marker, "utf8");
    assert.ok(existsSync(path));
    child.kill("SIGTERM");
    assert.deepEqual(await closed, [143, null]);
    assert.ok(!existsSync(path));
    assert.throws(() => appendFileSync(path, "late notice\\n"), { code: "ENOENT" });
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
});
