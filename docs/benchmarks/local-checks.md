# Coordinating local checks across worktrees

Two Octalog app test runs finished sooner **one after the other** than when
both used the default 16 workers at once. The median time to finish both fell
from 51.83 to 39.72 seconds (23% less). The first result arrived after 19.98
instead of 51.67 seconds (61% less). Giving each parallel run fewer workers
nearly matched the sequential total but kept both callers waiting longer.

This supports trying a shared slot for competing app test runs in
[devkit #94](https://github.com/mrclrchtr/devkit/issues/94). It does not
support locking an entire verification workflow. For example, running lint
alongside the app tests returned the lint result much earlier and slightly
reduced the time to finish both checks.

The app and Storybook comparisons ran without a scheduler. A separate
[Pitchfork pilot](#pitchfork-pilot) tested whether a standalone app suite
and a land check could share one slot. Neither the worker defaults nor the
repository workflows changed.

## Can local Land checks start in time?

In [#149](https://github.com/mrclrchtr/devkit/issues/149), the check took
616 seconds. Local capacity history shows both Node and Bun timed out
without starting. It does not identify a holder that explains the wait.
Three suites then requested 14 units each against a budget of 10. That
forced them to run one at a time, but does not explain the full delay.

By `65d2575`, Devkit had dropped Node 22, changed the weights to 8 for
Node and 2 for Bun, and set Bun to two workers. On the same budget the
two remaining suites fit together. A real Land check with SuPi already
running waited 64 seconds for both suites to start and finished in 134
seconds **including** that wait.

To separate queueing from execution, I ran Land's configured command
(`mise exec -- hk check --all --quiet`) outside the Land Lock at `65d2575`
on macOS arm64 with Node 26.15.0, Bun 1.4.6 and hk 2.16.0. Each pair used
a fresh `HK_CACHE_DIR` and repeated the check unchanged. An
[isolated supervisor](#inspect-isolated-reservations) had 10 units.
The competing job reserved all 10 with `sleep` to reproduce queueing,
not CPU load. It held them for 65 seconds before a cold check could
start its tests, or 5 seconds for a warm check. In the reverse order it
requested 5 seconds of capacity 5 seconds into the cold check or 0.25
seconds into the warm check.

All 12 checks passed. Times in seconds are ranges across pairs. Wait is
per suite on a cold check. Node and Bun execution overlapped.

| Request order | Pairs | Wait | Node execution | Bun execution | Cold check | Warm check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Devkit alone | 3 | 0.11 | 23–28 | 70–83 | 71–84 | 1.49–1.78 |
| Competitor first | 2 | 64.6–64.7 | 22 | 70–73 | 135–138 | 1.52–1.57 |
| Devkit first | 1 | 0.12–0.13 | 28 | 81 | 82 | 1.81 |

Warm checks requested no capacity. The competitor waited under 0.2 seconds
except when it followed a cold check: it waited 76.8 seconds because it
needed all 10 units, even after Node released 8.

Keep the weights, admission policy and deadlines. No suite waited even
65 seconds of the 600 allowed, and the longest check took under 139 of
900 seconds. Smaller weights could let more worktrees compete for CPU;
longer waits would keep the Land Lock occupied longer. These few runs
do not rule out timeouts under sustained contention. If one recurs,
[capture the live queue](../reference/capacity.md#devkit-capacity-status).

## Compare Devkit test workers

Use a clean, installed Devkit checkout on an idle macOS or Linux machine with
`/usr/bin/time` and the [Pitchfork build for local checks](../../CONTRIBUTING.md#development).
Run outside a reservation. Like `bench-capacity`, this starts an **isolated**
supervisor: other projects can compete without waiting for this benchmark.

```sh
mise run bench-tests
mise run bench-tests -- --rounds 2 --workers 1,2 \
  test/land.test.mjs test/land-output.test.mjs test/land-stats.test.mjs \
  test/land-revert.test.mjs test/land-rebase.test.mjs test/land-lock.test.mjs \
  test/land-process.test.mjs test/land-checks.test.mjs test/land-diagnostics.test.mjs \
  test/land-worktree.test.mjs test/worktree.test.mjs
mise run bench-tests -- --count --rounds 1 --workers 2
```

Each pair runs Node and Bun together without hk caching. The isolated budget
is the sum of their weights in `devkit.toml`, so both fit. By default three
rounds compare plain `bun test` (1) with `--parallel=2` and `--parallel=3`,
reversing the order on alternate rounds. Use several files to compare workers.
A failed command or changed revision stops the comparison.

Read the final median rows after the per-pair results. `elapsedMs` ends when
both commands finish, including orchestration. Each suite reports admission
wait and execution separately, user plus system CPU time from `time -p`,
and sampled process-tree peak RSS. Missing samples yield null, not zero;
the two peaks need not coincide. Discard interrupted or sleep-affected runs.

Use `--count` separately: instrumentation affects timings. It counts Git
invocations through a PATH wrapper and Node main threads loading a startup
module via `NODE_OPTIONS`. Absolute Git paths, tools replacing the wrapper
and processes that clear or ignore the preload can escape counting. No
command arguments are recorded by the counters.

## Reproduce a capacity comparison

Run these opt-in tasks from a Devkit checkout on macOS or Linux with a
Pitchfork build supporting foreground reservations on PATH. Neither runs in
CI or the normal test suite. Each starts a separate temporary supervisor,
so the machine's usual budget **does not protect against competition from
these experiments**. Use an otherwise idle machine. Never run inside an
existing reservation.

- `mise run test-capacity-integration` checks the real queue, cancellation
  of both a waiter and a holder, failure propagation and subsequent reuse.
  It also kills its own Pitchfork client and reports whether a successor
  overlaps a bounded synthetic child. This is an observation, not an
  assertion that a particular supervisor version must allow overlap.
- `mise run bench-capacity -- /absolute/path/to/pair.json` runs two trusted,
  noninteractive leaf commands in separate, clean, installed Git worktrees.
  **The scenario executes code.** Review it first. Use unwrapped commands:
  a command that acquires its own reservation will fail the nesting check.

Example scenario for the [SuPi pilot](https://github.com/mrclrchtr/supi/issues/861)
before the two repositories wrap their scripts:

```json
{
  "budget": 14,
  "rounds": 3,
  "jobs": [
    { "project": "supi", "cwd": "../supi", "workers": 8, "command": ["pnpm", "test"] },
    { "project": "octalog", "cwd": "../octalog-next", "workers": 16, "command": ["bun", "run", "test:app"] }
  ],
  "profiles": [[6, 8], [6, 10]]
}
```

Paths are relative to the scenario file. Use distinct short project names.
Weights follow job order. At budget 14, 6 + 8 admits both jobs and 6 + 10
queues the second. Each round tests both start orders per profile, reversing
the sequence on alternate rounds. The second request follows a start marker
from the first. Times include orchestration and admission. Keep checks long
enough to overlap and to collect multiple one-second samples. Each job has
a 15-minute safety timeout. Worker counts are metadata: set the actual
parallelism in the command or project configuration. Use the same cache
conditions, toolchain and machine for comparisons.

The harness supplies temporary Git roots for the phase settings. Programs
run in the specified directories with isolated Git configuration, Pitchfork
state and XDG state. No repository configuration is edited. Child output
goes to the terminal. The printed JSONL file under the user's XDG state
directory (by default `~/.local/state/devkit/benchmarks`) stays private and
survives cleanup. Keep the scenario separately. Each completed pair appends
one line with the scenario digest, machine and tool information, revisions,
weights, actual launch order, exit results, first/last elapsed milliseconds
and per-job `capacity stats --json` profiles. Commands and paths are not
stored. Stop and investigate a failed check, missing record or changed
checkout before comparing results. Compare like orders separately; exclude
failed or unstable pairs. The harness does not choose weights.

### Inspect isolated reservations

For a custom probe, follow the [integration example](../../tools/capacity/integration.mjs).
The [experiment helper](../../tools/capacity/experiment.mjs) starts a separate
Pitchfork supervisor and gives each job a temporary `XDG_STATE_HOME` for
its statistics. Use the callback's `status()` to inspect reservations or
pass `{ cwd: root, env }` from the callback to a `pitchfork resources`
subprocess. Changing `XDG_STATE_HOME` alone does not guarantee a separate
supervisor.

### Measure sampling loss

Run `node tools/capacity/calibrate.mjs` from the Devkit checkout to compare
one long-lived child with several short-lived children doing the same total
CPU work. The benchmark compares sampled process-tree time with CPU time
reported by the processes themselves. Results vary with scheduling and
sample timing. They illustrate sampling loss, not a correction factor for
a project. The benchmark needs no Pitchfork supervisor and writes no history.

## What the original 101 commands measured

The question was how to handle two callers ready to run checks at the same
time. Two times matter: when the first caller can continue, and when both
callers can continue. A small reduction in total time can hide a long delay
for one caller.

- One macOS host, 18 logical CPUs, 64 GiB RAM. Octalog used Bun 1.4.6.
  Separate numbered worktrees kept concurrent Octalog runs on the same
  revision without sharing generated files or a checkout-local test lock.
- 101 commands exited successfully: 12 worker-scaling runs, 18 pairs of
  app tests (36 commands), then five isolated checks and 24 mixed pairs
  (53 commands). A command here means a whole suite or check, not a test case.
- Before each isolated run or pair, the host had to pass six consecutive
  five-second checks: CPU busy at most 20% and one-minute load average at
  most 7. These were experimental controls, not proposed production limits.
  A busy host could pause the experiment. Waiting for quiet did not count
  toward the reported times. Background activity could still change mid-run.
- Sequential pairs ran back to back with no second idle check. Parallel
  pairs started together. Pair time ran from launching the first command
  until both exited. It includes process startup but not worktree setup or
  dependency installation. Individual durations start at each command's
  own launch, not when it entered a queue.
- Each repeated scenario ran three times in varying order. Tables report
  medians and observed ranges, not confidence intervals. Each column has
  its own median; columns need not add up. Percentages compare unrounded
  medians. There was no separate warm-up or cache reset.

## 1. How far does one app test run scale?

Run `bun run test:app` with `TEST_PARALLEL` set to the worker budget. The
explicit `--parallel` option would also change how Octalog groups projects.
The three rounds used budgets in order 4/8/12/16, 16/12/8/4 and 8/16/4/12.
The first four-worker run may include cold-start costs.

| Workers | Seconds, median (range) | CPU seconds | Mean cores | P95 cores | Peak RSS (GiB) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 31.95 (31.07–39.45) | 190 | 5.9 | 8.6 | 4.8 |
| 8 | 22.39 (21.64–27.42) | 231 | 10.3 | 13.7 | 7.6 |
| 12 | 19.96 (19.31–24.18) | 253 | 12.7 | 16.4 | 10.1 |
| 16 | 19.10 (17.73–21.76) | 251 | 13.2 | 16.7 | 11.0 |

Moving from four to eight workers saved 9.56 seconds. Moving from twelve to
sixteen saved only 0.86 seconds. Eight workers used about 30% less peak RSS
than sixteen at a cost of 3.29 seconds. Sixteen workers still gave the
shortest median time for a single caller on a quiet host.

A worker is not a CPU reservation. The eight-worker process tree averaged
10.3 busy cores. Two such runs could compete on this host even though the
sum of their worker counts is below 18. The next phase measured that
competition directly rather than adding isolated estimates.

## 2. Two worktrees running the same suite

Both worktrees ran the full Octalog app suite. The sequential baseline used
16 workers per run. The asymmetric pair gave one caller 12 workers and the
other four. The first result is the first completed suite, not a partial
result from either suite.

| Execution | Workers | First result (s) | Both done (s) | Both done, range (s) |
| --- | ---: | ---: | ---: | ---: |
| Sequential | 16 then 16 | 19.98 | 39.72 | 38.49–40.28 |
| Parallel | 4 + 4 | 44.33 | 45.01 | 44.21–45.73 |
| Parallel | 6 + 6 | 39.20 | 39.24 | 37.93–43.05 |
| Parallel | 8 + 8 | 39.02 | 39.14 | 36.97–47.99 |
| Parallel | 12 + 4 | 26.27 | 46.45 | 46.39–49.96 |
| Parallel | 16 + 16 | 51.67 | 51.83 | 46.39–54.47 |

Every sequential pair finished before the fastest 16 + 16 pair. By contrast,
the differences between the sequential, 6 + 6 and 8 + 8 median totals were
under a second and their ranges overlapped. There is no clear throughput
winner among those three. Sequential execution returned one result about
19 seconds earlier and had the narrowest range of those three strategies.
Even the favored caller in the asymmetric pair waited longer than the first
sequential caller.

## 3. Different checks competing with app tests

The mixed experiment launched each command through `mise exec`. Octalog app
tests always used 16 workers. The other check ran in a separate checkout.
The SuPi typecheck forced a rebuild to avoid measuring an incremental no-op.
These are individual commands, not full `land` checks.

### Isolated references

Each reference ran **once** in this phase. Use it to understand the scale of
the task, not as a stable estimate of its resource needs.

| Project | Command | Seconds | Mean cores | Peak RSS (GiB) |
| --- | --- | ---: | ---: | ---: |
| Octalog | `bun run test:app` | 20.63 | 12.6 | 10.6 |
| SuPi | `pnpm test` | 39.70 | 5.0 | 6.7 |
| SuPi | `pnpm typecheck --force` | 5.41 | 6.5 | 2.4 |
| Devkit | `node --test` | 54.04 | 0.4 | 1.5 |
| Octalog | `bun run lint:js` | 3.90 | 3.7 | 1.4 |

### Time to finish both checks

The sequential baseline always ran app tests first. The order of sequential
and parallel trials varied across rounds. Savings compare median pair times;
a positive number means parallel execution finished both checks sooner.

| Other check | Sequential seconds (range) | Parallel seconds (range) | Savings |
| --- | ---: | ---: | ---: |
| SuPi tests | 57.54 (53.84–58.06) | 54.57 (51.72–55.32) | 5.2% |
| SuPi typecheck | 22.70 (22.52–25.21) | 22.50 (20.95–24.14) | 0.9% |
| Devkit tests | 79.91 (70.26–80.22) | 75.64 (70.20–78.24) | 5.3% |
| Octalog JS lint | 22.48 (21.70–23.54) | 20.93 (20.74–23.21) | 6.9% |

### Time spent by each caller

The table compares the same commands within each pairing, rather than using
the single isolated observation as the baseline. All times are seconds.

| Other check | App first, sequential | App in parallel | Other check in parallel |
| --- | ---: | ---: | ---: |
| SuPi tests | 19.37 | 32.51 | 54.57 |
| SuPi typecheck | 17.84 | 22.50 | 12.14 |
| Devkit tests | 20.02 | 29.67 | 75.64 |
| Octalog JS lint | 18.90 | 20.92 | 9.38 |

For SuPi tests, parallel execution saved about three seconds overall but
cost the app test caller about 13 seconds. With lint, the app caller lost
about two seconds while the lint caller got a result after 9.38 seconds
instead of waiting 22.48 seconds for the sequential pair to finish. Running
the short check **first** was not tested. These results do not establish an
optimal queue order.

## Measurement limits and implications for #94

The temporary monitor sampled the process tree about every 500 ms. CPU
seconds sum observed changes in cumulative process CPU time. Mean cores
divide CPU seconds by wall time. P95 cores is the 95th percentile of the
sampled rates within a run. Peak RSS is the largest simultaneous sum of
resident memory across visible processes, not the sum of individual peaks.

Short-lived children and the final interval can escape CPU accounting.
Shared pages can inflate summed RSS. The low CPU estimate for Devkit tests
is particularly suspect: app tests slowed down alongside them despite the
apparently small demand. These measurements cannot distinguish missed CPU
work from I/O contention or changes in background load. Do not turn the
numbers directly into reservation weights.

For a first experiment, let participating app test runs share one slot
across worktrees, whether launched by `land` or standalone. Acquire it only
around the expensive phase, independently of the Git land lock. Leave lint
outside that slot. For mixed suites, decide whether earlier feedback or
shorter total time matters more before imposing an exclusive rule.

## 4. App tests alongside Storybook in Podman

In two separate worktrees at Octalog `079a6e0f4`, we ran `bun run test:app`
with the default 16 workers and `bun run test:storybook` with its automatic
browser count. We used the same host and quiet-start criteria as before.
Each row is one successful pair, in run order. The sequential runs started
the app suite first. Storybook time excludes any wait for the app suite.

The Podman VM had 14 CPUs and 14.5 GiB RAM. Five Supabase stacks were running
before a host restart and none afterwards. Storybook sizes its browser pool
from free VM memory. We kept the dependency cache and did not combine the
two sets of observations or attribute the difference solely to the stacks.
Only the summaries of the pre-restart runs survived, not the raw samples.

| Stacks | Browser runs | Execution | App (s) | Storybook (s) | Both done (s) | Peak container memory (GiB) |
| ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 5 | 2 | Parallel | 26.82 | 76.08 | 76.08 | 2.96 |
| 5 | 2 | Sequential | 23.74 | 56.79 | 80.53 | 2.87 |
| 5 | 2 | Sequential | 23.08 | 55.69 | 78.77 | 2.93 |
| 5 | 2 | Parallel | 27.96 | 79.42 | 79.42 | 2.80 |
| 0 | 7 | Sequential | 19.58 | 30.40 | 49.98 | 8.80 |
| 0 | 6 | Parallel | 21.88 | 40.81 | 40.81 | 7.40 |
| 0 | 6 | Sequential | 18.37 | 25.70 | 44.08 | 7.56 |
| 0 | 6 | Parallel | 21.19 | 40.66 | 40.66 | 7.50 |

With two browser runs the pair times overlapped. With six, parallel starts
saved about three seconds overall but delayed the app result by about three
seconds. There was no matching parallel trial with seven browser runs.
These observations do not justify putting Storybook behind the app slot.

We sampled the sum of `memory.current` for the active Storybook containers
in the VM every 500 ms. This includes cache and is not host RSS. An initial
cold-cache Storybook run outside the table took 75.96 s, peaked at 3.50 GiB
and left as little as 0.95 GiB of VM `MemAvailable`. We did not risk two
concurrent Storybook suites or run database resets. The stacks were
background load, not a database or E2E benchmark.

## Where to try coordination in Octalog

[Octalog #1291](https://github.com/mrclrchtr/octalog-next/issues/1291) needs
one reservation per actual app suite, not one per invocation of `land` or
`verify`. At Octalog `079a6e0f4`, `scripts/dev/worktree.ts` asks devkit to
run `land-check` after rebasing. That check can select `verify:ai` or a full
verification. `scripts/test/verify.ts` plans retries before it runs a step.
A retry that reuses every result should never join the queue.

`test:app` calls `scripts/test/run.mjs` directly. `test:app:ai` reaches it
through `scripts/test/run-quiet.ts`. For a full, non-watch app suite, try
reserving in `run.mjs` after selecting work but before taking the checkout
lock and starting the suite timer. Keep the load guard and existing deadlines.
Do not reserve again in the parent, individual workers or a nested Storybook
command.

## Pitchfork pilot

We tested a debug build with the same source tree as the merge of
[Pitchfork #1269](https://github.com/jdx/pitchfork/pull/1269). An isolated
supervisor had a budget of 14 CPU units. Each caller requested all 14 via
`pitchfork exec --cpu 14 -- …`. This modeled one slot, not a CPU limit or
an estimate of how many cores the tests need.

In a disposable clone, one worktree ran `bun run test:app` standalone. The
other ran `devkit land --no-rebase` on an empty commit with the same app
suite as its explicit check. Both suites passed (5,376 tests each). Times
below are seconds from the first invocation. A small wrapper recorded each
request and child start. Exit is the end of the calling command, including
any work after the suite.

| Caller | Invoked | Requested | Started suite | Request to start | Exited |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standalone | 0.00 | 0.33 | 0.35 | 0.02 | 20.34 |
| Land | 0.36 | 14.60 | 20.35 | 5.75 | 42.08 |

Land could run its preliminary steps while the first suite ran. The land
summary reported `Waiting: 0.003s` for the Git lock. The 5.75 s waiting for
capacity counted as part of `Check`, not `Waiting`. This is a handoff test,
not a speed comparison with the sequential baseline or a full `verify` run.

Separate `sleep` probes confirmed that cancelling a queued caller did not
disturb the holder and that terminating the holder let the next caller in.
`pitchfork resources` showed commands and PIDs but not the owning checkouts.
The [earlier failure probes](https://github.com/jdx/pitchfork/discussions/1258#discussioncomment-20434695)
also showed that a child could outlive a killed wrapper and its reservation,
and that a nested request could wait on its parent.

The [implementation plan for #94](https://github.com/mrclrchtr/devkit/issues/94#issuecomment-7755893116)
accepts cooperative reservations: killing only the wrapper or losing the
supervisor can let a surviving worker overlap the next holder. Normal
cancellation still has to release capacity safely. Before adoption, verify
that a waiting caller sees the owning worktree and phase before the holder
exits, even with buffered output, without exposing full arguments or
environment values. Exercise a cached retry and nested Storybook in the real
verification workflow. Measure wait and execution separately and compare
fixed weights under contention before considering automatic adjustments.

## Draft follow-up for Pitchfork discussion #1258

Hold this [reply to jdx](https://github.com/jdx/pitchfork/discussions/1258#discussioncomment-20427916)
until the Octalog integration is complete. Before posting, add the tested
release and integration results, recheck the two questions below, and link
to the published revision of this report.

> We tried the code merged in #1269 with a real `devkit land` command and a
> standalone app test run in separate worktrees. Both requested the full
> 14-unit CPU budget. Land ran its preliminary checks while the standalone
> suite ran, then waited 5.75 s for capacity. The second suite started just
> after the first exited. Both passed (5,376 tests each).
>
> Two things were hard to see from the calling workflow:
>
> - `pitchfork resources` showed the same command in both worktrees. The PIDs
>   differed, but we couldn't tell which checkout held the reservation. Could
>   `exec` accept a short label like `wt2/app-tests` and display it instead of
>   the full command line?
> - Devkit reported 0.003 s waiting for its Git lock. The 5.75 s spent waiting
>   for Pitchfork counted toward check execution. Could `exec` report queue
>   time separately in a machine-readable form so callers don't need to time
>   the handoff themselves?
>
> *AI-assisted analysis and drafting using OpenAI Codex.*
