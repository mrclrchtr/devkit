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

This is a benchmark report, not a change to the default worker count or a
decision to adopt a scheduler. The [Pitchfork discussion](https://github.com/jdx/pitchfork/discussions/1258)
explores one possible integration. No scheduler was used in these trials.

## What the experiment measured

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

The pilot did not reproduce a timeout, test cancellation or crash recovery,
or exercise nested reservations. It did not cover browsers, containerized
services, other hosts or more than two simultaneous callers. A follow-up
should measure queue time separately from execution time and compare the
predicted demand of each task with its observed behavior under contention
before adopting adaptive reservations.
