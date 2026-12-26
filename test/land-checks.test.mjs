import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertStatus, landEvents, landFixture, standIn } from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land checks", () => {
  it("reports a shadow match without bypassing a failing check or matching mixed changes", () => {
    const { main, feature, commit, git, land, head } = fixture();
    commit(
      main,
      "devkit.toml",
      '[land]\ncheck = "exit 7"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n',
    );
    const before = head(main);
    git(feature, "rebase", "main");
    const result = land();
    assertStatus(result, 1);
    assert.match(result.stdout, /only "a.txt" changed; would omit \["suite"\]/);
    assert.match(result.stdout, /→ check: exit 7/);
    assert.equal(head(main), before);
    const history = join(main, ".git", "devkit-land.jsonl");
    const raw = readFileSync(history, "utf8");
    assert.deepEqual(JSON.parse(raw).shadow, [
      { candidate: true, reason: "candidate", steps: ["suite"], outcome: "failed" },
    ]);
    assert.doesNotMatch(raw, /a\.txt|exit 7/);

    commit(feature, "other.txt", "mixed");
    const plan = land("--expect", "2", "--plan");
    assertStatus(plan, 0);
    assert.match(plan.stdout, /not a single regular file edit; no candidate/);
    assertStatus(land("--expect", "2", "--dry-run"), 0);
    assert.equal(readFileSync(history, "utf8"), raw);
    assert.equal(head(main), before);
  });

  it("rejects a deletion, a rename in either direction and a non-pilot edit in shadow mode", () => {
    const { main, feature, commit, git, land, head } = fixture();
    commit(main, "other.txt", "other");
    commit(
      main,
      "devkit.toml",
      '[land]\ncheck = "exit 7"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n',
    );
    const before = head(main);
    for (const change of [
      ["rm", "a.txt"],
      ["mv", "a.txt", "new.txt"],
      ["mv", "-f", "other.txt", "a.txt"],
      ["add", "--chmod=+x", "a.txt"],
    ]) {
      git(feature, "reset", "--hard", before);
      if (change[0] === "add") chmodSync(join(feature, "a.txt"), 0o755);
      git(feature, ...change);
      git(feature, "commit", "-qm", "feat: change report");
      const result = land();
      assertStatus(result, 1);
      assert.match(result.stdout, /not a single regular file edit; no candidate/);
      assert.match(result.stdout, /→ check: exit 7/);
      assert.equal(head(main), before);
    }
    git(feature, "reset", "--hard", before);
    commit(feature, "other.txt", "changed");
    const plan = land("--plan");
    assertStatus(plan, 0);
    assert.match(plan.stdout, /outside pilot; no candidate/);
    assert.equal(head(main), before);
  });

  for (const format of ["--json", "--jsonl"]) {
    it(`keeps Git failures out of the match rate and reports both revisions across retries with ${format}`, () => {
      const { main, feature, commit, git, land, head } = fixture();
      const move = `test -e ${main}/b.txt || { echo b > ${main}/b.txt && git -C ${main} add b.txt && git -C ${main} commit -q --no-verify -m 'feat: b'; }`;
      commit(
        main,
        "devkit.toml",
        `[land]\ncheck = "${move}"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n`,
      );
      git(feature, "rebase", "main");
      const bin = join(main, "..", "bin");
      const ancestry = `merge-base --is-ancestor ${head(main)} ${head(feature)}`;
      standIn(bin, "git", [
        `if [ "$*" = "${ancestry}" ]; then exit 128; fi`,
        'if [ "$1 $2" = "diff --raw" ]; then exit 128; fi',
        'PATH=${PATH#*:} exec git "$@"',
      ]);
      const env = { PATH: `${bin}:${process.env.PATH}` };
      const plan = land({ env }, "--plan");
      assertStatus(plan, 0);
      assert.ok(plan.stdout.includes(ancestry));
      const { rows, result } = landEvents(land({ env }, format), "landed", format === "--jsonl");
      const warnings =
        format === "--json" ? result.warnings : rows.filter((row) => row.type === "warning");
      const warning = warnings.find((w) => w.code === "shadow-unavailable");
      assert.match(warning.message, /Land result unchanged/);
      assert.ok(warning.comparisons[0].includes(ancestry));
      assert.ok(
        warning.comparisons[1].includes(
          `git diff ${git(main, "rev-parse", "HEAD^")} ${head(main)}`,
        ),
      );
      assert.equal(head(main), head(feature));
      const { shadow } = JSON.parse(land("stats", "--json").stdout);
      assert.equal(shadow.matchRate, null);
      assert.equal(shadow.inconclusive, 2);
      assert.equal(shadow.landedCandidates, 0);
    });
  }

  it("compares the new base and tip again on retry", () => {
    const { main, feature, commit, git, land, head } = fixture();
    const move = `test -e ${main}/b.txt || { echo b > ${main}/b.txt && git -C ${main} add b.txt && git -C ${main} commit -q --no-verify -m 'feat: b'; }`;
    commit(
      main,
      "devkit.toml",
      `[land]\ncheck = "${move}"\nshadow-path = "a.txt"\nshadow-steps = ["suite"]\n`,
    );
    git(feature, "rebase", "main");
    const first = head(main).slice(0, 8);
    const result = land();
    assertStatus(result, 0);
    const second = git(main, "rev-parse", "HEAD^").slice(0, 8);
    const reports = result.stdout.split("\n").filter((line) => line.includes("→ shadow"));
    assert.equal(reports.length, 2);
    assert.ok(reports[0].includes(first + ".."));
    assert.ok(reports[1].includes(second + ".." + head(main).slice(0, 8)));
    const { shadow } = JSON.parse(land("stats", "--json").stdout);
    assert.equal(shadow.candidates, 2);
    assert.equal(shadow.passed, 2);
    assert.equal(shadow.landedCandidates, 1);
  });

  it("rejects messages the repository's commit-msg hook rejects", () => {
    const { main, feature, git, commit, land, head } = fixture();
    git(main, "config", "hook.conventional.event", "commit-msg");
    const hook = join(main, "..", "commit-msg.sh");
    writeFileSync(hook, 'grep -q "^feat" "$1" || { echo "not feat"; exit 1; }\n');
    git(main, "config", "hook.conventional.command", `sh ${hook}`);
    commit(feature, "c.txt", "c\n", "wip");
    const mainBefore = head(main);

    const plan = land("--expect", "2", "--plan", "--", "true");
    assertStatus(plan, 1);
    assert.match(plan.stderr, /commit-msg hook rejects these messages/);
    assert.equal(head(main), mainBefore);

    const result = land("--expect", "2", "--", "true");

    assertStatus(result, 1);
    assert.match(result.stderr, /commit-msg hook rejects these messages/);
    assert.match(result.stderr, /\w+ wip\n {2}not feat/);
    assert.doesNotMatch(result.stderr, /change a\.txt/);
    assert.equal(head(main), mainBefore);
  });

  it("runs --each after every commit and stops at the first commit that fails it", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(feature, "bad.txt", "bad\n");
    commit(feature, "c.txt", "c\n");
    const mainBefore = head(main);
    const featureBefore = head(feature);
    const each = "test ! -f bad.txt || { printf '%1200s\\n' noise; echo 'bad file'; exit 1; }";

    const failed = land("--expect", "3", "--each", each, "--", "true");

    assertStatus(failed, 1);
    assert.match(failed.stderr, /noise\nbad file/);
    assert.match(
      failed.stderr.slice(-950),
      /failed after \w+ feat: change bad\.txt\.\nRebase onto main aborted; Land did not update main, branch restored to its pre-rebase tip\. No rebase is pending\. Fix the failing check and run land again\.\s*$/,
    );
    assert.equal(head(feature), featureBefore);
    assert.equal(head(main), mainBefore);
    assert.equal(git(feature, "status", "--porcelain"), "");

    const landed = land("--expect", "3", "--each", "test -f a.txt", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("runs --each without the repository variables git exports in a linked worktree", () => {
    const { main, feature, land, head } = fixture();
    // Config overrides stay, as when git itself runs a command in another repository.
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "devkit.marker",
      GIT_CONFIG_VALUE_0: "kept",
    };
    const each =
      'test -z "${GIT_DIR+set}${GIT_PREFIX+set}" && test "$(git config devkit.marker)" = kept';

    const result = land({ env }, "--each", each, "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(main), head(feature));
  });

  it("runs the hk pre-commit steps on the changed files and refuses when they fail", () => {
    const { main, feature, git, commit, land, head } = fixture();
    // A stand-in for mise that prints its arguments; pre-commit fails while bad.txt exists.
    const bin = join(main, "..", "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "mise"),
      '#!/bin/sh\necho "mise $*"\ncase "$*" in *pre-commit*) test ! -f bad.txt ;; esac\n',
    );
    chmodSync(join(bin, "mise"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(feature, "hk.pkl", "// hk configuration\n");
    commit(feature, "bad.txt", "bad\n");
    const mainBefore = head(main);

    const failed = land({ env }, "--expect", "3", "--", "true");

    assertStatus(failed, 1);
    assert.match(failed.stderr, /The pre-commit steps fail on the changed files/);
    assert.match(
      failed.stderr,
      /mise exec -- hk run pre-commit --check --from-ref main --to-ref HEAD/,
    );
    assert.equal(head(main), mainBefore);

    git(feature, "rm", "-q", "bad.txt");
    git(feature, "commit", "-q", "--no-verify", "-m", "fix: drop bad.txt");
    const landed = land({ env }, "--expect", "4", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("refuses before the rebase when the hk pre-push hook rejects the commits", () => {
    const { main, feature, commit, land, head } = fixture();
    // A stand-in for mise that prints its arguments; pre-push fails while leak.txt exists.
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", ['echo "mise $*"', 'case "$*" in *pre-push*) test ! -f leak.txt ;; esac']);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(main, "b.txt", "b\n");
    commit(feature, "hk.pkl", "// hk configuration\n");
    commit(feature, "leak.txt", "secret\n");
    const mainBefore = head(main);
    const featureBefore = head(feature);

    const result = land({ env }, "--expect", "3", "--", "touch ran");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /The pre-push hook rejects the commits; .* Land did not update main\./,
    );
    assert.match(result.stderr, /mise exec -- hk run pre-push --from-ref main --to-ref HEAD/);
    assert.equal(head(main), mainBefore);
    assert.equal(head(feature), featureBefore);
    assert.equal(existsSync(join(feature, "ran")), false);
  });

  it("warns about a breaking commit that counts for several Release Units and lands", () => {
    const { main, feature, commit, land, head } = fixture();
    // A stand-in for mise whose git-cliff counts HEAD as breaking for every unit.
    const bin = join(main, "..", "bin");
    standIn(bin, "mise", [
      'case "$*" in *git-cliff*) echo "[{\\"commits\\":[{\\"id\\":\\"$(git rev-parse HEAD)\\",\\"breaking\\":true}]}]" ;; esac',
    ]);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    commit(feature, "devkit.toml", '[release]\npkl = "pkl"\n', "feat!: change both units");

    const result = land({ env }, "--expect", "2", "--", "true");

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /! These breaking commits count for several Release Units, .*\n {2}\w+ feat!: change both units \(npm, pkl\)/,
    );
    assert.equal(head(main), head(feature));
  });

  it("takes each from devkit.toml unless the command line sets it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\neach = 'test ! -f bad.txt'\n");
    commit(feature, "bad.txt", "bad\n");
    const mainBefore = head(main);

    const each = land("--expect", "3", "--", "true");

    assertStatus(each, 1);
    assert.match(each.stderr, /`test ! -f bad\.txt` failed after/);

    assert.equal(head(main), mainBefore);

    const landed = land("--expect", "3", "--each", "true", "--", "true");

    assert.equal(landed.status, 0, landed.stderr);
    assert.equal(head(main), head(feature));
  });

  it("rejects a devkit.toml with an unknown key", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", "[land]\nech = 'true'\n");
    const mainBefore = head(main);

    const result = land("--", "true");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /devkit\.toml: unknown key land\.ech; known keys: allow-dirty, check, each, /,
    );
    assert.equal(head(main), mainBefore);
  });

  it("requires a check in every mode and never falls back for an empty override", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(main, "b.txt", "b\n");
    const base = head(main);
    const refuse = (...args) => {
      const tip = head(feature);
      const result = land(...args);
      assertStatus(result, 1);
      assert.match(result.stderr, /non-empty check is required; main unchanged/);
      assert.equal(head(main), base);
      assert.equal(head(feature), tip);
    };
    refuse();
    refuse("--plan");
    refuse("--dry-run");
    commit(feature, "devkit.toml", '[land]\ncheck = "true"\n');
    refuse("--");
    refuse("--", "");
    refuse("--", "  ", "true");
  });

  it("runs land.check in a shell unless the command line overrides it", () => {
    const { main, feature, commit, land, head } = fixture();
    commit(feature, "devkit.toml", '[land]\ncheck = "echo configured && exit 7"\n');
    const base = head(main);

    const tip = head(feature);
    const refused = land();
    assertStatus(refused, 1);
    assert.match(refused.stderr, /Expected 1 commit, found 2; main unchanged.*\n.*--expect 2/);
    assert.equal(head(feature), tip);
    assert.equal(head(main), base);

    const failed = land("--expect", "2");
    assertStatus(failed, 1);
    assert.match(failed.stderr, /Check failed \(exit 7\); main unchanged\./);
    assert.equal(head(main), base);

    const landed = land("--expect", "2", "--", "test", "-f", "a.txt");
    assertStatus(landed, 0);
    assert.equal(head(main), head(feature));
  });
});
