# Should Land cache smaller Node and Bun test groups?

**Keep the two suites.** In [#203](https://github.com/mrclrchtr/devkit/issues/203),
changing Doctor's JSON indentation saved 67 seconds in a typical pair.
But only six of 133 local landings could reuse part of a suite. Even with
both caches warm before every change, the estimated saving was **72 seconds
in total**. Removing pairs with long capacity waits reduced it to 17 seconds.
A new cross-group read also produced a stale pass that the original keys
would invalidate. Neither the speedup nor the maintenance cost justifies
switching.

This is a local experiment at `1a35997`, before the Land changes in `7149184`.
The prototype lived only in a disposable clone. Land still selects the full
check; CI still uses `HK_CACHE=0`. There is no comment filter or new omission
under [ADR 0006](../adr/0006-land-check-coverage.md#local-reuse-of-test-results).

## Which changes could benefit?

Use `node bin/devkit.mjs land stats --days 365 --attempts --json` on the
original checkout, before benchmarking. Of 161 verification attempts, 133
landed (December 14–28, 2026). Following the [previous local correlation](land-selection.md#observed-opportunities),
match each success to exactly one `main` reflog update in the two seconds
before completion. All 133 matched. Verify ancestry and run
`git diff --no-renames --name-only OLD NEW` so moves count on both sides.
These are local observations, not all users' changes or historical cache hits.
Apply the trial's inputs to each whole diff, not each commit or file separately.

Grouping by command alone is misleading. Recursively following relative
`vm.SourceTextModule.moduleRequests` from `bin/devkit.mjs` reached 55 of 76
source modules without a dynamic import. Even a Release test can load
`src/land/land.mjs` by starting the CLI. `test/helpers.mjs` constructs the
binary path; `landFixture()` and `devkit()` launch processes. Capacity itself
loads workers. Keep those inputs shared. Doctor is unusually favorable:
`src/doctor.mjs` loads `doctor/standard.mjs` only for `--standard`.

One profiling run per runtime gave these sums of **file** durations in seconds
(Node `test:summary` per file, Bun `--timings=FILE --update-timings` with a
fresh file). They describe work distribution, not elapsed time.

| Candidate component | Test files | Node | Bun |
| --- | ---: | ---: | ---: |
| Land, worktree, closing refs, revert guard | 16 | 199.3 | 120.0 |
| Release, packed links, CI, issues, run commands | 10 | 83.0 | 52.3 |
| Capacity | 6 | 17.5 | 10.5 |
| Rest, including Doctor | 10 | 28.3 | 13.6 |

Separating all four components or combining the last two gave the same six
partial invalidations: one Land, three Release/GitHub, two Doctor. No change
hit Capacity alone. Even two groups isolated all six. Combining Land with
Release would rerun the largest component for four of them. Instead split
**Land / Other**: only one reruns Land, five rerun Other. This tests the
cheapest split, not an upper bound on gains from more groups. The other
53 changes touched no suite inputs and 74 invalidated both groups.

## Reproduce the two arms

Use a disposable clone with `main` and one numbered worktree on macOS arm64,
Node 26.15.1, Bun 1.5.0, hk 2.18.0, Pkl 0.33.2 and OpenTofu 1.13.12.
Install frozen dependencies, hooks and providers. Use the same absolute
worktree path, tools and installation for both arms. A is the original tree;
B adds only the following trial configuration to that base:

1. In `hk.pkl`, keep `test` and `test-bun` for `test/land*.test.mjs`,
   `worktree.test.mjs`, `closing-refs.test.mjs` and `revert-guard.test.mjs`.
   Add `test-other` and `test-bun-other` for the complement of the 42 test
   files. Append sorted explicit `./test/...` arguments to the existing
   `bun run --silent test` and `bun test --parallel=2` commands. Include
   `./test/helpers.mjs` first on Node's Land list only. Preserve `ciLikeEnv`,
   `stomp`, `cache` and the local Capacity wrapper.
2. In [hk `cache_inputs`](https://hk.jdx.dev/configuration.html#step-cache-inputs-list-string),
   retain all original shared inputs except `test/**` and `src/**`. Include
   each group's own test paths plus `test/helpers.mjs`, `test/fixtures/**`
   and the cache probe's synthetic `example.mjs` under `src/` in both. Other keeps `src/**`.
   Land lists the 67 tracked source files outside `src/doctor/` and
   `src/github/{ci-*,issues-*,hk-log*}`. This includes shared CLI imports,
   not just the files directly imported by Land tests. The globs replace,
   not extend, hk's default file key. Ignored files remain outside it.
3. Chain Other after Land separately per runtime with
   [hk `depends`](https://hk.jdx.dev/configuration.html#step-depends-string-list-string).
   Extend `devkit.toml`'s `shadow-steps` and Capacity phases, and extend both
   the `-S` list and counter loop in `test-suite-cache` to all four names.
   Reserve 8 CPU units per Node group and 2 per Bun group at budget 10.
   This keeps at most one group per runtime active and two Bun workers total.
   Cache hits precede reservations. No extra parallelism is credited to reuse.
4. Add an uncached inventory step: compare sorted `git ls-files -co
   --exclude-standard -z` entries under `src/` and `test/`, plus potential
   runner test paths elsewhere, against the fixed reviewed inventory. Reject
   changes pending review. See the deletion caveat below. The lists and
   inventory must change together, not silently exclude a new test.

Set `CI=false`, `HK_CACHE=1`, `DEVKIT_CAPACITY_PURPOSE=benchmark`. Warm each
arm separately with `mise exec -- hk check --all --verbose` on its base.
Different step names, commands and `hk.pkl` contents require different
snapshots. Before each run reset **only the disposable clone's** branches to
that arm's base, commit the same edit, and restore its snapshot to an isolated
`HK_CACHE_DIR` (empty for cold). Time `node bin/devkit.mjs land --json`
through exit, not setup or commit creation. Alternate A/B, B/A, A/B; add
reverse-order pairs for noisy or frequent changes. Record the check interval
from `checksMs` in the clone's `devkit-land.jsonl`. Match Capacity requests
by start timestamp and wait to benchmark records; do not sum overlapping
steps. Nested hooks can overwrite `HK_TIMING_JSON`.

## Paired results

70 successful pairs. A and B are median Land seconds; check shows median
configured check seconds A/B. Gain is the median of **paired** A minus B,
not the difference of the two medians. Wait is the largest individual
reservation wait in either arm, in seconds. Weight counts historical changes
represented by that row; zero marks controls. All rows except cold start warm.

| Edit | Pairs | A | B | Check A/B | Gain | Wait | Weight |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty commit | 3 | 3.00 | 3.08 | 1.76/1.85 | −0.08 | 0 | 0 |
| `AGENTS.md` only | 3 | 3.21 | 3.24 | 1.78/1.80 | −0.02 | 0 | 53 |
| Two comments before Doctor `survey` | 3 | 106.89 | 48.12 | 105.29/46.56 | +58.91 | 0.12 | 0 |
| Doctor JSON indent 2 → 4 | 4 | 118.15 | 49.98 | 116.53/48.40 | +66.81 | 25.23 | 1 |
| `doctor-standard.test.mjs` | 7 | 122.95 | 53.56 | 121.23/51.57 | +60.39 | 26.51 | 0 |
| Doctor indent and its test | 6 | 132.71 | 55.57 | 130.84/52.37 | +72.53 | 26.54 | 1 |
| `issues-publish.test.mjs` | 3 | 109.18 | 46.04 | 107.72/44.56 | +63.14 | 0.17 | 2 |
| `src/github/issues-publish.mjs` | 4 | 115.26 | 50.48 | 113.72/48.72 | +64.57 | 24.34 | 1 |
| `land.test.mjs` | 3 | 119.17 | 69.59 | 117.39/68.15 | +44.74 | 0.16 | 1 |
| `bin/devkit.mjs` | 4 | 102.12 | 105.15 | 100.72/103.79 | −2.64 | 0.30 | 17 |
| `test/helpers.mjs` | 8 | 125.52 | 132.36 | 123.54/130.24 | −4.05 | 74.62 | 6 |
| `bun.lock` spacing | 4 | 104.80 | 109.31 | 103.39/107.88 | −4.52 | 0.13 | 4 |
| `src/land/land.mjs` and `land.test.mjs` | 4 | 109.43 | 114.25 | 107.97/112.78 | −6.27 | 0.16 | 13 |
| Static `src/land/land.mjs` only | 4 | 112.40 | 112.42 | 110.81/110.96 | −2.45 | 75.42 | 20 |
| `devkit.toml` comment | 4 | 101.55 | 106.47 | 100.20/105.11 | −6.01 | 25.96 | 14 |
| Doctor indent and `land.test.mjs` | 3 | 103.12 | 106.65 | 101.72/105.28 | −3.53 | 0.15 | 0 |
| Cold `AGENTS.md` | 3 | 108.61 | 113.52 | 107.08/112.03 | −4.51 | 0.17 | 0 |

For otherwise unspecified `.mjs` edits append a comment. Replace “Work in a
numbered” with “Use a numbered” in `AGENTS.md`. One baseline attempt on the
issues test failed: five tests timed out across a 574-second host sleep.
The diagnostic rerun also crossed sleep. Awake, the identical revision
passed 538 Node tests in 36.5 seconds uncached. Repeat that pair; exclude
interrupted attempts. A trailing-space lockfile edit failed before timing;
use an extra space after `"lockfileVersion":` instead.

A ran 128 of 140 possible runtime steps, B 196 of 280. Both hit all suite
keys on the six empty/docs runs. B ran only Other 27 times and only Land
three times. In the 34 full B runs Node started first 22 times and Bun 12;
Other started Node then Bun. A's 64 misses split 32/32 by first runtime.
Median reservation waits were 79/68 ms (A/B). A full B run starts two
extra wrappers and runners. Five `capacity run` probes per runtime with
`node -e 'void 0'` or `bun -e 'void 0'` took median 192/177 ms including
admission. These are startup controls, not the whole cost of splitting:
runner setup, worker reuse and balancing across the group boundary also change.

## How much would the history save?

Use the six partial diffs' corresponding rows above (the issues source row
stands for a multi-file issues change). For the 74 broad diffs, take the
first applicable proxy in table order: `bin/devkit.mjs`, `test/helpers.mjs`,
`bun.lock`, both `src/land/land.mjs` and `test/land.test.mjs`, any remaining
`src/` change, otherwise configuration. Other Land test files do not qualify
for the two-file proxy. These are
**estimates**, not replays of historical tips. Multiply each unrounded paired
gain by its weight. Partial hits save 374.9 seconds, broad changes cost
301.8 seconds and other changes cost 0.85 seconds. Net: **72.25 seconds**
over 133 landings, or 0.54 seconds each. Using just the first three pairs
per row gives 122.83 seconds. Excluding whole pairs with any wait of at
least one second leaves at least three per row and only 16.62 seconds net.

Historical cache warmth is unknown. Using the cold control as a common proxy
for a cold start gives a loss of 600 seconds if all 133 start cold. Under a
uniform mix the sign flips at roughly 11% cold (3% without long waits).
Even one fewer favorable Doctor change can erase most of the warm advantage.
Do not treat these thresholds as observed hit rates.

## Coverage and failure probes

- Compare [Node discovery](https://nodejs.org/docs/latest-v26.x/api/test.html#running-tests-from-the-command-line)
  and [Bun discovery](https://bun.com/docs/test/discovery) with the explicit
  lists. Node includes the helper as a file; Bun treats bare arguments as
  substring filters. Node's 578 pass events (538 tests and 40 suites) matched
  by file, name and nesting; Bun's 537 JUnit cases matched by class and name,
  including multiplicities. With `HK_CACHE=0` the four steps passed 247+291
  Node and 246+291 Bun tests. No CI job consumes local cache results.
- Add a throwing test, move `land.test.mjs` to `moved.test.mjs`, then delete
  the original, each from a fresh base. The inventory rejected addition,
  move and staged deletion. Uncached A failed the addition, retained all
  tests on move and lost 21 per runtime on deletion. **Unstaged deletion**
  still appeared in the index: inventory plus both Land steps passed with
  only 226/225 tests. Filtering inventory entries by filesystem existence
  rejected that deletion in a follow-up probe. This fix was not timed.
- Restore the warm B snapshot for each fault and compare with uncached A.
  Throw at module load in the helper, CLI or static Land module (exempt the
  `capacity` invocation so it can start tests). Both arms failed each fault.
  Shared edits invalidated all four steps in the passing controls; on failure
  hk can abort siblings or block successors, so a failed run alone does not
  prove all four executed. Change Doctor's `schemaVersion` to 999 or remove
  the first TOML fence marker in `docs/reference/configuration.md` read by
  `reference.test.mjs`: both arms failed. The Doctor retry still failed.
- [Bun `--changed=HEAD`](https://bun.com/blog/bun-v1.4) passed both broken
  working trees: three tests in one file for Doctor, zero for the reference.
  An import graph misses subprocess and filesystem reads. [Sharding](https://bun.com/docs/test/parallel)
  distributes files, not their cache dependencies.
- **New stale pass:** in `test/land.test.mjs` add an assertion that reads
  `../src/doctor/standard.mjs` relative to `import.meta.url` and matches
  `/schemaVersion: 1/`. Warm B's four steps and inventory. Insert a second
  space after that colon without changing behavior. B passed from the warm
  snapshot; `HK_CACHE=0` failed the new assertion. The original `src/**`
  covers that read. A file inventory cannot detect a new dependency inside
  an existing test. This is additional risk beyond the [existing cache gaps](land-selection.md#separate-existing-gaps-from-new-ones).

Keep the broad keys. Reconsider only if the change mix or CLI dependency
boundary changes enough to pay for maintaining the lists, cross-group reads,
cache probes and discovery guard together.
