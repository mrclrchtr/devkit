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
  for (const flags of [["--standard"], ["--json", "--standard"], ["--json"]]) {
    const result = devkit(root, isolatedEnv(), "doctor", ...flags);
    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      flags.includes("--standard") ? /Git repository/ : /Usage: devkit doctor/,
    );
  }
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
      if (process.env.BAD_TAG && url.includes('matching-refs'))
        return Response.json([{ref:'refs/tags/pkl-v2.10.0'}, {}]);
      if (process.env.BROKEN_BODIES) {
        if (url.includes('registry.npmjs.org')) return new Response('{');
        return {ok:true, async json() { throw new TypeError('private-output'); }};
      }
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
  function survey(...args) {
    const result = spawnSync(
      process.execPath,
      ["--import", preload, bin, "doctor", "--standard", ...args],
      {
        cwd: root,
        env,
        ...COMMAND_OPTIONS,
      },
    );
    assertStatus(result, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /private-output/);
    if (!args.length) assert.doesNotMatch(result.stdout, /private-pin/);
    return result.stdout;
  }
  function json() {
    const { schemaVersion, findings } = JSON.parse(survey("--json"));
    assert.equal(schemaVersion, 1);
    const byId = Object.fromEntries(findings.map((item) => [item.id, item]));
    assert.equal(Object.keys(byId).length, findings.length);
    return byId;
  }
  return { root, git, env, calls, write, survey, json };
}

it("reports a matching pnpm checkout without changing files, running hooks or repeating lookups", () => {
  const { root, git, calls, write, survey, json } = fixture();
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
  const findings = json();
  assert.equal(Object.keys(findings).length, 17);
  for (const finding of Object.values(findings)) assert.equal(finding.status, "match", finding.id);
  assert.deepEqual(findings["package.devkit_exception"].current, ["other", "@mrclrchtr/devkit"]);
  assert.equal(findings["hook.post-rewrite"].current, true);
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 8);
  assert.equal(git("status", "--porcelain"), before);
});

it("preserves JSONL diagnostics without certifying downstream checks", () => {
  const { write, survey, json } = fixture();
  const command = "mise exec -- hk check --all --quiet --format jsonl";
  write("devkit.toml", `[land]\ncheck="${command}"`);
  const report = survey();
  assert.ok(report.includes(`✓ land.check: ${command} [devkit.toml]`));
  assert.match(report, /downstream script coverage is not verified/);
  const land = json()["land.check"];
  assert.equal(land.status, "match");
  assert.equal(land.target, command);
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
  const { write, survey, json } = fixture();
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
  write("devkit.toml", '[land]\ncheck="pnpm run verify"');
  const findings = json();
  assert.equal(findings["version.gitleaks"].status, "match");
  assert.equal(findings["version.hk"].status, "deviation");
  assert.equal(findings["version.hk"].target, "2.15.0");
  assert.equal(findings["hook.post-checkout"].status, "not_applicable");
  assert.equal(findings["package.minimum_release_age"].reason.current, "no_manifest");
  assert.equal(findings["package.devkit_exception"].status, "not_applicable");
  assert.deepEqual(findings["land.check"], {
    id: "land.check",
    status: "deviation",
    current: "pnpm run verify",
    target: "mise exec -- hk check --all --quiet",
    source: { current: "devkit.toml", target: "devkit standard" },
  });
});

it("distinguishes an older locked version from a range and checks Bun settings independently", () => {
  const { write, survey, json } = fixture();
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
  const findings = json();
  assert.equal(findings["version.devkit"].current, "2.9.9");
  assert.equal(findings["devkit.exact_dev_dependency"].current, "^2");
  assert.equal(findings["package.minimum_release_age"].unit, "seconds");
  assert.equal(findings["package.devkit_exception"].status, "deviation");
});

it("keeps independent evidence offline and omits parser diagnostics and raw tool output", () => {
  const { write, survey, env, json } = fixture();
  env.OFFLINE = "1";
  write("mise.toml", '[tools]\nhk="2.16.0"');
  write("devkit.toml", '[land]\ncheck="private-output');
  write("package.json", '{"devDependencies":{"@mrclrchtr/devkit":"private-pin"}}');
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
  const findings = json();
  assert.equal(findings["devkit.exact_dev_dependency"].current, "private-pin");
  assert.equal(findings["version.hk"].current, "2.16.0");
  assert.equal(findings["version.hk"].target, null);
  assert.deepEqual(findings["version.gitleaks"].reason, {
    current: "missing",
    target: "lookup_failed",
  });
  assert.deepEqual(findings["version.devkit"].reason, {
    current: "unresolved_version",
    target: "lookup_failed",
  });
  assert.equal(findings["land.check"].reason.current, "invalid_config");
});

it("does not recommend a baseline from incomplete tag evidence", () => {
  const { env, json, survey } = fixture();
  env.BAD_TAG = "1";
  assert.match(survey(), /\? Hook Baseline: missing → unavailable/);
  const baseline = json()["version.hook_baseline"];
  assert.equal(baseline.target, null);
  assert.equal(baseline.reason.target, "invalid_response");
});

it("distinguishes invalid JSON from an interrupted version response", () => {
  const { env, json } = fixture();
  env.BROKEN_BODIES = "1";
  const findings = json();
  assert.equal(findings["version.devkit"].reason.target, "invalid_response");
  assert.equal(findings["version.hook_baseline"].reason.target, "lookup_failed");
});

it("distinguishes missing, unreadable and non-exact declarations", () => {
  const { write, json } = fixture();
  write("package.json", "{");
  write("mise.toml", '[tools]\nhk="latest"');
  const declaration = 'import "package://github.com/mrclrchtr/devkit/custom"';
  write("hk.pkl", declaration);
  const findings = json();
  assert.equal(findings["devkit.exact_dev_dependency"].status, "unavailable");
  assert.equal(findings["version.devkit"].reason.current, "invalid_config");
  assert.equal(findings["version.hk"].current, "latest");
  assert.equal(findings["version.hk"].reason.current, "invalid_version");
  assert.equal(findings["version.gitleaks"].status, "deviation");
  assert.equal(findings["version.gitleaks"].reason.current, "missing");
  assert.equal(findings["hook_baseline.import"].current, declaration);
});
