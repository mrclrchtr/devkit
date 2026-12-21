import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { landOutput } from "../src/land/output.mjs";
import {
  assertStatus,
  landEvents as events,
  landFixture,
  reversalLines as lines,
  standIn,
} from "./helpers.mjs";

const fixture = landFixture();

describe("devkit land machine output", () => {
  it("bounds log chunks without splitting Unicode and deduplicates warnings", () => {
    const rows = [];
    const output = landOutput({ jsonl: true }, (line) => rows.push(JSON.parse(line)));
    const text = "a".repeat(4095) + "🔒\n";
    output.output(process.stdout, text);
    output.warn("log-incomplete");
    output.warn("log-incomplete");
    const chunks = rows.filter((row) => row.type === "log").map((row) => row.text);
    assert.ok(chunks.every((part) => part.length <= 4096 && part.isWellFormed()));
    assert.equal(chunks.join(""), text);
    assert.equal(rows.filter((row) => row.type === "warning").length, 1);
  });

  it("identifies rejected commits without copying hook text or subjects into JSON", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const before = head(main);
    commit(feature, "notes", "notes", "fix: private subject");
    const tip = head(feature);
    const hook = join(main, "..", "reject.sh");
    writeFileSync(
      hook,
      'grep -q "^feat" "$1" || { echo "changelog-headings: expected 22.0.0, private-detail"; exit 1; }\n',
    );
    git(main, "config", "hook.example.event", "commit-msg");
    git(main, "config", "hook.example.command", `sh ${hook}`);

    const run = land("--json", "--expect", "2", "--", "true");
    const { result } = events(run, "failed", false);
    assert.equal(result.code, "commit-message");
    assert.equal(result.step, "commit-msg");
    assert.deepEqual(result.commits, [tip]);
    assert.doesNotMatch(run.stdout, /private|Reword/);
    assert.match(readFileSync(join(main, ".git", result.log), "utf8"), /expected 22\.0\.0/);
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);
  });

  for (const step of ["pre-push", "pre-commit"]) {
    it(`keeps ${step} diagnostics out of compact output`, () => {
      const { main, feature, commit, land, head } = fixture();
      const bin = join(main, "..", "bin");
      standIn(bin, "mise", [`case "$*" in *${step}*) echo private-hook-reason; exit 1 ;; esac`]);
      commit(feature, "hk.pkl", "// hooks\n");
      const before = head(main);
      const tip = head(feature);
      const env = { PATH: `${bin}:${process.env.PATH}` };
      const run = land({ env }, "--jsonl", "--compact", "--expect", "2", "--", "true");
      const { result } = events(run, "failed");
      assert.equal(result.step, step);
      assert.doesNotMatch(run.stdout, /private-hook-reason/);
      const log = readFileSync(join(main, ".git", result.log), "utf8");
      assert.match(log, /private-hook-reason/);
      assert.doesNotMatch(log, /main unchanged/i);
      assert.equal(head(main), before);
      assert.equal(head(feature), tip);
    });
  }

  it("reports the conflicting commit and paths even with --each after aborting", () => {
    const { main, feature, git, commit, land, head } = fixture();
    const file = " notes.txt ";
    commit(main, file, "main\n");
    commit(feature, file, "feature\n");
    const before = head(main);
    const tip = head(feature);
    const run = land(
      "--jsonl",
      "--compact",
      "--expect",
      "2",
      "--each",
      "echo private-command",
      "--",
      "true",
    );
    const { result } = events(run, "failed");
    assert.equal(result.code, "rebase");
    assert.equal(result.step, "conflict");
    assert.equal(result.commit, tip);
    assert.deepEqual(result.files, [file]);
    assert.match(result.message, /Land did not update main.*branch restored/);
    assert.equal(result.aborted, true);
    assert.doesNotMatch(run.stdout, /private-command|feat: change/);
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);
    assert.equal(git(feature, "status", "--porcelain"), "");
  });

  it("attributes conflicts left by --each to the command rather than a replayed pick", () => {
    const { main, feature, git, land, head } = fixture();
    const before = head(main);
    const tip = head(feature);
    writeFileSync(join(main, "a.txt"), "third version\n");
    writeFileSync(join(main, "..", "private.patch"), git(main, "diff", "--full-index") + "\n");
    git(main, "restore", "a.txt");
    const each = "git apply --3way ../private.patch";
    const run = land("--json", "--each", each, "--", "true");
    const { result } = events(run, "failed", false);
    assert.equal(result.step, "each");
    assert.equal(result.commit, tip);
    assert.deepEqual(result.files, ["a.txt"]);
    assert.doesNotMatch(run.stdout, /private.patch/);
    assert.ok(
      readFileSync(join(main, ".git", result.log), "utf8").includes(`\`${each}\` failed after`),
    );
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);
    assert.equal(git(feature, "status", "--porcelain"), "");
  });

  it("does not blame a successful --each when Git cannot update the branch ref", () => {
    const { main, feature, git, land, head, commit } = fixture();
    commit(main, "other", "other\n");
    const before = head(main);
    const tip = head(feature);
    const each = 'touch "$(git rev-parse --git-path refs/heads/feature.lock)"';
    const { result } = events(land("--json", "--each", each, "--", "true"), "failed", false);
    assert.equal(result.step, "rebase");
    assert.equal(result.commit, undefined);
    assert.doesNotMatch(result.message, /--each/);
    assert.equal(head(main), before);
    assert.equal(git(feature, "rev-parse", "feature"), tip);
  });

  for (const exit of [0, 1]) {
    it(`attributes a main move during pre-commit correctly after hook exit ${exit}`, () => {
      const { main, feature, commit, land, head } = fixture();
      const bin = join(main, "..", "bin");
      standIn(bin, "mise", [
        "unset $(git rev-parse --local-env-vars)",
        `case "$*" in *pre-commit*) git -C ../main commit -q --allow-empty --no-verify -m moved && echo hook-detail; exit ${exit} ;; esac`,
      ]);
      commit(feature, "hk.pkl", "// hooks\n");
      const before = head(main);
      const tip = head(feature);
      const env = { PATH: `${bin}:${process.env.PATH}` };
      const run = land({ env }, "--json", "--no-rebase", "--expect", "2", "--", "true");
      const { result } = events(run, "failed", false);
      assert.equal(result.mainMoved, true);
      assert.equal(result.code, "main-moved");
      assert.equal(result.step, exit ? "pre-commit" : undefined);
      if (exit) assert.match(readFileSync(join(main, ".git", result.log), "utf8"), /hook-detail/);
      assert.notEqual(head(main), before);
      assert.equal(head(feature), tip);
    });
  }

  it("keeps the failed --each command and its output in a private diagnostic", () => {
    const { main, feature, land, head } = fixture();
    const before = head(main);
    const tip = head(feature);
    const run = land("--jsonl", "--compact", "--each", "echo private-detail; exit 7", "--", "true");
    const { result } = events(run, "failed");
    assert.equal(result.phase, "rebase");
    assert.equal(result.step, "each");
    assert.equal(result.commit, tip);
    assert.equal(result.aborted, true);
    assert.match(result.message, /--each/);
    assert.doesNotMatch(run.stdout, /private-detail|feat: change/);
    assert.match(readFileSync(join(main, ".git", result.log), "utf8"), /private-detail/);
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);
  });

  it("reports when Git could not abort a failed --each rebase", () => {
    const { main, feature, git, land, head } = fixture();
    const before = head(main);
    const tip = head(feature);
    const each = 'touch "$(git rev-parse --git-path index.lock)"; exit 1';
    const run = land("--json", "--each", each, "--", "true");
    const { result } = events(run, "failed", false);
    assert.equal(result.aborted, false);
    assert.match(result.message, /abort.*git status/i);
    assert.doesNotMatch(result.message, /main unchanged/i);
    assert.doesNotMatch(readFileSync(join(main, ".git", result.log), "utf8"), /main unchanged/i);
    assert.equal(head(main), before);
    assert.equal(git(feature, "rev-parse", "feature"), tip);
  });

  it("streams the JSONL check phase before release and ends with the landing", async () => {
    const { main, feature, landAsync, head } = fixture();
    const release = join(main, ".git", "release");
    const run = landAsync(
      "--jsonl",
      "--",
      `i=0; until test -f "${release}"; do i=$((i+1)); test "$i" -lt 200 || exit 1; sleep 0.05; done`,
    );
    await run.output(/"phase"\s*:\s*"check".*\n/);
    writeFileSync(release, "");
    const { rows } = events(await run.done, "landed");
    assert.ok(
      rows.some(
        (row) => row.v === 1 && row.type === "phase" && row.phase === "check" && row.attempt === 1,
      ),
    );
    assert.equal(head(main), head(feature));
  });

  it("keeps fake JSON results inside JSONL logs and hides check output in compact mode", () => {
    const { main, land, head } = fixture();
    const before = head(main);
    const fake = '{"v":1,"type":"result","outcome":"landed"}';
    for (const flags of [[], ["--compact"]]) {
      const run = land(
        "--jsonl",
        ...flags,
        "--",
        `echo '${fake}'; echo private-detail >&2; exit 7`,
      );
      const { rows, result } = events(run, "failed");
      assert.equal(result.code, "check-failed");
      assert.equal(result.exitCode, 7);
      assert.equal(head(main), before);
      const logs = rows.filter((row) => row.type === "log");
      if (flags.length) {
        assert.deepEqual(logs, []);
        assert.doesNotMatch(run.stdout, /private-detail/);
        assert.match(readFileSync(join(main, ".git", result.log), "utf8"), /private-detail/);
      } else {
        const output = (stream) =>
          logs
            .filter((row) => row.stream === stream)
            .map((row) => row.text)
            .join("");
        assert.ok(output("stdout").includes(fake));
        assert.match(output("stderr"), /private-detail/);
      }
    }
  });

  for (const format of ["--json", "--jsonl"]) {
    it(`reports closing references and the dependent query in compact ${format}`, () => {
      const { main, feature, commit, land, head } = fixture();
      commit(
        feature,
        "devkit.toml",
        "[land]\nremove-labels = ['claimed', 'in progress']\n",
        "fix: private subject\n\nCloses #8, fixes Other/lib#8",
      );
      commit(feature, "b.txt", "b\n", "feat: b\n\nResolves #8, closes other/lib#8, refs #9");
      const before = head(main);
      for (const [flag, outcome] of [
        ["--dry-run", "dry-run"],
        ["--plan", "planned"],
      ]) {
        const preview = land(format, "--compact", flag, "--expect", "3", "--", "true");
        events(preview, outcome, format === "--jsonl");
        assert.equal(head(main), before);
      }
      const run = land(format, "--compact", "--expect", "3", "--", "echo private-log");
      const { result } = events(run, "landed", format === "--jsonl");
      assert.equal(head(main), result.commit);
      assert.doesNotMatch(run.stdout, /private/);
      assert.deepEqual(result.issueFollowUp, {
        issues: [
          { repo: null, number: 8 },
          { repo: "Other/lib", number: 8 },
        ],
        removeLabels: ["claimed", "in progress"],
        openDependents: {
          command: ["gh", "issue", "view"],
          json: "blocking",
          jq: '.blocking.nodes[] | select(.state == "OPEN") | .url',
        },
      });
    });
  }

  it("reports the same reversals in JSON and JSONL previews and identifies the refusal", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "big.txt", `${lines}\n`);
    const big = head(main);
    commit(main, "small.txt", "small fix\n");
    const small = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "restore", "--source=main", "--staged", "--worktree", "a.txt");
    git(feature, "rm", "big.txt", "small.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    for (const format of ["--json", "--jsonl"]) {
      const run = land(format, "--dry-run", "--", "true");
      const { result, rows } = events(run, "dry-run", format === "--jsonl");
      const preview = (result.warnings ?? rows).find((w) => w.code === "revert-preview");
      assert.deepEqual(
        preview.reverts.sort((a, b) => a.files[0].localeCompare(b.files[0])),
        [
          {
            commit: big,
            files: ["big.txt"],
            total: { lines: 12, undone: 12 },
            omittedFiles: 0,
            kind: "refused",
          },
          {
            commit: small,
            files: ["small.txt"],
            total: { lines: 1, undone: 1 },
            omittedFiles: 0,
            kind: "noticed",
          },
        ],
      );
    }
    const { result } = events(land("--json", "--", "true"), "failed", false);
    assert.equal(result.code, "revert-guard");
    assert.ok(result.reverts.some((r) => r.commit === big));
    assert.equal(head(main), small);
  });

  it("rejects invalid or mixed undo approvals and warns about unused ones", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "unrelated.txt", "keep this\n");
    const before = head(main);
    const tip = head(feature);
    const approve = "--allow-undo-commit";
    const blob = git(main, "rev-parse", "HEAD:a.txt");
    for (const value of [before.slice(0, 3), before + "0", "main", "f".repeat(40), blob, tip]) {
      const { result } = events(land("--json", approve, value, "--", "true"), "failed", false);
      assert.equal(result.code, "invalid-undo-approval", value);
      assert.equal(result.approval, value);
      if (value === tip) assert.match(result.message, /remove stale approvals/);
    }
    const mixed = land("--json", "--allow-undo", approve, before, "--", "true");
    assert.equal(events(mixed, "failed", false).result.code, "invalid-options");
    assert.equal(head(main), before);
    assert.equal(head(feature), tip);

    const unused = land("--json", approve, before, "--", "true");
    const { result } = events(unused, "landed", false);
    assert.deepEqual(result.warnings.find((w) => w.code === "unused-undo-approval").commits, [
      before,
    ]);
  });

  it("reports approvals first unused on a retry alongside earlier unused approvals", () => {
    const { main, feature, git, commit, land, head } = fixture();
    commit(main, "keep.txt", "keep this\n");
    const unused = head(main);
    commit(main, "remove.txt", `${lines}\n`);
    const removed = head(main);
    git(feature, "rebase", "-q", "main");
    git(feature, "rm", "remove.txt");
    git(feature, "commit", "-q", "--amend", "--no-edit");

    const run = land(
      "--jsonl",
      "--allow-undo-commit",
      unused,
      "--allow-undo-commit",
      removed,
      "--",
      `cd "${main}" && if test -f remove.txt; then git rm remove.txt && git commit -m 'feat: remove file'; fi`,
    );
    const { rows } = events(run, "landed");
    const warnings = rows.filter((row) => row.code === "unused-undo-approval");
    assert.deepEqual(
      warnings.map((w) => w.commits),
      [[unused, removed]],
    );
  });

  it("rejects a four-digit prefix shared by two commits on main", () => {
    const { main, feature, git, land, head } = fixture();
    // Fixed tree, identity and messages give both SHA-1 commits the prefix 8323.
    const tree = git(main, "rev-parse", "HEAD^{tree}");
    const who = "Land test <land@example.invalid> 1700000000 +0000";
    const parents = [2, 236].map((n) => {
      const raw = `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nfeat: ${n}\n`;
      writeFileSync(join(main, ".git", "raw"), raw);
      const id = git(main, "hash-object", "-w", "-t", "commit", ".git/raw");
      assert.ok(id.startsWith("8323"));
      return id;
    });
    const merge = git(
      main,
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-p",
      parents[0],
      "-p",
      parents[1],
      "-m",
      "feat: merge",
    );
    git(main, "merge", "--ff-only", merge);
    git(feature, "rebase", "-q", "main");
    const run = land("--json", "--allow-undo-commit", "8323", "--", "true");
    assert.equal(events(run, "failed", false).result.code, "invalid-undo-approval");
    assert.equal(head(main), merge);
  });

  it("returns one JSON result for previews, success and early refusals", () => {
    const { main, feature, land, head } = fixture();
    const before = head(main);
    function json(outcome, ...flags) {
      const run = land("--json", ...flags, "--", "echo check-output; echo diagnostic >&2");
      const { result } = events(run, outcome, false);
      return result;
    }
    const invalid = json("failed", "--jsonl");
    assert.equal(invalid.code, "invalid-options");
    assert.equal(invalid.phase, "preflight");
    assert.match(invalid.message, /--json or --jsonl/);
    assert.equal(json("failed", "--dry-run", "--expect", "2").code, "commit-count");
    json("dry-run", "--dry-run");
    json("planned", "--plan");
    assert.equal(head(main), before);
    mkdirSync(join(main, ".git", "devkit-land.jsonl"));
    const landed = json("landed");
    assert.deepEqual(landed.issueFollowUp.issues, []);
    assert.deepEqual(landed.issueFollowUp.removeLabels, []);
    assert.ok(landed.issueFollowUp.openDependents);
    assert.ok(landed.warnings.some((w) => w.code === "history-unavailable" && w.message));
    const tip = head(feature);
    assert.equal(head(main), tip);
    assert.equal(json("failed").code, "no-commits");
    assert.equal(head(main), tip);
  });

  it("keeps check failure and base movement distinct", () => {
    const { main, feature, land, head } = fixture();
    const tip = head(feature);
    const run = land(
      "--json",
      "--no-rebase",
      "--",
      `git -C "${main}" commit -q --allow-empty --no-verify -m 'feat: other' && exit 7`,
    );
    const { result } = events(run, "failed", false);
    assert.equal(result.phase, "check");
    assert.equal(result.code, "check-failed");
    assert.equal(result.mainMoved, true);
    assert.equal(result.exitCode, 7);
    assert.equal(head(feature), tip);
    assert.notEqual(head(main), tip);
  });

  it("identifies each check attempt when main moves", async () => {
    const { main, feature, commit, git, landAsync, head } = fixture();
    git(feature, "commit", "--amend", "-qm", "feat: feature\n\nCloses #42");
    const release = join(main, ".git", "release");
    const run = landAsync(
      "--jsonl",
      "--compact",
      "--",
      `i=0; until test -f "${release}"; do i=$((i+1)); test "$i" -lt 200 || exit 1; sleep 0.05; done`,
    );
    await run.output(/"phase":"check"/);
    try {
      commit(main, "new.txt", "new", "feat: other\n\nCloses #99");
    } finally {
      writeFileSync(release, "");
    }
    const { rows, result } = events(await run.done, "landed");
    assert.deepEqual(
      rows
        .filter((row) => row.phase === "check" || row.type === "retry")
        .map((row) => [row.type, row.attempt]),
      [
        ["phase", 1],
        ["retry", 2],
        ["phase", 2],
      ],
    );
    assert.equal(result.commit, head(feature));
    assert.deepEqual(result.issueFollowUp.issues, [{ repo: null, number: 42 }]);
    assert.equal(head(main), result.commit);
  });

  it("passes --json and --jsonl after -- to the check without changing human output", () => {
    const { land } = fixture();
    const run = land("--", "printf", "%s:%s\\n", "--json", "--jsonl");
    assertStatus(run, 0);
    assert.match(run.stdout, /^--json:--jsonl$/m);
  });
});
