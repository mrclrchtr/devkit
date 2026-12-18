import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  bin,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
  waitFor,
} from "./helpers.mjs";

const progressUrl = new URL("../src/capacity/progress.mjs", import.meta.url).href;

function cleanEnv() {
  const env = isolatedEnv();
  delete env.DEVKIT_CAPACITY_PROGRESS_FILE;
  delete env.DEVKIT_CAPACITY_ACTIVE;
  delete env.DEVKIT_LAND_ACTIVE;
  return env;
}

/** A repository with `main` checked out and a linked worktree on `feature`, one commit ahead. */
function fixture() {
  const root = temporaryDirectory("devkit-capacity-land-");
  const main = join(root, "main");
  const feature = join(root, "feature");
  const env = cleanEnv();
  const at = (cwd) => gitIn(cwd, env);
  const mainGit = at(main);
  const featureGit = at(feature);
  at(root)("init", "-q", "-b", "main", main);
  mainGit("config", "user.name", "Capacity land test");
  mainGit("config", "user.email", "capacity-land@example.invalid");
  writeFileSync(join(main, "a.txt"), "base\n");
  mainGit("add", "a.txt");
  mainGit("commit", "-q", "--no-verify", "-m", "feat: base");
  mainGit("worktree", "add", "-q", "-b", "feature", feature);
  writeFileSync(join(feature, "a.txt"), "feature\n");
  featureGit("add", "a.txt");
  featureGit("commit", "-q", "--no-verify", "-m", "feat: change");
  const head = (cwd) => at(cwd)("rev-parse", "HEAD");
  return { root, main, feature, env, head, mainGit, featureGit };
}

function startLand(cwd, env, args) {
  const child = spawn(process.execPath, [bin, "land", ...args], { cwd, env });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const done = new Promise((resolve) =>
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr })),
  );
  return { child, done, read: () => ({ stdout, stderr }) };
}

it("shows the CPU budget hint in compact Land output and the check log", async () => {
  const { root, main, feature, env, head } = fixture();
  const before = head(main);
  standIn(root, "pitchfork", [`echo '{"budget":{"cpu":0},"private":"SECRET"}'`]);
  env.PATH = `${root}:${env.PATH}`;
  const result = await startLand(feature, env, [
    "--compact",
    "--",
    process.execPath,
    bin,
    "capacity",
    "status",
  ]).done;
  assertStatus(result, 1);
  assert.equal(head(main), before);
  const log = readFileSync(result.stderr.match(/Full log: (.+)/)[1], "utf8");
  for (const output of [result.stdout, log]) {
    assert.match(
      output,
      /devkit capacity status.*same environment.*HOME.*Pitchfork state directory/,
    );
    assert.doesNotMatch(output, /SECRET/);
  }
  assert.match(log, /settings\.supervisor\.resources\.cpu/);
});

it("relays sanitized capacity notices live through a buffered Land check with land origin", async () => {
  const { root, main, feature, env, head } = fixture();
  const marker = join(root, "check.json");
  const release = join(root, "release");
  const check = join(root, "buffered-check.mjs");
  writeFileSync(
    check,
    `
    import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
    import { setTimeout as sleep } from "node:timers/promises";
    import { notice } from ${JSON.stringify(progressUrl)};
    const progress = process.env.DEVKIT_CAPACITY_PROGRESS_FILE;
    writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
      land: process.env.DEVKIT_LAND_ACTIVE ?? null,
      path: progress ?? null,
      mode: progress ? statSync(progress).mode & 0o777 : null,
    }));
    if (!progress) process.exit(11);
    appendFileSync(progress, "unsafe " + String.fromCharCode(27) + "[31m ignored\\n");
    notice("Waiting for capacity: demo feature app-tests (wait 2s, queue 1)");
    while (!existsSync(${JSON.stringify(release)})) await sleep(25);
    notice("Running app-tests");
  `,
  );
  const landing = startLand(feature, env, ["--no-rebase", "--", process.execPath, check]);
  try {
    await waitFor(
      () => landing.read().stdout.includes("Waiting for capacity: demo feature app-tests"),
      "Land did not relay the capacity notice while its check was still running",
    );
    assert.equal(landing.child.exitCode, null, "the check exited before the observer saw the wait");
    const recorded = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(recorded.land, "1");
    assert.ok(recorded.path);
    assert.match(recorded.path, /devkit-land-progress-[a-f0-9-]+\.tmp$/);
    assert.equal(recorded.mode & 0o077, 0, "the progress file must stay private");
    assert.equal(existsSync(recorded.path), true);
    writeFileSync(release, "");
    const result = await landing.done;
    assertStatus(result, 0);
    assert.match(result.stdout, /Running app-tests/);
    assert.doesNotMatch(result.stdout, /unsafe|ignored/);
    assert.equal(existsSync(recorded.path), false, "Land must remove the progress file");
    assert.equal(head(main), head(feature));
  } finally {
    landing.child.kill("SIGKILL");
    await landing.done;
  }
});

it("refuses to acquire the Land Lock inside a capacity reservation", () => {
  const { root, main, feature, env, head } = fixture();
  const before = { main: head(main), feature: head(feature) };
  const result = spawnSync(
    process.execPath,
    [bin, "land", "--no-rebase", "--", "touch", join(root, "ran")],
    {
      cwd: feature,
      env: { ...env, DEVKIT_CAPACITY_ACTIVE: "1" },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  assertStatus(result, 1);
  assert.match(result.stderr, /Land Lock/);
  assert.match(result.stderr, /DEVKIT_CAPACITY_ACTIVE/);
  assert.match(result.stderr, /unchanged/);
  assert.equal(existsSync(join(main, ".git", "devkit-land.lock")), false);
  assert.equal(existsSync(join(root, "ran")), false);
  assert.equal(head(main), before.main);
  assert.equal(head(feature), before.feature);
});

it("lets a standalone buffered wrapper see sanitized notices before the child exits", async () => {
  const root = temporaryDirectory("devkit-capacity-standalone-");
  const path = join(root, "progress");
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { notice } from ${JSON.stringify(progressUrl)};
        notice("Waiting for capacity: demo wt1 app-tests (wait 2s)");
        notice("bad\\nINJECTED" + String.fromCharCode(27) + "[31m");
        await new Promise((resolve) => setTimeout(resolve, 3000));
      `,
    ],
    {
      env: { ...cleanEnv(), DEVKIT_CAPACITY_PROGRESS_FILE: path },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const closed = new Promise((resolve) => child.on("close", resolve));
  try {
    await waitFor(
      () => existsSync(path) && readFileSync(path, "utf8").includes("\n"),
      "no standalone notice arrived",
    );
    assert.equal(child.exitCode, null, "the child exited before the observer saw the wait");
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    assert.equal(lines[0], "Waiting for capacity: demo wt1 app-tests (wait 2s)");
    assert.equal(lines.length, 2);
    assert.doesNotMatch(lines[1], /\p{Cc}/u);
    assert.notEqual(lines[1], "INJECTED");
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
  const direct = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { notice } from ${JSON.stringify(progressUrl)}; notice("Waiting alone");`,
    ],
    { env: cleanEnv(), encoding: "utf8", timeout: 60_000 },
  );
  assertStatus(direct, 0);
  assert.match(direct.stderr, /Waiting alone/);
  assert.equal(direct.stdout, "");
});
