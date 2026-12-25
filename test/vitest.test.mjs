import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { it } from "node:test";

import { MAX_REPORT, writeFailureReport } from "../src/land/failure-report.mjs";
import { failureReport } from "../src/vitest/results.mjs";
import { assertStatus, COMMAND_OPTIONS, isolatedEnv, temporaryDirectory } from "./helpers.mjs";

function moduleResult(project, file, children, errors = []) {
  return { project, relativeModuleId: file, children, errors: () => errors };
}

it("distinguishes projects and counts only final results and direct errors", () => {
  const error = { message: "SECRET" };
  const child = (state) => ({ type: "test", result: () => ({ state, errors: [error] }) });
  const suite = { type: "suite", children: [child("failed")], errors: () => [error] };
  const modules = [
    moduleResult("SECRET A", "same.ts", [child("passed"), child("pending"), suite]),
    moduleResult("SECRET B", "same.ts", [child("skipped"), suite]),
    moduleResult("SECRET A", "../SECRET", [], [error]),
  ];
  const report = failureReport(modules, [error], new WeakMap(), "test");
  assert.deepEqual(report.totals, { passed: 1, failed: 2, skipped: 1, errors: 4 });
  assert.deepEqual(
    report.failures.map(({ name, reason }) => [name, reason]),
    [
      ["Project 1 > Suite 1", "suite-failed"],
      ["Project 1 > Suite 1 > Test 1", "test-failed"],
      ["Project 2 > Suite 1", "suite-failed"],
      ["Project 2 > Suite 1 > Test 1", "test-failed"],
      ["Module 3", "collection-failed"],
      [undefined, "unhandled-error"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /SECRET/);
});

it("publishes complete UTF-8 reports up to the limit and preserves the last usable failure", () => {
  const root = temporaryDirectory("devkit-report-");
  const file = join(root, "report");
  const item = { step: "test", name: "é" };
  const report = { version: 1, failures: [item] };
  item.name += "x".repeat(MAX_REPORT - Buffer.byteLength(JSON.stringify(report)));
  writeFailureReport(file, report);
  const bytes = readFileSync(file);
  assert.equal(bytes.length, MAX_REPORT);
  assert.deepEqual(JSON.parse(bytes.toString()), report);
  item.name += "x";
  writeFailureReport(file, report);
  writeFailureReport(file, { version: 1, failures: [] });
  assert.deepEqual(readFileSync(file), bytes);
  item.name = "replacement";
  writeFailureReport(file, report);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), report);
  mkdirSync(join(root, "directory"));
  assert.throws(() => writeFailureReport(join(root, "directory"), report));
  assert.deepEqual(readdirSync(root).sort(), ["directory", "report"]);
});

function fixture(source) {
  const cwd = temporaryDirectory("devkit-vitest-");
  const modules = join(cwd, "node_modules");
  mkdirSync(join(modules, "@mrclrchtr"), { recursive: true });
  symlinkSync(resolve(import.meta.dirname, ".."), join(modules, "@mrclrchtr/devkit"));
  symlinkSync(resolve(import.meta.dirname, "../node_modules/vitest"), join(modules, "vitest"));
  writeFileSync(join(cwd, "jobs.test.mjs"), source);
  const report = join(cwd, "failures.json");
  function run(env, ...args) {
    return spawnSync(process.execPath, [join(modules, "vitest/vitest.mjs"), "run", ...args], {
      ...COMMAND_OPTIONS,
      cwd,
      env: { ...isolatedEnv(), ...env },
    });
  }
  return { cwd, report, run };
}

it("runs alongside agent and JSON once, snapshotting labels but not payloads or runtime mutations", () => {
  const { cwd, run, report } = fixture(`import { test, describe } from 'vitest'
import { appendFileSync } from 'node:fs'
appendFileSync('runs', 'x')
const fail = () => { throw Error('SECRET') }
describe('SECRET', { meta: { devkitName: 'Jobs' } }, () => {
  test('SECRET', ({ task }) => { task.meta.devkitName = 'SECRET'; fail() })
  describe('SECRET', () => {
    test.each(['SECRET', 'SECRET'])('%s', fail)
  })
  test('SECRET', { meta: { devkitName: 'Same' } }, fail)
  test('SECRET', { meta: { devkitName: 'Same' } }, fail)
})
describe('SECRET', () => {
  test('SECRET', fail)
})`);
  const args = [
    "--reporter=agent",
    "--reporter=json",
    "--outputFile.json=timing.json",
    "--reporter=@mrclrchtr/devkit/vitest",
  ];
  const off = run({}, ...args);
  assertStatus(off, 1);
  assert.equal(existsSync(report), false);
  const result = run({ DEVKIT_LAND_FAILURE_REPORT: report }, ...args, "--includeTaskLocation");
  assertStatus(result, 1);
  assert.equal(readFileSync(join(cwd, "runs"), "utf8"), "xx");
  assert.equal(JSON.parse(readFileSync(join(cwd, "timing.json"), "utf8")).numFailedTests, 6);
  const json = readFileSync(report, "utf8");
  assert.doesNotMatch(json, /SECRET/);
  const { failures, totals } = JSON.parse(json);
  assert.deepEqual(totals, { failed: 6, passed: 0, skipped: 0, errors: 0 });
  assert.deepEqual(
    failures.map((entry) => entry.name),
    [
      "Jobs > Test 1 (line 6)",
      "Jobs > Suite 1 > Test 1 (line 8)",
      "Jobs > Suite 1 > Test 2 (line 8)",
      "Jobs > Same (Test 2) (line 10)",
      "Jobs > Same (Test 3) (line 11)",
      "Suite 2 > Test 1 (line 14)",
    ],
  );
  assert.doesNotMatch(result.stdout + result.stderr, /failures\.json|Jobs > Test/);
});

it("distinguishes collection errors from file-level teardown failures", () => {
  const { cwd, run, report } = fixture(`import { test, afterAll } from 'vitest'
test('ok', () => {})
afterAll(() => { throw Error() })`);
  writeFileSync(join(cwd, "bad.test.mjs"), "throw Error()");
  writeFileSync(join(cwd, "empty.test.mjs"), "");
  const result = run({ DEVKIT_LAND_FAILURE_REPORT: report }, "--reporter=@mrclrchtr/devkit/vitest");
  assertStatus(result, 1);
  const { failures, totals } = JSON.parse(readFileSync(report, "utf8"));
  assert.deepEqual(totals, { passed: 1, failed: 0, skipped: 0, errors: 3 });
  assert.deepEqual(Object.fromEntries(failures.map(({ file, reason }) => [file, reason])), {
    "jobs.test.mjs": "suite-failed",
    "bad.test.mjs": "collection-failed",
    "empty.test.mjs": "collection-failed",
  });
});

it("does not publish runtime metadata from replayed blobs", () => {
  const { run, report } = fixture(`import { test } from 'vitest'
test('x', ({ task }) => { task.meta.devkitName = 'SECRET'; throw Error() })`);
  assertStatus(run({}, "--reporter=blob"), 1);
  const result = run(
    { DEVKIT_LAND_FAILURE_REPORT: report },
    "--merge-reports",
    "--reporter=@mrclrchtr/devkit/vitest",
  );
  assertStatus(result, 1);
  assert.equal(existsSync(report), false);
});

it("does not replace an earlier failure with an ignored unhandled rejection", () => {
  const { run, report } = fixture(`import { test } from 'vitest'
test('ok', async () => {
  Promise.reject(Error())
  await new Promise(resolve => setTimeout(resolve, 20))
})`);
  writeFileSync(report, "previous");
  const result = run(
    { DEVKIT_LAND_FAILURE_REPORT: report },
    "--reporter=@mrclrchtr/devkit/vitest",
    "--dangerouslyIgnoreUnhandledErrors",
  );
  assertStatus(result, 0);
  assert.equal(readFileSync(report, "utf8"), "previous");
});

it("accepts an hk step and reports defaults without location tracking", () => {
  const { cwd, run, report } = fixture(
    `import { test } from 'vitest'; test('x', () => { throw Error() })`,
  );
  writeFileSync(
    join(cwd, "vitest.config.mjs"),
    `export default { test: { reporters: [['@mrclrchtr/devkit/vitest', { step: 'integration' }]] } }`,
  );
  const result = run({ DEVKIT_LAND_FAILURE_REPORT: report });
  assertStatus(result, 1);
  assert.equal(result.stdout + result.stderr, "");
  assert.deepEqual(JSON.parse(readFileSync(report, "utf8")).failures, [
    { step: "integration", file: "jobs.test.mjs", name: "Test 1", reason: "test-failed" },
  ]);
});

it("keeps a green run silent and successful when either hook receives invalid results", () => {
  const { cwd, run, report } = fixture(`import { test } from 'vitest'; test('x', () => {})`);
  writeFileSync(
    join(cwd, "broken.mjs"),
    `import Reporter from '@mrclrchtr/devkit/vitest'
export default class extends Reporter {
  onTestModuleCollected() { super.onTestModuleCollected(null) }
  onTestRunEnd() {
    super.onTestRunEnd(undefined, [])
    super.onTestRunEnd([{ children: [{ result: () => null }], errors: () => [] }], [])
    super.onTestRunEnd([], [new Error()])
  }
}`,
  );
  const result = run({ DEVKIT_LAND_FAILURE_REPORT: cwd }, "--reporter=./broken.mjs");
  assertStatus(result, 0);
  assert.equal(result.stdout + result.stderr, "");
  assert.equal(existsSync(report), false);
});
