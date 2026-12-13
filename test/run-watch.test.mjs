import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  devkit,
  isolatedEnv,
  pushedRepository,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const URL = "https://github.com/owner/repo/actions/runs/7";
const run = (status, conclusion = null) =>
  JSON.stringify({ id: 7, status, conclusion, run_attempt: 1, html_url: URL });
const found = (...runs) =>
  JSON.stringify({ workflow_runs: runs.map((value) => JSON.parse(value)) });

/**
 * A repository with one commit and a stand-in for gh that answers the run
 * search from the lines of `search.queue` and the run from `run.queue`, one
 * line per call and the last line once the queue is used up; a line `502`
 * fails like a GitHub server error, a missing queue answers 404. The failed
 * job 70 logs an error. Every `gh api` path is logged to `calls.log`.
 */
function fixture({ search = [], runs = [] }) {
  const root = temporaryDirectory("devkit-run-watch-test-");
  const tools = join(root, "bin");
  writeFileSync(join(root, "search.queue"), search.map((line) => `${line}\n`).join(""));
  writeFileSync(join(root, "run.queue"), runs.map((line) => `${line}\n`).join(""));
  standIn(tools, "gh", [
    `root="${root}"`,
    'path=$2; [ "$2" = --allow-escape-sequences ] && path=$3',
    'echo "$path" >> "$root/calls.log"',
    "answer() {",
    '  [ -s "$root/$1.queue" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }',
    '  n=$(( $(cat "$root/$1.count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$root/$1.count"',
    '  total=$(wc -l < "$root/$1.queue"); [ "$n" -gt "$total" ] && n=$total',
    '  line=$(sed -n "${n}p" "$root/$1.queue")',
    '  [ "$line" = 502 ] && { echo "gh: Server Error (HTTP 502)" >&2; exit 1; }',
    "  printf '%s\\n' \"$line\"; exit 0",
    "}",
    'case "$path" in',
    "  */runs\\?head_sha=*) answer search ;;",
    "  */actions/runs/7) answer run ;;",
    `  */jobs\\?per_page=100) echo '{"jobs":[{"id":70,"name":"test","conclusion":"failure","steps":[]}]}' ;;`,
    "  */jobs/70/logs) echo 'Error: boom' ;;",
    '  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;',
    "esac",
  ]);
  const env = { ...isolatedEnv(tools), GITHUB_REPOSITORY: "owner/repo" };
  const { repo, commit } = pushedRepository(root, env);
  const sha = commit("feat: one");
  const calls = () =>
    existsSync(join(root, "calls.log"))
      ? readFileSync(join(root, "calls.log"), "utf8").trim().split("\n")
      : [];
  const watch = (...args) =>
    devkit(repo, env, "github", "run", "watch", "--interval", "0", ...args);
  return { sha, calls, watch };
}

describe("run watch", () => {
  it("waits for the run of HEAD through GitHub errors and prints only its result", () => {
    const { sha, calls, watch } = fixture({
      search: [found(), 502, found(run("in_progress"))],
      runs: [502, run("in_progress"), run("completed", "success")],
    });

    const result = watch();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `success ${URL}\n`);
    assert.equal(
      calls()[0],
      `repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=1`,
    );
    assert.equal(calls().length, 6);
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
    assert.match(watch("7", "--commit", "HEAD").stderr, /Usage: devkit github run watch/);
    assert.deepEqual(calls(), []);
  });
});
