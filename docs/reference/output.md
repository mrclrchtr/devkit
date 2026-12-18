# CLI output

Use `--json` when a caller needs one final document. Read all of stdout before
parsing it: a document can span lines. Check the exit status too. A command
can return useful JSON on failure or fail before it has a result to print.

Use `--jsonl` when a caller needs to act before the command finishes.
`--compact` controls log volume, not the format. Only Land currently supports
these two options.

## Current support

| Command | Output and compatibility requirements |
| --- | --- |
| [`land`](land.md#machine-output) | Text, `--json` or `--jsonl`. Use `--jsonl --compact` for progress without raw check logs. `--compact` also works with text and is redundant with `--json`. |
| [`ci stats`](github.md#devkit-ci-stats) | Job and step timings as text or `--json`. |
| [`github run watch`](github.md#devkit-github-run-watch) | Text or `--json` after waiting. Neither reports live progress. See the exit cases below. |
| [`worktree add`](worktree.md) | Text or `--json`. On success the object contains `number`, `path`, `branch` and `base`. Setup output goes to stderr in JSON mode. |
| [`worktree setup`, `worktree remove`](worktree.md) | Text. Setup repeats the initialization used by add. |
| [`worktree behind`](worktree.md) | Text or `--json`. SuPi and Octalog read `behind` and `overlap` directly. Keep each overlap's `commit`, `subject` and `files`. With `--fail`, being behind exits 1 even with JSON. |
| [`status`, `worktree list`](worktree.md) | Text or `--json`: one status object including sibling comparisons or an array of worktrees, respectively. |
| [`capacity run`](capacity.md#live-progress-through-buffered-checks) | Queue notices go to stderr or a private progress file, separate from the program's output. |
| [`capacity status`, `capacity stats`](capacity.md) | Text or `--json` for a snapshot or an aggregate report. |
| [`commits check`](commits.md#devkit-commits-check) | Text or `--json`. A rejection can produce a report with `ok: false` and exit 1. |
| [`github issues publish`](github.md#devkit-github-issues-publish) | No flag needed: success prints a JSON map from issue keys to URLs. `--dry-run` prints a JSON plan; `--schema` prints the input schema. |
| [`release plan`](release.md) | Text on stdout. When set, `GITHUB_OUTPUT` receives `mode`, `sha`, `version` and `unit`. |
| [`land stats`](land.md#devkit-land-stats), [`doctor`](doctor.md), [`commit-msg`](commits.md), [`docs links`](docs-links.md) | Text reports or diagnostics. |
| [`github run failures`](github.md#devkit-github-run-failures) | Text excerpts from failed jobs. |
| [`release prepare`, `release create`, `release publish`](release.md) | Text describing release steps. |
| `--help`, `--version` | Usage or version text. |

Keep snapshots and reports as final results. Add formats to text commands
only when a caller needs specific data or progress. In particular, SuPi and
Octalog already relay `DEVKIT_CAPACITY_PROGRESS_FILE` notices while wrappers
buffer check output. A JSON Lines stream on buffered stdout would not reach
them live. Keep the private file and its line limits.

## Proposed extensions

These are follow-ups, not available options. Preserve existing text, JSON
shapes, output channels and exit codes. Do not wrap existing JSON documents
in a new event format.

For new streams, follow [Land's machine output](land.md#machine-output):
reject simultaneous `--json` and `--jsonl`, write one UTF-8 object with `v`
and `type` per LF-terminated line on stdout, and keep child output from
masquerading as events even when callers merge streams. Require both a
successful final result and exit 0. An interrupted stream is not success.
See [JSON Lines](https://jsonlines.org/) and the
[CLI output guidelines](https://clig.dev/#the-basics).

### 1. Watch a GitHub run ([#138](https://github.com/mrclrchtr/devkit/issues/138))

SuPi's release workflow can wait 30 minutes by default without a progress
update. It distinguishes two causes of exit 1 by the text Devkit prints.
Keep that distinction explicit in the proposed `--jsonl` result:

| Outcome | Exit | Current text |
| --- | --- | --- |
| Success | 0 | Conclusion and URL |
| Other conclusion | 1 | Conclusion and URL, then failure excerpts when available |
| Watcher error, including no run found by the deadline | 1 | Error line starting with `✗` |
| Known run still unfinished at the deadline | 2 | `running` and URL |

Today `--json` prints `id`, `status`, `conclusion`, `url` and `attempt` without
fetching failure logs. Errors before a result go to stderr with no document.

Report the search, status changes and transient GitHub errors without
repeating unchanged polls. Status events alone need no compact mode.
[GitHub CLI's compact watch](https://cli.github.com/manual/gh_run_watch)
filters displayed steps rather than streaming structured events.

### 2. Create a worktree ([#137](https://github.com/mrclrchtr/devkit/issues/137))

SuPi and Octalog both use `worktree add`. Callers that merge stdout and
stderr still receive all installation and setup logs with `--json`.

Report creation, installation, setup and the final result with `--jsonl`.
Let `--compact` suppress verbose child logs while retaining progress and
actionable errors. If setup fails after creation, identify the remaining
worktree and preserve the existing instructions to retry setup or remove
the worktree. Evaluate compact text output for `worktree setup` through the
same setup path.
