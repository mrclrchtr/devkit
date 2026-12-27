# Local check capacity

Use a Capacity Reservation when competing checks delay the first useful result
or cause failures. Pitchfork coordinates starts in FIFO order. It does not
limit actual CPU or memory use. The Land Lock still serializes Git operations
in one repository. A Capacity Phase can compete with other worktrees, clones
and projects even outside Land.

## Opt in

1. Upgrade Devkit **before** adding the [configuration](configuration.md).
   Older versions reject unknown tables, including in release commits.
2. Foreground reservations require [Pitchfork 2.40.0](https://github.com/jdx/pitchfork/releases/tag/v2.40.0)
   or later. Pin one version globally with mise (for example,
   `mise use -g --pin pitchfork@2.41.0`) rather than in each project.
   All participating projects and worktrees for the same user on one machine
   should share one supervisor. Different Pitchfork state directories mean
   different budgets. Pitchfork is not part of the Standard Stack.
3. Set a positive CPU budget in the user's Pitchfork configuration. Devkit
   never changes it. Example for the Octalog pilot machine:

   ```toml
   [settings.supervisor.resources]
   cpu = 14
   ```

   Drain active jobs before changing supervisors. Check the **live** budget
   with `devkit capacity status`. An unlimited or unreachable supervisor is
   not permission to run. Local reservations target macOS and Linux.
4. Name the project and phases in `devkit.toml`. Use short public identifiers
   (1–48 ASCII letters, digits, hyphens or underscores, starting with a letter
   or digit). Each phase needs a positive integer CPU weight.

   ```toml
   [capacity]
   project = "octalog-next"

   [capacity.phases.app-tests]
   cpu = 10
   ```

   At budget 14 one such suite fits; at 20 two fit. Pitchfork caps larger
   requests at the budget. A long-running service can still block the queue.
   These weights are policy, not measured core counts. Memory is observed,
   not reserved.

## devkit capacity run

```sh
devkit capacity run app-tests -- bun run test:app
```

This standalone example assumes the script **does not already reserve**.
The program and its arguments follow `--` without shell evaluation. Use
one reservation at the heavy step, never around a whole verification or
Land. A child inherits `DEVKIT_CAPACITY_ACTIVE=1`; another reservation or
an attempt to land inside one fails instead of waiting for itself.

For Octalog, integrate in `scripts/test/run.mjs` after selection and reuse,
before acquiring the checkout lock and starting the suite timer. Reserve
only actual local full app suites, including quiet runs and full retries.
Reporter options alone do not filter tests. Skip admission for targeted
runs, watch, cache hits, lint, Storybook and CI. Keep the existing load
guard, worker count, coverage, input validation and timeouts. Never let a
queued request certify changed inputs. A retry selects work again.

If the runner knows its worker limit, set `DEVKIT_CAPACITY_WORKERS` on
the reservation command only, for example
`DEVKIT_CAPACITY_WORKERS=8 devkit capacity run app-tests -- bun run test:app`.
This reports the resolved limit, not the number of busy processes. It does
not configure the runner or affect admission. Use a positive decimal integer
without leading zeros. Missing or invalid values are treated as unknown.

Admission waits at most ten minutes. An earlier enclosing deadline still
wins. Land's check time includes this wait; Git lock time does not. Do not
add the nested timings again. A cancelled waiter must not start work.
Reservations are cooperative: killing only a wrapper with SIGKILL or losing
the supervisor can leave surviving workers running without a reservation.
Check for leftover workers before retrying after a hard interruption.

### Live progress through buffered checks

After two seconds, a waiter reports its queue position and current holders.
It reports changes, a reminder every minute and the transition to running.
Normally it writes to stderr. If your Node or Bun runner buffers output,
wrap its asynchronous launcher and pass the supplied environment to the child:

```js
import { withCapacityProgress } from "@mrclrchtr/devkit/capacity";

const result = await withCapacityProgress((env) => launch(command, args, env));
```

The optional second argument accepts `env` (default: `process.env`) and a
synchronous `report(line)` (default: `console.error`). Keep human notices out
of structured stdout. Synchronous launchers block live updates. The helper
does not reserve capacity, select checks, skip CI or handle signals. Your
launcher should forward cancellation and settle after the child stops.
The helper preserves its result or error even if reporting fails.

Only the outermost wrapper creates, reads and removes a private file.
Land follows the same rule for its final check. An inherited
`DEVKIT_CAPACITY_PROGRESS_FILE` passes through unchanged; its owner must
relay the notices. Do not retain this variable in a daemon or a later shell:
a stale path silently loses notices after the owner exits. Unset the variable
before starting an independent check. Use an absolute path and write only newline-terminated
UTF-8 notices of at most 500 characters, without control or format characters
or Unicode line separators. Never write arbitrary test output there.

On completion the owner drains complete lines and removes the file. An
explicit `process.exit()` also triggers synchronous cleanup. Handle SIGINT
and SIGTERM in the launcher: unhandled signals or a forced kill can leave
the file behind.

`DEVKIT_CAPACITY_WORKER` and `DEVKIT_CAPACITY_REQUEST` are internal to the
Pitchfork handoff (worker URL and private temporary directory). Do not set
them. The worker removes them before launching the program.

## devkit capacity status

`devkit capacity status [--json]` shows the live budget, holders and queue.
`--json` returns `budget`, `holders` and `queue` with one-based positions.
Use project, checkout and phase to identify competing work. Other Pitchfork
users of the budget appear without their raw command lines. Choose public
checkout names. Redaction in Devkit diagnostics does not hide a program
from operating system process inspection or sanitize its own output.

Run `pitchfork tui --compact --resources` to watch reservations and wait
times live. Both the TUI and `pitchfork resources` show Devkit reservations
as `project/checkout/phase`. Unlike Devkit, Pitchfork may show other
commands in full.

If a suite is still waiting, capture `devkit capacity status` **while it
waits**. A timed-out request leaves the queue. Compare the holders and
queue positions with `devkit capacity stats` and, for Land,
`devkit land stats --attempts`. A capacity timeout means the program did
not start, not that the tests ran too slowly. If other work held the budget, retry once it
finishes. If the queue stalls despite enough free capacity, save the
timestamp and status for investigation before changing any limits.

If Pitchfork reports no positive CPU budget, run `devkit capacity status`
in the same environment as the failing check (including any wrapper) and
compare the result with your normal shell. An overridden `HOME` or a different
Pitchfork state directory (`PITCHFORK_STATE_DIR`) can select a different
supervisor. If only the check lacks a budget, verify that both use the same
supervisor instead of configuring a second budget. If the intended supervisor
has no budget, [configure it](#opt-in) and check the live budget again.

To test queueing and cancellation without using the shared budget or
adding samples to your history, follow the
[isolated experiments and sampling benchmark](https://github.com/mrclrchtr/devkit/blob/main/docs/benchmarks/local-checks.md#reproduce-a-capacity-comparison)
in a Devkit checkout.

## devkit capacity stats

`devkit capacity stats [--days <n>] [--purpose <verification|diagnostic|benchmark>] [--json]`
compares local requests over 1–30 days (default 14).

Set `DEVKIT_CAPACITY_PURPOSE` on the invocation you want to measure.
Use `diagnostic` for intentional failures, cancellations or synthetic holders
and `benchmark` for performance experiments. Mark each participant in a
contention experiment. Leave the variable unset for normal `verification`.
Empty or unknown values fail before reservation or program start. A valid
marker changes only reporting, not queue position, timing or exit status.

```sh
DEVKIT_CAPACITY_PURPOSE=diagnostic devkit capacity run app-tests -- false
devkit capacity stats --purpose diagnostic
DEVKIT_CAPACITY_PURPOSE=benchmark devkit capacity run app-tests -- bun run test:app
devkit capacity stats --purpose benchmark --json
```

Set the variable on [Land](land.md#devkit-land-stats) to mark the whole
attempt and its checks. Stats selects `verification` by default regardless of
the environment. Only the selected purpose contributes to counts, timings
and CPU estimates. Reports count excluded requests by purpose in the same
time window. Older records without a purpose count as verification; Devkit
never guesses from outcomes or rewrites history. Invalid markers are skipped
with a warning. Compare matching profiles under the same conditions across
purposes, not a synthetic holder against a real suite.

Land marks its rebase, pre-commit and final check
with `DEVKIT_LAND_ACTIVE=1`. For real attempts it also passes internal
`DEVKIT_LAND_CAPACITY_FILE` (the private telemetry file),
`DEVKIT_LAND_PHASE` (rebase, pre-commit or check) and `DEVKIT_LAND_ROUND`
(one-based retry round). Preserve them through wrappers. A nested Land
clears inherited telemetry channels, not the capacity progress path. Only the final check gets the consumer metrics
variable. See [step attribution](land.md#decisions-and-estimated-check-time)
for optional `DEVKIT_LAND_STEP_ID`. Land records queue intervals through
observed admission or withdrawal (including timeout or cancellation),
not commands, samples or the full capacity record. Missing endpoints
mean unknown wait.

Capacity and Land keep separate histories. When changing how runs are
classified, check both `devkit capacity stats` and [devkit land stats](land.md#devkit-land-stats),
including Land’s estimates of check time saved.

`--json` returns `days`, the selected `purpose`, the matching request count
`records`, counts for the other purposes in `excluded`, `purposeFlag`
(`--purpose`) and `profiles` with outcome
counts, `timingMs` and `measurements` distributions (`n`, `median`, `p90`).
Omitted checks and reused results are not fast executions. Failed requests
and cancellations are not successful timings. Compare queue, execution and
request-to-result time separately. Missing samples are not zeroes. Summed
RSS can double-count shared pages, short-lived processes can escape sampling
and a container VM's consumption need not appear in the child process tree.

Devkit keeps one private JSON line per request in daily files under
`$XDG_STATE_HOME/devkit/capacity` (default `~/.local/state/devkit/capacity`).
It removes days older than 30 days on the next write. No command, raw
process list or environment is recorded. Profiles separate project, phase,
request/budget, reported worker limit, origin and estimated contention (at least one second
before admission). Older records and runs without a known limit share the
unknown group (`workers: null` in JSON). Timing percentiles use successful runs. CPU and memory
summaries require complete measurements; failures count separately.
Use `DEVKIT_CAPACITY_SAMPLING=off` to compare against the default one-second
sampling interval without disabling timing or changing admission.

For each complete successful run, `averageCores` divides sampled process-tree CPU
time by execution time, excluding queue time. `reservationUsedPercent` compares
that average with the smaller of the requested weight and the budget. It can
exceed 100%. `p90Cores` and `peakCores` describe CPU time increments divided by
elapsed time between consecutive samples within a run, not instantaneous
peaks. Older records lack these two fields. Text shows the median across runs;
JSON also reports the sample count and across-run p90 for each metric.

For uncontended profiles with at least 20 valid averages, Devkit rounds the
across-run p90 of average cores up to a candidate weight. It reports
`suggestedCpu` only if the candidate is at least the requested weight,
even when the budget caps the reservation. Otherwise the field is null.
Treat it as a weight to test, not a limit or a safe minimum. The text report warns that even complete
samples can understate tree CPU and peak RSS when children exit between observations.

Review after 20 complete observations. Compare profiles with and without
contention. Before changing weights, replay the same revision, worker counts
and cache conditions. Compare time to the first result and to **all** results,
failures and measurement overhead. Do not tune from a small sample or low
queue time alone. Devkit never changes weights automatically.
