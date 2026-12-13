import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  devkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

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
