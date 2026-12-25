import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hkFailures } from "../src/land/hk-failures.mjs";

const cwd = mkdtempSync(join(tmpdir(), "devkit-land-diagnostics-"));
try {
  // Keep the pinned executables, but not the outer Git, hk or test runner state.
  // hk replaces both the combined log and the step logs on every run.
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    HK_CONFIG_DIR: join(cwd, ".git/config-dir"),
    HK_CACHE_DIR: join(cwd, ".git/cache"),
    HK_OUTPUT_DIR: join(cwd, ".git/output"),
    HK_OUTPUT_FILE: join(cwd, ".git/output.log"),
  };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd, env });
  writeFileSync(
    join(cwd, "hk.pkl"),
    `
amends "hk:/Config.pkl"
steps {
  ["lint/js"] {
    check = "echo lint-out; echo lint-err >&2; exit 1"
    output_summary = "combined"
  }
  ["noise"] { check = "echo harmless >&2" }
  ["node"] { check = "node --test node.test.mjs" }
  ["bun"] { check = "bun test bun.test.mjs" }
}
`,
  );
  writeFileSync(
    join(cwd, "node.test.mjs"),
    `
import assert from "node:assert/strict";
import { test } from "node:test";
test("pass", () => assert.equal(1, 1));
test("fail", () => assert.equal("private-node", "expected"));
`,
  );
  writeFileSync(
    join(cwd, "bun.test.mjs"),
    `
import { expect, test } from "bun:test";
test("pass", () => expect(1).toBe(1));
test("fail", () => expect("private-bun").toBe("expected"));
test.skip("skip", () => {});
test.todo("todo");
`,
  );
  execFileSync("git", ["add", "."], { cwd, env });
  const result = spawnSync("hk", ["check", "--all", "--quiet", "--no-fail-fast"], {
    cwd,
    env,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 1, result.stderr);

  // A setup error or a skipped step must not count as an expected failure.
  const log = (name) => readFileSync(join(env.HK_OUTPUT_DIR, name + ".log"), "utf8");
  const lint = log("lint%2Fjs");
  assert.match(lint, /lint-out/);
  assert.match(lint, /lint-err/);
  assert.match(log("noise"), /harmless/);
  assert.match(log("node"), /private-node/);
  assert.match(log("bun"), /private-bun/);

  const steps = new Map();
  hkFailures(env.HK_OUTPUT_DIR, steps);
  assert.deepEqual(
    steps,
    new Map([
      ["lint/js", "failed"],
      ["node", "1 failed, 1 passed"],
      ["bun", "1 failed, 1 passed"],
    ]),
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
