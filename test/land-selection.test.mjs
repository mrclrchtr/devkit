import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, devkit, isolatedEnv, landFixture, standIn } from "./helpers.mjs";

const fixture = landFixture();
const policy = `[land]
check = 'echo full >> ../runs'
[land.selection]
implementations = ['runner.sh']
inputs = ['input.txt']
covers = ['a', 'b']
[land.selection.checks.a]
paths = ['a.txt']
run = 'echo a >> ../runs'
[land.selection.checks.b]
paths = ['b.txt']
run = 'echo b >> ../runs'
[land.selection.checks.extra]
run = 'echo extra >> ../runs'
`;

function selected(config = policy) {
  const repo = fixture();
  const { main, feature, git, commit, head, land } = repo;
  const tools = join(main, "..", "bin");
  standIn(tools, "mise", ["exit 0"]);
  const env = isolatedEnv(tools);
  const log = join(main, "..", "runs");
  writeFileSync(log, "");
  writeFileSync(join(main, "hk.pkl"), "// hooks\n");
  writeFileSync(join(main, "runner.sh"), "exit 0\n");
  git(main, "add", "hk.pkl", "runner.sh");
  commit(main, "devkit.toml", config);
  git(feature, "rebase", "main");
  const base = head(main);
  return {
    ...repo,
    env,
    base,
    land: (...args) => land({ env }, ...args),
    runs: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    amend(file, content) {
      writeFileSync(join(feature, file), content);
      git(feature, "add", file);
      git(feature, "commit", "--amend", "--no-edit", "--no-verify");
    },
  };
}

describe("devkit land selection", () => {
  for (const [change, content] of [
    ["rename", "base\n"],
    ["deletion and addition", "new\n"],
  ]) {
    it(`runs the union of checks for both sides of a ${change}`, () => {
      const { git, main, feature, amend, land, runs, head } = selected();
      git(feature, "rm", "a.txt");
      amend("b.txt", content);
      const tip = head(feature);
      assertStatus(land(), 0);
      assert.deepEqual(runs(), ["a", "b"]);
      assert.equal(head(main), tip);
    });
  }

  for (const [name, prepare, directory = "."] of [
    ["a subdirectory", ({ feature }) => mkdirSync(join(feature, "sub")), "sub"],
    ["an allowed local file", ({ feature }) => writeFileSync(join(feature, "local.txt"), "local")],
    [
      "HK_SKIP_STEPS",
      ({ env }) => {
        env.HK_SKIP_STEPS = "gitleaks";
      },
    ],
    ["hk.skipSteps", ({ git, main }) => git(main, "config", "hk.skipSteps", "gitleaks")],
    [
      "merge.verifySignatures",
      ({ git, main }) => git(main, "config", "merge.verifySignatures", "true"),
    ],
  ]) {
    it(`refuses ${name} before rebasing`, () => {
      const repo = selected(policy.replace("[land]", "[land]\nallow-dirty = ['local.txt']"));
      const { commit, main, feature, head, env, runs } = repo;
      commit(main, "upstream.txt", "upstream\n");
      const before = head(main);
      const tip = head(feature);
      prepare(repo);
      assertStatus(devkit(join(feature, directory), env, "land"), 1);
      assert.equal(head(feature), tip);
      assert.equal(head(main), before);
      assert.deepEqual(runs(), []);
    });
  }

  it("rejects selection flags without opt-in", () => {
    const { main, base, head, land, runs } = selected("[land]\ncheck = 'echo old >> ../runs'\n");
    assertStatus(land("--full"), 1);
    assertStatus(land("--also", "a"), 1);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  it("refuses opt-in without a trusted full check on main", () => {
    const { main, base, head, amend, land, runs } = selected("[land]\n");
    amend("devkit.toml", policy);
    assertStatus(land("--allow-undo-commit", base), 1);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  it("runs the previous full check when opting in", () => {
    const { base, amend, land, runs } = selected("[land]\ncheck = 'echo old >> ../runs'\n");
    amend("devkit.toml", policy);
    assertStatus(land("--allow-undo-commit", base), 0);
    assert.deepEqual(runs(), ["old"]);
  });

  it("allows repairing malformed historical TOML without opting in", () => {
    const { base, amend, land, runs } = selected("[land]\ncheck =\n");
    amend("devkit.toml", "[land]\ncheck = 'echo repaired >> ../runs'\n");
    assertStatus(land("--allow-undo-commit", base), 0);
    assert.deepEqual(runs(), ["repaired"]);
  });

  it("falls back to full for an executable at a covered path", () => {
    const { git, feature, land, runs } = selected();
    chmodSync(join(feature, "a.txt"), 0o755);
    git(feature, "add", "--chmod=+x", "a.txt");
    git(feature, "commit", "--amend", "--no-edit", "--no-verify");
    assertStatus(land(), 0);
    assert.deepEqual(runs(), ["full"]);
  });

  it("plans without running checks and adds each requested check only once", () => {
    const { main, base, head, land, runs } = selected();
    const args = ["--also", "extra", "--also", "b", "--also", "extra"];
    const plan = land("--plan", ...args);
    assertStatus(plan, 0);
    assert.match(plan.stdout, /\bextra\b/);
    assert.match(plan.stdout, /\bb\b/);
    assert.deepEqual(runs(), []);
    assert.equal(head(main), base);
    assertStatus(land(...args), 0);
    assert.deepEqual(runs(), ["a", "b", "extra"]);
  });

  it("keeps extra-only checks alongside --full but skips covered checks", () => {
    const { land, runs } = selected();
    assertStatus(land("--full", "--also", "b", "--also", "extra"), 0);
    assert.deepEqual(runs(), ["full", "extra"]);
  });

  for (const path of ["uncovered.txt", "input.txt"]) {
    it(`falls back to full for ${path} even alongside a covered edit`, () => {
      const { amend, land, runs } = selected();
      amend(path, "changed\n");
      assertStatus(land(), 0);
      assert.deepEqual(runs(), ["full"]);
    });
  }

  it("stops at the first failed check without advancing main", () => {
    const { main, base, head, land, runs } = selected(
      policy.replace("echo a >> ../runs", "echo a >> ../runs; exit 7"),
    );
    assertStatus(land("--also", "b"), 1);
    assert.deepEqual(runs(), ["a"]);
    assert.equal(head(main), base);
  });

  for (const [change, command] of [
    ["moves HEAD", 'git commit -q --allow-empty --no-verify -m "feat: move HEAD"'],
    ["dirties the worktree", "echo dirty >> a.txt"],
  ]) {
    it(`stops before the next check if a successful check ${change}`, () => {
      const { main, base, head, land, runs } = selected(
        policy.replace("echo a >> ../runs", `echo a >> ../runs && ${command}`),
      );
      assertStatus(land("--also", "b"), 1);
      assert.deepEqual(runs(), ["a"]);
      assert.equal(head(main), base);
    });
  }

  it(
    "shares one deadline across checks that each fit the budget alone",
    { timeout: 15_000 },
    () => {
      const { main, base, head, land, runs } = selected(
        policy.replaceAll(">> ../runs", ">> ../runs && sleep 2"),
      );
      const result = land("--json", "--timeout", "0.05", "--also", "b");
      assertStatus(result, 1);
      assert.equal(JSON.parse(result.stdout).code, "check-timeout");
      assert.deepEqual(runs(), ["a", "b"]);
      assert.equal(head(main), base);
    },
  );

  it("reselects against the new main when a check advances its input policy", () => {
    const move =
      'cp ../next.toml ../main/devkit.toml && git -C ../main commit -q --no-verify -am "feat: expand check inputs"';
    const { main, land, runs, git } = selected(
      policy.replace("echo a >> ../runs", `echo a >> ../runs && ${move}`),
    );
    writeFileSync(
      join(main, "..", "next.toml"),
      policy.replace("['input.txt']", "['input.txt', 'a.txt']"),
    );
    assertStatus(land(), 0);
    assert.deepEqual(runs(), ["a", "full"]);
    assert.equal(git(main, "show", "HEAD:a.txt"), "feature");
  });

  it("refuses unknown extras and replacement commands even after removing selection", () => {
    const { main, base, head, amend, land, runs } = selected();
    const override = ["--", "echo override >> ../runs"];
    assertStatus(land("--also", "missing"), 1);
    assertStatus(land(...override), 1);
    amend("devkit.toml", "[land]\ncheck = 'echo replacement >> ../runs'\n");
    assertStatus(land("--allow-undo-commit", base, ...override), 1);
    assert.deepEqual(runs(), []);
    assert.equal(head(main), base);
    assertStatus(land("--allow-undo-commit", base), 0);
    assert.deepEqual(runs(), ["full"]);
  });

  it("reports transitive coverage and keeps commands out of machine plans", () => {
    const { land, runs } = selected(
      policy.replace("paths = ['b.txt']", "paths = ['b.txt']\ncovers = ['a']"),
    );
    const plan = land("--json", "--plan", "--also", "b");
    assertStatus(plan, 0);
    const { selection } = JSON.parse(plan.stdout);
    assert.deepEqual(selection.names, ["b"]);
    assert.ok(selection.reasons.includes("b covers a"));
    assert.doesNotMatch(plan.stdout, /echo/);
    assert.deepEqual(runs(), []);
  });

  it("requires the secret scan on the actual rebased range even in a plan", () => {
    const { land, main, head, base, runs } = selected();
    standIn(join(main, "..", "bin"), "mise", [
      'case "$*" in *"pre-push --from-ref ' +
        base +
        '"*) echo "Hook \'pre-push\' not found"; exit 1;; esac',
    ]);
    const result = land("--plan");
    assertStatus(result, 1);
    assert.match(result.stderr, /secret scan/i);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  for (const [hook, action, code] of [
    ["commit-msg", "exit 1", "commit-message"],
    ["pre-push", "exit 1", "pre-push"],
    ["pre-push", "sleep 10", "check-timeout"],
    ["pre-push", "printf '%0200010d' 0; exit 1", "check-failed"],
  ]) {
    it(`stops on ${code} during locked range verification`, () => {
      const { main, feature, base, head, land, runs } = selected();
      const marker = join(main, "..", "seen");
      standIn(join(main, "..", "bin"), "mise", [
        `case "$*" in *"run ${hook} "*)`,
        `if test -f "${marker}"; then ${action}; fi`,
        `touch "${marker}";; esac`,
      ]);
      const result = land("--json", "--timeout", "0.03");
      assertStatus(result, 1);
      const report = JSON.parse(result.stdout);
      assert.equal(report.code, code);
      if (code === "commit-message") assert.deepEqual(report.commits, [head(feature)]);
      assert.equal(head(main), base);
      assert.deepEqual(runs(), []);
    });
  }

  it("rejects invalid policy keys on main before rewriting the branch", () => {
    const { main, feature, head, amend, base, land, runs } = selected(
      policy.replace("inputs =", "input ="),
    );
    amend("devkit.toml", policy);
    const before = head(feature);
    const result = land("--json");
    assertStatus(result, 1);
    assert.match(JSON.parse(result.stdout).message, /unknown key land.selection.input/);
    assert.equal(head(feature), before);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  it("stops if main enables selection while running the configured check", () => {
    const { main, git, head, land, runs } = selected(`[land]
check = 'echo old >> ../runs && cp ../next.toml ../main/devkit.toml && git -C ../main commit -qm "feat: enable selection" -a --no-verify'`);
    writeFileSync(join(main, "..", "next.toml"), policy);
    const result = land("--json");
    assertStatus(result, 1);
    const report = JSON.parse(result.stdout);
    assert.match(report.message, /Main enabled selection/);
    assert.equal(report.mainMoved, true);
    assert.equal(git(main, "show", `${head(main)}:a.txt`), "base");
    assert.deepEqual(runs(), ["old"]);
  });

  it("refuses an undecodable path without running the fallback", () => {
    const { main, base, feature, head, land, env, git, runs } = selected();
    // Insert the byte directly into the index without relying on filesystem encoding.
    const blob = git(feature, "rev-parse", "HEAD:a.txt");
    const update = (args, input) =>
      execFileSync("git", ["update-index", ...args], { cwd: feature, env, input });
    update(["--index-info"], `100644 ${blob}\t"bad\\377"\n`);
    update(["--skip-worktree", "--stdin"], '"bad\\377"\n');
    git(feature, "commit", "--amend", "--no-edit", "--no-verify");
    const result = land("--no-rebase");
    assertStatus(result, 1);
    assert.match(result.stderr, /non-UTF-8/);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  it("rejects malformed policy on main before rewriting the branch", () => {
    const { main, feature, head, amend, base, land, runs } = selected(
      "[land.selection]\ninputs =\n",
    );
    amend("devkit.toml", policy);
    const before = head(feature);
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stderr, /Cannot read policy/);
    assert.equal(head(feature), before);
    assert.equal(head(main), base);
    assert.deepEqual(runs(), []);
  });

  it("stops when rebase removes the policy instead of using stale defaults", () => {
    const { main, commit, land, head, runs } = selected();
    commit(main, "devkit.toml", "[land]\ncheck = 'true'\n");
    const before = head(main);
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stderr, /rebase removed selection/);
    assert.equal(head(main), before);
    assert.deepEqual(runs(), []);
  });

  it("stops if main moves during pre-commit before selected checks start", () => {
    const { main, git, land, runs } = selected();
    standIn(join(main, "..", "bin"), "mise", [
      'case "$*" in *"run pre-commit "*) git -C ../main commit -q --no-verify --allow-empty -m "feat: advance main";; esac',
    ]);
    const result = land("--json");
    assertStatus(result, 1);
    assert.equal(JSON.parse(result.stdout).mainMoved, true);
    assert.equal(git(main, "show", "HEAD:a.txt"), "base");
    assert.deepEqual(runs(), []);
  });

  it("never replays commits removed by a rewrite of main", () => {
    const { main, git, land, runs, head, base } = selected(
      policy.replace(
        "echo a >> ../runs",
        "echo a >> ../runs && git -C ../main reset --hard HEAD~1",
      ),
    );
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stderr, /rewritten/);
    assert.equal(head(main), git(main, "rev-parse", `${base}~1`));
    assert.deepEqual(runs(), ["a"]);
  });

  it("rejects a runner declared and changed in the same landing", () => {
    const { main, base, head, amend, land, runs } = selected();
    amend("devkit.toml", policy.replace("'runner.sh'", "'runner.sh', 'tools/'"));
    amend("tools", "replacement");
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stderr, /implementation changed/);
    assert.deepEqual(runs(), []);
    assert.equal(head(main), base);
  });

  it("refuses a changed check implementation even with --full", () => {
    const { main, base, head, amend, land, runs } = selected();
    amend("runner.sh", "exit 1\n");
    assertStatus(land("--full"), 1);
    assert.deepEqual(runs(), []);
    assert.equal(head(main), base);
  });
});
