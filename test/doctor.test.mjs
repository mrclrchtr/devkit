import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { hasActiveHook } from "../src/doctor.mjs";
import {
  assertStatus,
  devkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

it("distinguishes disabled hooks and events from a mixed list with an active hook", () => {
  const disabled = "disabled\tfirst\nevent-disabled\tsecond\n";
  assert.equal(hasActiveHook(disabled), false);
  assert.equal(hasActiveHook(disabled + "third\n"), true);
});

it("counts enabled config hooks without executing them or requiring hook files", (t) => {
  const root = temporaryDirectory("doctor-hooks-");
  const tools = join(root, "tools");
  const env = isolatedEnv(tools);
  const git = gitIn(root, env);
  git("init", "-q", "-b", "main");
  for (const tool of ["mise", "gh", "lsof"]) standIn(tools, tool, ["exit 0"]);
  for (const hook of ["pre-commit", "commit-msg", "pre-push"]) {
    git("config", `hook.hk-${hook}.event`, hook);
    git("config", `hook.hk-${hook}.command`, "touch executed");
  }
  const probe = spawnSync("git", ["hook", "list", "pre-commit"], { cwd: root, env });
  if (
    probe.status === 129 ||
    (probe.status === 1 && probe.stderr.toString().includes("'hook' is not a git command"))
  ) {
    return t.skip("Git lacks hook list");
  }
  const active = devkit(root, env, "doctor");
  assertStatus(active, 0);
  git("config", "hook.hk-pre-push.enabled", "false");
  const disabled = devkit(root, env, "doctor");
  assertStatus(disabled, 1);
  assert.match(disabled.stdout, /✗ pre-push/);
  assert.equal(git("config", "hook.hk-pre-push.enabled"), "false");
  git("config", "hook.hk-pre-push.enabled", "true");
  git("config", "hook.pre-push.enabled", "false");
  if (git("hook", "list", "pre-push").startsWith("event-disabled\t")) {
    const event = devkit(root, env, "doctor");
    assertStatus(event, 1);
    assert.match(event.stdout, /✗ pre-push/);
    assert.equal(git("config", "hook.pre-push.enabled"), "false");
  }
  assert.equal(git("status", "--porcelain", "--", "executed"), "");
});

it("reports independent setup problems and treats optional tools as warnings", () => {
  const root = temporaryDirectory("doctor-");
  const tools = join(root, "tools");
  const env = isolatedEnv(tools);
  const git = gitIn(root, env);
  git("init", "-q", "-b", "main");
  git("config", "core.hooksPath", ".custom");
  const hooks = join(root, ".custom");
  mkdirSync(hooks);
  standIn(tools, "mise", ["exit 0"]);
  standIn(tools, "lsof", ["exit 1"]);
  standIn(tools, "gh", ["echo gh-private-output", "exit 1"]);
  standIn(tools, "pnpm", ["exit 1"]);
  writeFileSync(join(root, "pnpm-lock.yaml"), "");
  const config = join(root, "devkit.toml");
  writeFileSync(config, "[typo]");
  const before = git("status", "--porcelain");
  const broken = devkit(root, env, "doctor");
  assertStatus(broken, 1);
  assert.match(broken.stdout, /unknown table/);
  assert.match(broken.stdout, /✗ pre-push/);
  assert.match(broken.stdout, /✗ pnpm/);
  assert.equal(git("status", "--porcelain"), before);
  for (const hook of ["pre-commit", "commit-msg", "pre-push"]) standIn(hooks, hook, ["exit 1"]);
  standIn(tools, "pnpm", ["exit 0"]);
  writeFileSync(config, "");
  const result = devkit(root, env, "doctor");
  assertStatus(result, 0);
  assert.match(result.stdout, /! lsof/);
  assert.match(result.stdout, /! GitHub authentication/);
  assert.doesNotMatch(result.stdout + result.stderr, /gh-private-output/);
});
