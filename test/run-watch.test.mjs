import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  bin,
  COMMAND_OPTIONS,
  devkit,
  events as parseEvents,
  isolatedEnv,
  pushedHistory,
  standIn,
  temporaryDirectory,
  waitFor,
} from "./helpers.mjs";

const repository = pushedHistory();
const URL = "https://github.com/owner/repo/actions/runs/7";
const run = (status, conclusion = null, attempt = 1) =>
  JSON.stringify({ id: 7, status, conclusion, run_attempt: attempt, html_url: URL });
const found = (...runs) =>
  JSON.stringify({ workflow_runs: runs.map((value) => JSON.parse(value)) });

/**
 * A repository with one commit and a stand-in for gh that answers the run
 * search from the lines of `search.queue` and the run from `run.queue`, one
 * line per call and the last line once the queue is used up; a line `502`
 * fails like a GitHub server error, a missing queue answers 404. The failed
 * job 70 logs an error. Every `gh api` path is logged to `calls.log`.
 */
function fixture({ search = [], runs = [], commit = ["{}"] }) {
  const root = temporaryDirectory("devkit-run-watch-test-");
  const tools = join(root, "bin");
  writeFileSync(join(root, "search.queue"), search.map((line) => `${line}\n`).join(""));
  writeFileSync(join(root, "run.queue"), runs.map((line) => `${line}\n`).join(""));
  writeFileSync(join(root, "commit.queue"), commit.map((line) => `${line}\n`).join(""));
  standIn(tools, "gh", [
    `root="${root}"`,
    'path=$2; [ "$2" = --allow-escape-sequences ] && path=$3',
    'echo "$path" >> "$root/calls.log"',
    "answer() {",
    '  [ -s "$root/$1.queue" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }',
    '  n=$(( $(cat "$root/$1.count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$root/$1.count"',
    '  total=$(wc -l < "$root/$1.queue"); [ "$n" -gt "$total" ] && n=$total',
    '  line=$(sed -n "${n}p" "$root/$1.queue")',
    '  [ "$line" = 408 ] && { echo "gh: Request Timeout (HTTP 408)" >&2; exit 1; }',
    '  [ "$line" = tls ] && { echo "Get https://api.github.com/$path: tls: unknown authority" >&2; exit 1; }',
    '  case "$line" in verbose*) echo "gh: HTTP ${line#verbose}" >&2; i=0; while [ "$i" -lt 21 ]; do echo detail >&2; i=$((i+1)); done; exit 1 ;; esac',
    '  [ "$line" = long ] && { printf "%03000d (HTTP 502)\\n" 0 >&2; exit 1; }',
    '  [ "$line" = 502 ] && { echo "gh: Server Error (HTTP 502)" >&2; exit 1; }',
    "  printf '%s\\n' \"$line\"; exit 0",
    "}",
    'case "$path" in',
    "  view) answer repo ;;",
    "  */git/commits/*) answer commit ;;",
    "  */runs\\?head_sha=*) answer search ;;",
    "  */actions/runs/7) answer run ;;",
    `  */jobs\\?per_page=100) echo '{"jobs":[{"id":70,"name":"test","conclusion":"failure","steps":[]}]}' ;;`,
    "  */jobs/70/logs) echo 'Error: boom' ;;",
    '  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;',
    "esac",
  ]);
  const env = { ...isolatedEnv(tools), GITHUB_REPOSITORY: "owner/repo" };
  const {
    repo,
    shas: [sha],
  } = repository(root, env, [{ message: "feat: one" }]);
  const calls = () =>
    existsSync(join(root, "calls.log"))
      ? readFileSync(join(root, "calls.log"), "utf8").trim().split("\n")
      : [];
  const watch = (...args) =>
    devkit(repo, env, "github", "run", "watch", "--interval", "0", ...args);
  return { sha, calls, watch, repo, env, root };
}

// Advance the child clock instead of waiting through real retry delays or a minute-long deadline.
function fastWatch({ root, repo, env }, ...args) {
  const preload = join(root, "clock.mjs");
  writeFileSync(
    preload,
    `
    let elapsed = 0;
    const now = Date.now;
    Date.now = () => now() + elapsed;
    Atomics.wait = (_array, _index, _value, ms) => { elapsed += ms; };
  `,
  );
  return spawnSync(
    process.execPath,
    [
      process.versions.bun ? "--preload" : "--import",
      preload,
      bin,
      "github",
      "run",
      "watch",
      "--jsonl",
      ...args,
    ],
    { cwd: repo, env, ...COMMAND_OPTIONS },
  );
}

function events(result, exit, outcome = "watch-error") {
  assertStatus(result, exit);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.endsWith("\n"));
  const parsed = parseEvents(result.stdout, outcome);
  return [...parsed.rows, parsed.result];
}

describe("run watch --jsonl", () => {
  it("reports the search, changes of status and attempt, and distinct outages", () => {
    const { watch, sha, calls } = fixture({
      search: [found(), found(), 502, 502, found(run("queued"))],
      runs: [
        run("queued"),
        502,
        502,
        run("queued"),
        run("in_progress"),
        run("in_progress", null, 2),
        run("completed", "success", 2),
      ],
    });
    const lines = events(watch("--jsonl"), 0, "success");
    assert.deepEqual(
      lines.map((line) => line.type),
      ["search", "warning", "status", "warning", "status", "status", "result"],
    );
    assert.deepEqual(lines[0], { v: 1, type: "search", workflow: "ci.yml", sha });
    assert.equal(lines[1].code, "github-transient");
    assert.equal(lines[1].httpStatus, 502);
    assert.deepEqual(lines[1], lines[3]);
    assert.deepEqual(
      lines.filter((line) => line.type === "status").map((line) => [line.status, line.attempt]),
      [
        ["queued", 1],
        ["in_progress", 1],
        ["in_progress", 2],
      ],
    );
    assert.deepEqual(lines.at(-1), {
      v: 1,
      type: "result",
      outcome: "success",
      id: 7,
      status: "completed",
      conclusion: "success",
      url: URL,
      attempt: 2,
    });
    assert.deepEqual(
      calls().filter((path) => path.includes("/git/commits/")),
      [`repos/owner/repo/git/commits/${sha}`],
    );
    assert.equal(calls().length, 13);
  });

  it("distinguishes a cancelled run from a pending run without fetching logs", () => {
    const { watch, calls } = fixture({ runs: [run("completed", "cancelled"), run("queued")] });
    const failed = events(watch("7", "--jsonl"), 1, "unsuccessful");
    assert.equal(failed.length, 1);
    assert.equal(failed[0].outcome, "unsuccessful");
    assert.equal(failed[0].conclusion, "cancelled");
    const pending = events(watch("7", "--jsonl", "--timeout", "0"), 2, "timeout");
    assert.deepEqual(
      pending.map((line) => line.type),
      ["status", "result"],
    );
    assert.equal(pending[1].outcome, "timeout");
    assert.equal(pending[1].conclusion, null);
    assert.equal(calls().length, 2);
  });

  it("marks the last status as stale when the deadline refresh fails", () => {
    const f = fixture({ runs: [run("queued"), 502] });
    const lines = events(fastWatch(f, "7", "--timeout", "1", "--interval", "60"), 2, "timeout");
    assert.equal(lines.at(-1).status, "queued", "retain the last observed run status");
    assert.equal(lines.at(-1).refreshFailed, true);
    assert.equal(f.calls().length, 2);
  });

  it("reports a repository lookup outage before recovering", () => {
    const f = fixture({ runs: [run("completed", "success")] });
    f.env.GITHUB_REPOSITORY = "";
    writeFileSync(join(f.root, "repo.queue"), "502\nowner/repo\n");
    const lines = events(fastWatch(f, "7"), 0, "success");
    assert.deepEqual(
      lines.map((line) => line.type),
      ["warning", "result"],
    );
    assert.deepEqual(f.calls(), ["view", "view", "repos/owner/repo/actions/runs/7"]);
  });

  it("does not mistake the workflow name for a timeout", () => {
    const { watch, calls } = fixture({});
    const lines = events(watch("--jsonl", "--workflow", "timeout.yml", "--timeout", "0"), 1);
    assert.equal(lines.at(-1).code, "github-error");
    assert.equal(calls().length, 1);
  });

  it("ignores timeout in the URL of a permanent transport error", () => {
    const { watch, calls } = fixture({ search: ["tls"] });
    const lines = events(watch("--jsonl", "--workflow", "timeout.yml", "--timeout", "0"), 1);
    assert.equal(lines.at(-1).code, "github-error");
    assert.equal(calls().length, 1);
  });

  it("deduplicates by HTTP status even when it falls outside the diagnostic tail", () => {
    const { watch } = fixture({
      runs: [502, "verbose502", "verbose503", run("completed", "success")],
    });
    const lines = events(watch("7", "--jsonl"), 0, "success");
    assert.deepEqual(
      lines.slice(0, -1).map((line) => line.httpStatus),
      [502, 503],
    );
  });

  it("retries a request timeout in every format", () => {
    const { watch, calls } = fixture({
      runs: Array(3)
        .fill([408, run("completed", "success")])
        .flat(),
    });
    assertStatus(watch("7"), 0);
    assertStatus(watch("7", "--json"), 0);
    const lines = events(watch("7", "--jsonl"), 0, "success");
    assert.equal(lines[0].httpStatus, 408);
    assert.equal(calls().length, 6);
  });

  it("keeps retry guidance and the tail of a long diagnostic", () => {
    const { watch } = fixture({ runs: ["long"] });
    const lines = events(watch("7", "--jsonl", "--timeout", "0"), 1);
    assert.match(lines.at(-1).message, /run 7.*run the watch again later\.\n.*HTTP 502/);
  });

  it("frames preflight failures without polling", () => {
    const { watch, calls } = fixture({});
    for (const [code, ...args] of [
      ["invalid-options", "--json"],
      ["invalid-options", "--unknown"],
      ["unknown-commit", "--commit", "nope"],
    ]) {
      const lines = events(watch(...args, "--jsonl"), 1);
      assert.equal(lines.length, 1);
      assert.equal(lines[0].outcome, "watch-error");
      assert.equal(lines[0].code, code);
      assert.ok(lines[0].message);
    }
    assert.deepEqual(calls(), []);
  });

  it("reports repository lookup failure before searching", () => {
    const { repo, env, calls } = fixture({});
    const result = devkit(
      repo,
      { ...env, GITHUB_REPOSITORY: "" },
      "github",
      "run",
      "watch",
      "--jsonl",
    );
    const lines = events(result, 1);
    assert.equal(lines[0].code, "repository-error");
    assert.deepEqual(calls(), ["view"]);
  });

  it("distinguishes missing runs, outages and permanent errors without changing JSON", () => {
    const { watch, calls } = fixture({ search: [found()], runs: [502] });
    for (const [code, ...args] of [
      ["run-not-found"],
      ["github-unavailable", "7"],
      ["github-error", "8"],
    ]) {
      const lines = events(watch("--jsonl", "--timeout", "0", ...args), 1);
      assert.equal(lines.at(-1).outcome, "watch-error");
      assert.equal(lines.at(-1).code, code);
      const json = watch("--json", "--timeout", "0", ...args);
      assertStatus(json, 1);
      assert.equal(json.stdout, "");
      assert.match(json.stderr, /✗/);
    }
    assert.equal(calls().length, 6);
  });

  for (const interrupt of [false, true]) {
    it(
      interrupt ? "leaves no result on interruption" : "delivers status before completion",
      async () => {
        const { repo, env, root } = fixture({ runs: [run("queued")] });
        const child = spawn(
          process.execPath,
          [bin, "github", "run", "watch", "7", "--jsonl", "--interval", interrupt ? "30" : "1"],
          { cwd: repo, env },
        );
        const closed = once(child, "close");
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk) => {
          stderr += chunk;
        });
        try {
          await waitFor(
            () => stdout.includes("\n") || child.exitCode !== null,
            "Missing live status",
          );
          assert.equal(child.exitCode, null, stderr);
          assert.equal(JSON.parse(stdout).type, "status");
          if (interrupt) child.kill("SIGTERM");
          else appendFileSync(join(root, "run.queue"), run("completed", "success") + "\n");
          await waitFor(
            () => child.exitCode !== null || child.signalCode !== null,
            "Watcher did not stop",
          );
          const [status, signal] = await closed;
          if (interrupt) {
            assert.equal(signal, "SIGTERM");
            assert.equal(JSON.parse(stdout).type, "status");
            assert.equal(stderr, "");
          } else {
            events({ status, stdout, stderr }, 0, "success");
          }
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          await closed;
        }
      },
    );
  }
});

describe("run watch", () => {
  it("stops after the first empty search when GitHub cannot find the commit", () => {
    const { watch, sha, calls } = fixture({
      search: [found(), found(run("completed", "success"))],
      commit: [],
    });

    const lines = events(watch("--commit", sha, "--jsonl"), 1);

    assert.equal(lines.at(-1).code, "commit-not-found");
    assert.match(lines.at(-1).message, /owner\/repo.*Push it first/);
    assert.deepEqual(calls(), [
      `repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=1`,
      `repos/owner/repo/git/commits/${sha}`,
    ]);
  });

  it("waits for the run of HEAD through GitHub errors and prints only its result", () => {
    const { sha, calls, watch } = fixture({
      search: [found(), 502, found(), found(run("in_progress"))],
      commit: [502, "{}"],
      runs: [502, run("in_progress"), run("completed", "success")],
    });

    const result = watch();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `success ${URL}\n`);
    assert.equal(
      calls()[0],
      `repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=1`,
    );
    assert.equal(calls().length, 9);
  });

  it("prints the Run Failures after the result of a failed run", () => {
    const { watch } = fixture({ runs: [run("completed", "failure")] });

    const result = watch("7");

    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout.split("\n")[0], `failure ${URL}`);
    assert.match(result.stdout, /## test \(job 70\)\nError: boom/);
  });

  it("exits 2 when the run is still going at the deadline", () => {
    const { watch } = fixture({ runs: [run("queued")] });

    const result = watch("7", "--timeout", "0");

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, `running ${URL}\n`);
  });

  it("prints only the run as JSON and preserves each exit status without fetching logs", () => {
    const { calls, watch } = fixture({
      runs: [run("completed", "success"), run("completed", "failure"), run("queued")],
    });

    for (const [status, conclusion, exit] of [
      ["completed", "success", 0],
      ["completed", "failure", 1],
      ["queued", null, 2],
    ]) {
      const result = watch("7", "--timeout", "0", "--json");

      assertStatus(result, exit);
      assert.deepEqual(JSON.parse(result.stdout), {
        id: 7,
        status,
        conclusion,
        url: URL,
        attempt: 1,
      });
    }
    assert.equal(calls().length, 3);
  });

  it("refuses a commit without a run at the deadline", () => {
    const { sha, watch } = fixture({ search: [found()] });

    const result = watch("--workflow", "release.yml", "--timeout", "0");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      new RegExp(`No release.yml run for ${sha.slice(0, 9)} after 0 min; is the commit pushed\\?`),
    );
    assert.equal(result.stdout, "");
  });

  it("names the GitHub error when GitHub does not answer before the deadline", () => {
    const { watch } = fixture({ runs: [502] });

    const result = watch("7", "--timeout", "0");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /GitHub did not answer for run 7 within 0 min; run the watch again later\.\n.*HTTP 502/,
    );
    assert.equal(result.stdout, "");
  });

  it("stops at once on an error that is not transient", () => {
    const { calls, watch } = fixture({});

    const result = watch("8");

    assertStatus(result, 1);
    assert.match(result.stderr, /HTTP 404/);
    assert.equal(calls().length, 1);
  });

  it("refuses an unknown commit and a run ID together with a commit", () => {
    const { calls, watch } = fixture({});

    assert.match(watch("--commit", "nope").stderr, /Unknown commit: nope/);
    const usage =
      "Usage: devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>] [--json]\n";
    for (const flags of [[], ["--json"]]) {
      assert.equal(watch("7", "--commit", "HEAD", ...flags).stderr, "✗ " + usage);
      assert.ok(watch("--unknown", ...flags).stderr.endsWith(usage));
    }
    assert.deepEqual(calls(), []);
  });
});
