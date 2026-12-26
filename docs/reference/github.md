# GitHub commands

## Inspect a blocker chain

For cross-repository planning, set the three inputs below. This read-only query follows only GitHub’s native `blockedBy` links, not mentions or suggested ordering. It shows up to ten blockers per issue for two levels, repeating shared blockers under each parent.

```sh
gh api graphql -f owner=mrclrchtr -f repo=octalog-next -F number=1332 -f query='
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        ...Row
        blockedBy(first: 10) {
          pageInfo { hasNextPage }
          nodes {
            ...Row
            blockedBy(first: 10) { pageInfo { hasNextPage } nodes { ...Row } }
          }
        }
      }
    }
  }
  fragment Row on Issue {
    repository { nameWithOwner }
    number title state
    status { name category { key } }
    issueDependenciesSummary { blockedBy totalBlockedBy }
    labels(first: 10) { nodes { name } pageInfo { hasNextPage } }
  }' --jq '
  def claim:
    if any(.labels.nodes[]?; .name == "claimed") then "claimed"
    elif .labels.pageInfo.hasNextPage == false and .labels.nodes != null and all(.labels.nodes[]?; .name != null) then "-"
    else "claim?" end;
  def tree($depth):
    if .repository.nameWithOwner == null or .number == null then "INCOMPLETE: missing issue"
    else
      .issueDependenciesSummary as $s | .blockedBy as $b |
      ([("  " * $depth) + .repository.nameWithOwner + "#" + (.number | tostring),
       .state, (.status.name // "?"), (.status.category.key // "?"), claim,
       "\($s.blockedBy // "?")/\($s.totalBlockedBy // "?")",
       (if $s.blockedBy == null or $s.totalBlockedBy == null or $s.blockedBy > $s.totalBlockedBy then "CHECK"
        elif $depth == 2 then (if $s.totalBlockedBy > 0 then "depth limit" else "-" end)
        elif ([$b.nodes[]? | select(.state == "OPEN")] | length) > $s.blockedBy or
             ([$b.nodes[]? | select(.state == "CLOSED")] | length) > ($s.totalBlockedBy - $s.blockedBy) then "CHECK"
        elif $b.pageInfo.hasNextPage != false or $b.nodes == null or any($b.nodes[]?; .state == null) then "incomplete"
        elif ($b.nodes | length) != $s.totalBlockedBy then "CHECK"
        else "-" end), .title] | @tsv),
      ($b.nodes[]? | tree($depth + 1))
    end;
  if (.errors | length) > 0 then "INCOMPLETE: GraphQL errors"
  else .data.repository.issue | tree(0) end'
```

Read each row as issue, state, status, category, claim, **open/total direct blockers**, list check and title. `0/1` means the only blocker is closed. Zero open blockers says nothing about work in progress: `started` is the planning category; `claimed` is the separate work reservation. `?` means unknown. A local commit mention does not prove completion.

On an API error or `CHECK`, verify access and counts before relying on the result. `incomplete` flags missing or paginated entries, not a zero count. For a longer chain, rerun from the issue at the depth limit. For a wider list, increase `first` on the affected connection or [page through it](https://docs.github.com/en/graphql/guides/using-pagination-in-the-graphql-api).

**Compare with separate lookups:** Run without `--jq` and measure JSON bytes with `tr -d '\n' | wc -c`. For each distinct issue, repeat with just `...Row` inside `issue`, adding `blockedBy(first: 10) { pageInfo { hasNextPage } nodes { repository { nameWithOwner } number } }` for expanded issues. Compare rows and parent-child links by full issue reference, then sum calls and bytes. The example returned the same ten issues and links in one call (3,931 bytes) instead of ten (4,845 bytes), excluding trailing newlines. Shared branches can increase response size.

## `devkit github issues publish`

Publish approved tickets under one existing issue in the current repository
(`GITHUB_REPOSITORY` when set, otherwise `gh repo view`). Requires authenticated
`gh` with issue write access. Check the target with a dry run first.

```sh
devkit github issues publish --schema
devkit github issues publish batch.json --dry-run
devkit github issues publish batch.json
devkit github issues publish batch.json --resume
```

`--schema` prints the JSON Schema used to validate the batch. Example:

```json
{
  "parent": 42,
  "issues": [
    { "key": "setup", "title": "Prepare the workspace", "labels": ["enhancement"] },
    { "key": "build", "title": "Build the app", "blockedBy": ["setup"], "fields": { "Priority": "High" } }
  ]
}
```

Put each nonempty Markdown body in `<key>.md` beside the JSON file (here
`setup.md` and `build.md`). Use unique lowercase alphanumeric keys with optional
internal hyphens. Blockers must be local keys and cannot form cycles.

Optional `fields` maps native GitHub single-select issue field names to option
names. Both must match existing names exactly. These are not labels or Projects
fields. The fields must be visible. Users need push access to the repository.
For GitHub App installations, grant Issues write access. A dry run can check
field visibility but cannot confirm the installation token's write permissions.
Batches without assignments need no additional permissions.

`--dry-run` checks the files, parent, labels, field access and selections before
printing the ordered plan with blockers and field assignments without writing.
Publishing prints a JSON map of keys to URLs after checking each parent,
requested labels and field values, and the exact blocker set.

Keep the batch and its generated `batch.state.json` together outside version
control. After a failure, fix access or conflicting links and use `--resume`
with the same inputs. It rechecks existing issues, adds only missing links and
restores missing or changed requested field values. Other fields are untouched.
If `creating` is set, the create request may have succeeded. Check GitHub
before proceeding. If created, add the key and numeric issue number to
`numbers` (e.g. `{"setup":43}`); only omit it if confirmed not created.
Then set `creating` to `null`. Never delete the state to retry. After a crash,
check the PID in `batch.state.json.lock`. Remove the lock file and any leftover
`batch.state.json.<uuid>.tmp` files only after confirming no publisher is running
and checking for newly created issues.

## `devkit ci inspect`

Inspect a GitHub Actions job by URL using read-only `gh api` requests. The URL
selects the repository and job even outside its checkout. The command verifies
the attempt rather than substituting the latest run. Authenticate `gh` on
`github.com` with Actions read access. Both
`https://github.com/owner/repo/actions/runs/123/job/456` and
`https://github.com/owner/repo/actions/runs/123/attempts/2/job/456` are accepted.
An explicit attempt must match the job.

```sh
devkit ci inspect <job-url> [--compare <attempt|previous-success>] [--step <number>] [--json]
```

- By default, show the revision, runner, outcome and step timings without logs.
  Use `--json` for structured output. Unknown times are null.
- `--compare <attempt>` selects that attempt of the same run.
  `--compare previous-success` searches earlier attempts, then up to ten older
  runs of the same workflow and branch. Only a successful job with a unique
  matching name counts, even if the workflow passed. Steps match by name
  and occurrence, not number. Deltas subtract baseline time from target time.
- `--step <number>` reads only that step of the linked job. It reports the last
  observed hk completion and up to 20 checks with unmatched starts, not raw
  output. Logs over 8 MiB are not analyzed. Missing or partial logs, unrecognized
  markers and running jobs can leave gaps. An unmatched start is not proof of
  a hang. Use `devkit ci stats` for historical timing statistics.

## `devkit ci stats`

Read GitHub Actions metadata with authenticated `gh` (Actions read access) in
`GITHUB_REPOSITORY` or the repository from `gh repo view`. No logs are downloaded.

```sh
devkit ci stats --workflow <file|id> [--limit <n>] [--run <id>] [--json]
```

- Always supply the workflow file name or numeric ID, even with `--run`, to
  make the comparison group explicit across repositories.
- `--limit` samples the latest 1–100 completed runs (default 20), across branches
  and events. Only the latest attempt of each run is measured.
- `--run` compares a completed run with runs created before it, excluding later
  attempts restarted at or after its creation. Overlapping first attempts count.
  The sample can be smaller than the limit after filtering. Jobs and steps with the largest delays relative to their median come first.
- `--json` returns the report as JSON instead of text. Unknown values are `null`.

Runner labels approximate runner type, not hardware. Each job or step contributes
its own successful, timed observations. With fewer than 20 samples the nearest-rank
p95 is the maximum. Only a `timed_out` conclusion confirms a timeout; `cancelled`
remains a cancellation. GitHub does not report configured timeouts in job metadata.
Elapsed time spans run start to last update. Runner-minutes sum non-skipped jobs,
including parallel work and unsuccessful jobs, and do not represent charges.

## `devkit github run failures`

Print the failure excerpts of the failed jobs of a GitHub Actions workflow run.

```sh
devkit github run failures [<run-id>] [--attempt <n>]
```

- **Run.** Without `<run-id>` it takes the newest failed run of the current
  `HEAD` commit; `--attempt <n>` reads an earlier attempt.
- **Excerpt.** For every failed job it names the failed steps and prints the
  Vitest failure section, or the lines around each error marker, at most 150
  lines per job.
- **Access.** It reads one job log at a time through `gh api` and retries
  transient GitHub errors, where `gh run view --log-failed` often aborts on
  large logs. It needs an authenticated `gh`.

## `devkit github run watch`

Wait for a GitHub Actions workflow run to finish. Optionally stream progress.

```sh
devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>] [--json | --jsonl]
```

- **Run.** Without `<run-id>` it waits for the newest run of the workflow
  `--workflow` (default `ci.yml`) for the commit `--commit` (default `HEAD`),
  until one appears after a push; the newest, because a retry by
  `workflow_dispatch` runs the same commit again. Before waiting after an
  empty search, it checks the commit on GitHub. If GitHub cannot find it,
  the watch exits 1 immediately.
- **Waiting.** It reads the run's status every `--interval` seconds (default
  30) and prints nothing meanwhile unless you pass `--jsonl`. It waits through transient GitHub errors
  such as HTTP 502, where `gh run watch --exit-status` exits 1 while the run
  goes on; any other GitHub error ends it at once.
- **Result.** It prints `<conclusion> <url>` and exits 0 for `success` and 1
  for any other conclusion, followed on 1 by the Run Failures as
  `devkit github run failures` prints them. When the run is still going after
  `--timeout` minutes (default 30), it prints `running <url>` and exits 2: the
  result is unknown, so watch it again with `devkit github run watch <run-id>`.
  Without a run by then it fails and asks whether the commit is pushed, or
  names the last GitHub error when GitHub did not answer.
- **JSON.** `--json` prints one object with the run's `id`, GitHub `status`,
  `conclusion` (`null` while pending), `url`, and `attempt`. Exit codes stay
  the same. It does not fetch or print Run Failures. Errors before a result
  go to stderr without a JSON object.
- **Access.** The repository is `GITHUB_REPOSITORY`, else the checkout's
  GitHub repository. It needs an authenticated `gh`.

### Watch a run live

Use `--jsonl` instead of `--json` to receive progress without failure logs.
Read stdout one LF-terminated UTF-8 JSON object at a time, buffering partial
lines. As with [Land](land.md#machine-output), ignore unknown fields and event
types in v1. Neither stream carries prose.

```jsonl
{"v":1,"type":"status","id":7,"status":"queued","conclusion":null,"url":"https://github.com/owner/repo/actions/runs/7","attempt":1}
{"v":1,"type":"warning","code":"github-transient","message":"GitHub temporarily unavailable. Retrying.","httpStatus":502}
{"v":1,"type":"result","outcome":"success","id":7,"status":"completed","conclusion":"success","url":"https://github.com/owner/repo/actions/runs/7","attempt":1}
```

- `search`: once before searching by commit, with `workflow` and full `sha`.
  Watching by run ID skips this event.
- `status`: the first unfinished run and changes to its ID, status or attempt.
  Includes the same run fields as `--json`. A completed run goes straight to
  `result`, even on the first poll.
- `warning`: a transient error before a retry (including repository lookup), with `code: "github-transient"`,
  a message and optional `httpStatus`. Consecutive failures with the same HTTP
  status (or no status) produce one warning until GitHub answers again.
- `result`: one final outcome. The first three rows include the run fields.

| Outcome | Exit | Meaning |
| --- | --- | --- |
| `success` | 0 | Run succeeded. |
| `unsuccessful` | 1 | Run finished with any other conclusion. |
| `timeout` | 2 | The last observed run status was unfinished. `refreshFailed: true` means the deadline request failed and this status may be stale. |
| `watch-error` | 1 | The watcher failed. Inspect `code` and `message`. |

Use `code` for decisions, not the diagnostic message, which can include
untrusted tool output. Codes are `invalid-options` (including both formats
together), `repository-error`, `unknown-commit` (local), `commit-not-found` (GitHub),
`github-error` (permanent),
`github-unavailable` (no run observed and the last request failed transiently
at the deadline), `run-not-found` (empty search at the deadline) and
`watch-failed` (unexpected error).

Require both a final `success` result and exit 0. An interruption can leave
a partial line or no result. Never treat malformed output or an unsupported
version as success.
