import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { configuration } from "../src/doctor/configuration.mjs";
import {
  assertStatus,
  bin,
  COMMAND_OPTIONS,
  devkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

it("refuses a survey outside a worktree without creating files", () => {
  const root = temporaryDirectory("no-worktree-");
  const result = devkit(root, isolatedEnv(), "doctor", "--standard");
  assertStatus(result, 1);
  assert.match(result.stderr, /Git repository/);
  assert.deepEqual(readdirSync(root), []);
});

it("reads table pins, overlays dotted mise keys and treats an ambiguous Pkl header as unknown", () => {
  const root = temporaryDirectory("settings-");
  writeFileSync(join(root, "mise.toml"), '[tools]\nhk="2.16.0"\ngitleaks="8.30.0"');
  writeFileSync(join(root, ".mise.toml"), '[tools]\nhk={version="2.14.0"}');
  writeFileSync(
    join(root, "hk.pkl"),
    '/*\nimport "package://github.com/mrclrchtr/devkit/releases/download/pkl-v2.10.0/devkit@2.10.0#/hk.pkl" as devkit\n*/',
  );
  const { mise, pkl } = configuration(root);
  assert.equal(mise.pin("hk"), "2.14.0");
  assert.equal(mise.pin("gitleaks"), "8.30.0");
  assert.equal(pkl, undefined);
});

it("resolves matching npm and pnpm root ranges but rejects stale lockfiles", () => {
  const root = temporaryDirectory("locked-");
  const manifest = '{"devDependencies":{"@mrclrchtr/devkit":"^2"}}';
  writeFileSync(join(root, "package.json"), manifest);
  writeFileSync(
    join(root, "package-lock.json"),
    `{"packages":{"":${manifest},"node_modules/@mrclrchtr/devkit":{"version":"2.8.0"}}}`,
  );
  assert.equal(configuration(root).cli.version, "2.8.0");
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    "importers:\n  .:\n    devDependencies:\n      '@mrclrchtr/devkit': {specifier: ^2, version: 2.9.0(peer@1)}",
  );
  writeFileSync(join(root, "pnpm-workspace.yaml"), "# no settings");
  assert.equal(configuration(root).cli.version, "2.9.0");
  assert.deepEqual(configuration(root).pm.settings, {});
  writeFileSync(join(root, "package.json"), manifest.replace("^2", "^2.1"));
  assert.equal(configuration(root).cli.version, null);
});

function fixture() {
  const root = temporaryDirectory("standard-");
  const tools = temporaryDirectory("stand-ins-");
  const env = isolatedEnv(tools);
  const git = gitIn(root, env);
  git("init", "-q", "-b", "main");
  const calls = join(tools, "calls");
  const preload = join(tools, "registry.mjs");
  writeFileSync(
    preload,
    `
    import { appendFileSync } from 'node:fs';
    globalThis.fetch = async (url) => {
      appendFileSync(${JSON.stringify(calls)}, url + '\\n');
      if (process.env.OFFLINE) throw new Error('private-output');
      if (url === 'https://registry.npmjs.org/@mrclrchtr%2fdevkit/latest') return Response.json({ version: '3.0.0' });
      if (url.endsWith('/git/matching-refs/tags/pkl-v')) return Response.json(
        ['2.9.9', '2.10.0', '3.0.0-beta'].map(v => ({ref:'refs/tags/pkl-v'+v})));
      throw new Error('unexpected URL');
    };
  `,
  );
  standIn(tools, "mise", [
    `echo "$*" >> "${calls}"`,
    'if [ -n "$OFFLINE" ]; then echo private-output >&2; exit 1; fi',
    'case "$*" in',
    '"latest hk --minimum-release-age 7d") echo 2.14.9;;',
    '"latest gitleaks --minimum-release-age 7d") echo 8.30.0;;',
    "*) exit 1;; esac",
  ]);
  const write = (file, text) => writeFileSync(join(root, file), text);
  function survey() {
    const result = spawnSync(process.execPath, ["--import", preload, bin, "doctor", "--standard"], {
      cwd: root,
      env,
      ...COMMAND_OPTIONS,
    });
    assertStatus(result, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /private-output/);
    return result.stdout;
  }
  return { root, git, env, calls, write, survey };
}

it("reports a matching pnpm checkout without changing files, running hooks or repeating lookups", () => {
  const { root, git, calls, write, survey } = fixture();
  for (const hook of [
    "pre-commit",
    "commit-msg",
    "pre-push",
    "post-checkout",
    "post-merge",
    "post-rewrite",
  ]) {
    standIn(join(root, ".git/hooks"), hook, ["touch executed"]);
  }
  write(
    ".mise.toml",
    '[settings]\nminimum_release_age="7d"\n[tools]\nhk="2.15.0"\ngitleaks="8.30.0"',
  );
  write("package.json", '{"devDependencies":{"@mrclrchtr/devkit":"3.0.0"}}');
  write("pnpm-lock.yaml", "");
  write(
    "pnpm-workspace.yaml",
    "minimumReleaseAge: 10080\nminimumReleaseAgeExclude: ['other', '@mrclrchtr/devkit']",
  );
  write(
    "hk.pkl",
    'amends "hk:/Config.pkl"\nimport "package://github.com/mrclrchtr/devkit/releases/download/pkl-v2.10.0/devkit@2.10.0#/hk.pkl" as devkit',
  );
  mkdirSync(join(root, ".github"));
  write(".github/renovate.jsonc", '{// shared\n"extends":"github>mrclrchtr/devkit"}');
  write("devkit.toml", '[land]\ncheck="mise exec -- hk check --all --quiet"');
  git("add", ".");
  const before = git("status", "--porcelain");
  const report = survey();
  assert.doesNotMatch(report, /^[!?–]/m);
  assert.match(report, /✓ Hook Baseline: 2\.10\.0 → 2\.10\.0/);
  assert.match(report, /✓ minimumReleaseAgeExclude: .*pnpm-workspace.yaml/);
  assert.match(report, /✓ post-rewrite/);
  assert.match(report, /✓ land\.check: mise exec -- hk check --all --quiet \[devkit\.toml\]/);
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 4);
  assert.equal(git("status", "--porcelain"), before);
});

it("preserves JSONL diagnostics without certifying downstream checks", () => {
  const { write, survey } = fixture();
  const command = "mise exec -- hk check --all --quiet --format jsonl";
  write("devkit.toml", `[land]\ncheck="${command}"`);
  const report = survey();
  assert.ok(report.includes(`✓ land.check: ${command} [devkit.toml]`));
  assert.match(report, /downstream script coverage is not verified/);
});

it("flags restricted, wrapped and compound Land commands without printing them", () => {
  const { write, survey } = fixture();
  const standard = "mise exec -- hk check --all --quiet";
  for (const command of [
    `${standard} --step test`,
    `private-output ${standard}`,
    `${standard} || true`,
  ]) {
    write("devkit.toml", `[land]\ncheck="${command}"`);
    const report = survey();
    assert.ok(
      report.includes(`! land.check: missing or different; expected ${standard} [devkit.toml]`),
    );
    assert.ok(!report.includes(command));
  }
});

it("uses mise without package.json, applies the hk floor and keeps a newer cooldown pin", () => {
  const { write, survey } = fixture();
  write("mise.toml", '[tools]\nhk="2.12.0"\ngitleaks="8.31.0"\n"npm:@mrclrchtr/devkit"="2.0.0"');
  const report = survey();
  assert.match(report, /! hk: 2.12.0 → 2.15.0/);
  assert.match(report, /✓ gitleaks: 8.31.0 \(keep; target 8.30.0\)/);
  assert.match(report, /! @mrclrchtr\/devkit: 2.0.0 → 3.0.0 \[mise.toml/);
  assert.match(report, /– Package cooldown .*no package.json/);
  assert.doesNotMatch(report, /post-checkout/);
  assert.match(report, /! minimum_release_age/);
  assert.match(report, /! Hook Baseline import/);
  assert.match(report, /! land.check/);
});

it("distinguishes an older locked version from a range and checks Bun settings independently", () => {
  const { write, survey } = fixture();
  write("package.json", '{"devDependencies":{"@mrclrchtr/devkit":"^2"}}');
  write(
    "bun.lock",
    '{"workspaces":{"":{"devDependencies":{"@mrclrchtr/devkit":"^2"}}},"packages":{"@mrclrchtr/devkit":["@mrclrchtr/devkit@2.9.9"],}}',
  );
  write("bunfig.toml", '[install]\nminimumReleaseAge=604800\nminimumReleaseAgeExcludes=["other"]');
  const report = survey();
  assert.match(report, /! @mrclrchtr\/devkit: 2.9.9 → 3.0.0 .*bun.lock/);
  assert.match(report, /! .*expected exact devDependency/);
  assert.match(report, /✓ minimumReleaseAge: 604800 seconds/);
  assert.match(report, /! minimumReleaseAgeExcludes/);
});

it("keeps independent evidence offline and omits parser diagnostics and raw tool output", () => {
  const { write, survey, env } = fixture();
  env.OFFLINE = "1";
  write("mise.toml", '[tools]\nhk="2.16.0"');
  write("devkit.toml", '[land]\ncheck="private-output');
  write("package.json", '{"devDependencies":{"@mrclrchtr/devkit":"private-output"}}');
  write(
    "hk.pkl",
    '// import "package://github.com/mrclrchtr/devkit/releases/download/pkl-v2.10.0/devkit@2.10.0#/hk.pkl" as devkit',
  );
  const report = survey();
  assert.match(report, /\? hk: 2.16.0 → unavailable/);
  assert.equal(report.match(/→ unavailable/g).length, 4);
  assert.match(report, /\? land.check/);
  assert.match(report, /! Hook Baseline import/);
  assert.match(report, /! Renovate extends/);
});
