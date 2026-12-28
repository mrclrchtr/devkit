# Can Land skip runtime tests for a benchmark report?

**Keep the full check.** A report-only change is cheap to check in isolation,
but a new reader can make the same selection unsafe without changing any
path rule. This [#107](https://github.com/mrclrchtr/devkit/issues/107)
pilot now reports path-only candidates in [Land](../reference/land.md#shadow-comparison)
using `land.shadow-path` and `land.shadow-steps`. The stricter replay below
remains offline. Neither changes the check, standalone verification or CI coverage.
[ADR 0006](../adr/0006-land-check-coverage.md) permits a narrower Land check
only with evidence that this path-only comparison cannot provide.

## Reviewed inputs: cold wins, frequent stops

[Issue #112](https://github.com/mrclrchtr/devkit/issues/112), `9cfb4aa`:
**retain full verification**. Skipping both suites saved about 100 seconds
on a cold text edit but nothing on a warm one. The trial policy would have
stopped 31 of 57 local landings, compared with ten possible shortcuts.
This is a recommendation, not an activated policy. Earlier experiments below
predate [reviewed inputs](../adr/0007-reviewed-land-inputs.md).

### Trial boundary and cost

In a disposable clone, append this trial to `devkit.toml` on the base, not
on the branch under test. Keep the existing full command. Only the two
runtime suites differ; Terraform, repository-wide links, diagnostics,
package checks, hooks and secret scans stay in place.

```toml
[land.selection]
implementations = ["bin/", "src/", "tools/", "pkl/", "bun.lock", "bunfig.toml", "tsconfig.json"]
inputs = ["test/", "infra/"]
covers = ["text"]

[land.selection.checks.text]
paths = ["AGENTS.md", "docs/benchmarks/local-checks.md", "docs/reference/capacity.md", "docs/reference/land.md", "skills/setup-devkit/SKILL.md"]
run = "mise exec -- hk check --all --quiet --skip-step test --skip-step test-bun"
```

Match each successful local Land record from the update to `147dfc8`
through `9cfb4aa` to the unique `main` reflog update within two seconds
of completion. Compare the previous and new trees with `--no-renames`.
Of 57 matches, ten changed only listed files: three each for the skill,
`AGENTS.md` and the capacity guide, one for the Land guide. One capacity
edit also changed the benchmark report; none changed just the report.
The two fastest of the ten checks took 1.8 and 2.0 seconds. These are
opportunities, not ten proven savings.

Across all 57, 20 left the tracked suite inputs unchanged. Compare the
paths and blob IDs for the [declared inputs](../../hk.pkl) with previous
successful tips in this window. Three had a match in the same worktree
(1.8–3.5 s), nine only elsewhere and eight nowhere (71–250 s across the
last two groups). This estimates reuse, not observed hits: standalone
checks, eviction and capacity waits are not controlled. The [hk key](https://hk.jdx.dev/configuration.html#cache)
includes the working directory. Sharing just the cache directory does not
solve those nine cases.

Eight landings touched built-in runner files. The trial raises that to 31:
`bin/devkit.mjs` imports the CLI commands, including Doctor, and launches
links and capacity; `tools/` runs package and diagnostics checks; Pkl,
lockfiles and tool configuration affect execution. The directory prefixes
are conservative, not a claim that every source file is essential. Even
one approved text path still incurs the runner restrictions. Neither
`--full` nor a replacement after `--` can bypass them. A runner migration
requires [removing selection separately](../reference/land.md#reviewed-check-selection),
then reviewing and restoring it after the migration. The 31 stops are a
replay with continuous opt-in, not 31 independent migration cycles.

### Paired runs

Use Node 26.15.1, Bun 1.5.0, hk 2.18.0, Pkl 0.33.2 and OpenTofu 1.13.12
on macOS arm64. Install dependencies, providers and hooks. Mark runs with
`DEVKIT_CAPACITY_PURPOSE=benchmark`. Warm an isolated `HK_CACHE_DIR` with
the full command on the trial base. Restore a copy of that snapshot before
each run. In `AGENTS.md` replace “Work in a numbered” with “Use a numbered”.
Run `node bin/devkit.mjs land --json --plan` first. All three plans chose
`text`. For the rebase case, first advance the clone's `main` with two
comment lines in `src/doctor/standard.mjs`. Use the **post-plan** tip for
both arms. For the other-worktree case use a second checkout of the same
base with the first checkout's cache snapshot.

Reset only the disposable clone's branches to the same base and tip between
attempts. Run Land with selection, then with `--full`, then reverse the order.
All twelve passed. Seconds below include Land overhead; the separate plan
is not timed, so the rebase row excludes the rebase itself.

| Text edit | Full Land | Selected Land | Longest capacity wait in full runs |
| --- | ---: | ---: | ---: |
| Warm | 4.12 / 4.01 | 5.81 / 4.04 | none |
| Other worktree | 117.89 / 138.79 | 4.10 / 4.06 | 0.13 / 32.94 |
| After rebase | 106.31 / 106.70 | 4.12 / 4.11 | 0.14 / 0.08 |

Capture [hk timings](https://hk.jdx.dev/logging.html#a-run-is-slow) in
separate command replays on the same tips: set `HK_TIMING_JSON` outside
the checkout, use `--verbose` instead of `--quiet` for text pairs and
check for `passed before, unchanged`. Nested hooks can overwrite the file;
keep only outer reports with `docs-links`. Do not add overlapping steps.
The table shows one outer report per case in seconds, not a breakdown of
the Land samples above. A dash means intentionally omitted.

| Check | Wall | Node | Bun | Terraform | Links |
| --- | ---: | ---: | ---: | ---: | ---: |
| Unchanged warm | 1.77 | hit | hit | hit | 0.18 |
| Warm text | 1.62 | hit | hit | hit | 0.24 |
| Warm selected | 1.60 | — | — | hit | 0.24 |
| Other worktree | 96.39 | 35.77 | 96.30 | 1.27 | 0.28 |
| Other selected | 1.64 | — | — | 0.87 | 0.23 |
| After rebase | 97.65 | 36.01 | 97.58 | hit | 0.20 |
| Rebased selected | 1.66 | — | — | hit | 0.22 |
| Two comment lines | 120.06 | 40.81 | 119.99 | hit | 0.25 |
| JSON indentation | 103.36 | 39.11 | 103.28 | hit | 0.18 |

For the source controls, independently insert two comment lines before
`survey` (the original `b42f6b5` comments are already present), or change
its JSON indentation from two to four spaces. Both plans **stopped** on
`src/doctor/standard.mjs`. There is no valid reduced run. Full hk wall
samples were 120.11 / 132.73 and 103.41 / 98.64 seconds respectively;
the unchanged warm control took 1.82 / 1.82. Actual Land without the trial,
using a separately warmed snapshot at `9cfb4aa`, passed in 97.72 and
97.48 seconds. Both suites key `src/**`; Bun spanned nearly the whole
check. Skipping independent checks would not remove that work. Do not
classify comments. Consider independently cacheable suites for source
edits, or investigate safe cross-worktree reuse for text edits separately.

### Failure probes and rollback

The suite readers in `test/reference.test.mjs` and `test/hook-baseline.test.mjs`
use the configuration and Hook Baseline references, not these five paths.
Skill tests use fixtures. Neither suite required the five working copies:
repeat the [reader probe](#probe-for-readers-in-the-four-proposed-omissions)
with all five unreadable and only `-S test -S test-bun`; both passed with
`HK_CACHE=0` (95.78 s). That does not exclude Git or optional reads.

| Change in the clone | Observed selection and result |
| --- | --- |
| Edit `AGENTS.md` plus `README.md`, or move `AGENTS.md` to `MOVED.md` | Uncovered path forced full; both normal and forced runs passed. |
| Delete the Land guide or rename its Machine output heading | `text` and forced full both failed `docs-links` on an incoming link from the README or GitHub guide. |
| Edit policy or a declared infrastructure input alongside text | Both plans required full. Changing `hk.pkl` instead stopped planning. |
| Advance the input policy during a check | The existing `reselects against the new main` integration test passed: selected first, full on retry. |
| Add a test requiring `AGENTS.md` to contain “Work in a numbered” | Adding the reader planned full. Both runtimes passed on the base and failed directly after the text edit. With the reader already on the base and stale declarations, `text` landed the broken edit; forced full with no matching suite result rejected it. Moving `AGENTS.md` from `paths` to `inputs` restored a full plan. |

The last case violates the reader-update requirement. On a gap, stop
using the shortcut, require full verification with `HK_CACHE=0` (full
alone still reuses passes), and remove the affected selection before
repairing the runner. Update both the suite cache inputs and Land policy
with the reader and rerun the failure probes before reconsidering opt-in.
Do not defer a known gap to CI. CI and standalone verification are unchanged.
For separate consumer evaluations require the first published Devkit release
containing `4131637`; no such tag existed at evaluation time (latest
`v5.3.0`). Verify the released version before adoption.

## Observed opportunities

Of 29 local Land attempts through `494edfa`, 28 landed and one failed its
check. Each success matched exactly one local `main` reflog update in the
two seconds before completion. We verified that the previous tip was an
ancestor and compared those two trees with rename detection disabled.
This is a local time correlation, not evidence Land can use for selection.

Three successes changed only [the report](local-checks.md). Their configured
checks took 125.7, 112.5 and 111.9 seconds. A fourth changed the glossary
too and did not qualify. The three runs total 350.1 seconds, an upper bound
on time removable from those checks, **not savings**. They were clustered
updates to one report. No cache-hit information was available for them.

In a [separate paired comparison](https://github.com/mrclrchtr/devkit/issues/107#issuecomment-7755886634)
on `b27545a` with hk 2.16.0 and its result cache disabled, the full command
took 129.3 seconds. Omitting only the three runtime suites and Terraform
took 2.2 and 2.1 seconds before and after that run. Those measurements
exclude the Land Lock, rebase and hooks.

## Failure probes

In a disposable clone at `494edfa`, with hk caching disabled:

1. Add a tracked Markdown file linking to the report. The reduced check
   passes. Delete the report. The retained repository-wide `docs-links`
   step rejects the broken link in the unchanged file.
2. Restore the report. Commit a test that reads it and asserts that its
   title starts with `# Coordinating local checks`. Both the reduced check
   and the focused Node test pass. Change only the title to
   `# Local checks across worktrees`. The reduced check still passes;
   the Node test fails. The new reader was already in the base, so looking
   for test changes in the landing alone misses it.

## Probe for readers in the four proposed omissions

A new reader need not mention the report by name. To find a hard dependency
on its contents, make the file unreadable while keeping its directory entry.
Run this from the root of a **disposable clone** with dependencies installed,
the pinned tools on `PATH` and a passing full check as a control. Use an
unprivileged account. The probe temporarily changes permissions, not Git
contents. Discard the clone afterwards.

```bash
(
  set -eu
  report=docs/benchmarks/local-checks.md
  test -f "$report" && test ! -L "$report" && test -r "$report" || exit 1
  trap 'chmod u+r "$report"' EXIT
  chmod u-r "$report"
  node -e '
    try { require("node:fs").readFileSync(process.argv[1]); process.exitCode = 1 }
    catch (error) { if (error.code !== "EACCES") throw error }
  ' "$report"
  HK_CACHE=0 hk check --all --quiet -S test -S test-node22 -S test-bun -S terraform
)
```

At `f0102f5`, the four steps passed in 116.7 seconds with hk 2.16.0.
Disabling the hk cache forces execution and avoids confusing the cache's
own whole-tree reads with the commands' reads. The link checker deliberately
reads Markdown, so it belongs in the control, not this probe.

A Node read using a path assembled at runtime and a read in a Bun child
both failed with `EACCES`. But a reader that caught that error returned its
default, and `git show HEAD:docs/benchmarks/local-checks.md` still returned
the title. A pass cannot rule out either dependency. A failure needs a
control too: on macOS, denying reads with `sandbox-exec` instead caused a
Land Lock test to time out even in isolation. That test passed with file
permissions alone. **Neither probe renews the reviewed comparison point.**

## Setup skill: keep all three runtime suites

The offline pilot also covers [setup-devkit](../../skills/setup-devkit/SKILL.md).
Only that file changed from `99b7fb6` to `dc5e09f`. Land's full check passed
in 312.4 seconds. All three suites ran. The 217.3 seconds the last suite
waited for capacity overlap the earlier suites; they are not extra time.
At the time, the skill matched `[!.]*` in the shared hk cache inputs.

To repeat the reader probe above, use a disposable clone at `dc5e09f`, set
`report=skills/setup-devkit/SKILL.md` and omit `-S terraform` from the
selection. With hk 2.16.0 the Node read failed with `EACCES` and all three
uncached suites passed.

Then commit a Node test that reads `git show HEAD:skills/setup-devkit/SKILL.md`
and expects the heading `# Set up devkit`. That test passed even with the
working copy unreadable. Restore permissions and commit only a heading
change to `# Configure devkit`. The skill's link check passed but the test
failed. Excluding the skill from the cache key could reuse the passing
result from the commit that introduced the reader. The permission probe
cannot detect this dependency.

We kept all three suites in Land but later changed local result reuse.
The suites use fixture skills, so the real skill is outside the declared
inputs. Adding the reader above now requires adding its input in the same
change. See [ADR 0006](../adr/0006-land-check-coverage.md#local-reuse-of-test-results)
for the accepted risk and CI backstop.

## Local suite cache: what invalidates a pass?

With hk 2.16.0, run this twice in the same worktree and look for
`passed before, unchanged` on each suite. The first run may already be warm.

```sh
hk check --all -S test -S test-bun -v
```

| Revision | Distinct files hashed across the suites | Warm hits | Warm elapsed |
| --- | ---: | ---: | ---: |
| `eeef095` (broad glob) | 154 | 3/3 | 0.2 s |
| `25bfe23` (declared inputs) | 92 | 3/3 | 0.1 s |

Count distinct paths in the verbose SHA256 messages. These are individual
suite-only runs, not a speedup estimate. The benefit is retaining hits
after unrelated edits. Verbose output shows current inputs, not which
part of a previous key changed.

### Isolate one change at a time

Export `eeef095` with `git archive` and initialize a disposable repository.
Replace `bin/devkit.mjs` with the counting stand-in from `test-suite-cache`
in `hk.pkl`, writing counts to an ignored file in each worktree rather
than under `.git` (a file in linked worktrees). Commit the fixture, set
`CI=false` and `HK_CACHE=1`, and use an isolated cache directory. Warm all three steps, then change one input,
rerun and restore the baseline before the next probe. Each of these gave **0/3 hits**:

- Edit the skill or `AGENTS.md`, or add an untracked, non-ignored `notes.tmp`.
- Edit the configuration reference or add a source file.
- Run in a second worktree at the same commit with the same `HK_CACHE_DIR`.
  [hk's key](https://github.com/jdx/hk/blob/v2.16.0/src/step/result_cache.rs)
  includes the working directory. Sharing the cache directory is not enough.

Restoring the original files in the first worktree gave **3/3 hits**.
At `25bfe23`, run `hk check -S test-suite-cache hk.pkl` to verify that
editing a skill and adding notes retain the hits, while edits to the
configuration reference, source or mise overrides rerun all three suites.

### Check the declared dependencies

At `eeef095`, export only the following paths with `git archive` into
a temporary directory. Copy the installed dependencies there, initialize
a fresh Git repository and commit the exported files so Git cannot read
the original history. Run the suite command above with `HK_CACHE=0`.

- `bin/`, `src/`, `test/`, `package.json`, `bun.lock`, `bunfig.toml`, `.gitignore`
- `hk.pkl`, `devkit.toml` (required for capacity reservations), `pkl/hk.pkl`
- [Configuration](../reference/configuration.md) and
  [Hook Baseline](../reference/hook-baseline.md), both read by tests

All three suites passed with 89 tracked files and no real skills. This
checks one revision, not every future dependency. The 89 files are not
the cache input list: `testInputs` also tracks toolchain configuration
and pins. [Review new readers](../../CODING_STANDARDS.md#tests) when
they are added. CI runs without cached results.

## Can numbered worktrees share test results?

**Keep the current per-worktree behavior.** In [#202](https://github.com/mrclrchtr/devkit/issues/202),
sharing saved about two minutes per pair under load, but also hid a real
failure in a fresh checkout. The nine historical matches above are still
potential opportunities, not a count of lost hits.

### Compare full Land in two directories

At `6de55f3` use the [paired runs](#paired-runs) toolchain in a disposable
clone with three numbered worktrees. Give each its own installed dependencies
and providers. Install hooks, set `DEVKIT_CAPACITY_PURPOSE=benchmark` and
use a fresh `HK_CACHE_DIR` per variant, shared across its worktrees. Do not
move or edit result entries.

- **Control:** unmodified `hk.pkl`.
- **Trial only:** in `test` and `test-bun`, set `dir` to a template rendering
  the same absolute temporary directory (`"{{ '' }}/absolute/path"`). Prefix
  each suite command with `cd "$WT_ROOT" && `, exporting `WT_ROOT=$PWD`
  before invoking hk or Land, not in the step's `env`. Reset it in the
  nested `test-suite-cache` fixture after entering its scratch repository.
  Verify the actual working directories with a counting stand-in first.
  Never use this configuration for verification: the caller can redirect
  execution without changing the key.

For each variant warm **only** `mise exec -- hk check --all -S test -S test-bun -v`
in worktree 1. Commit a paragraph in `AGENTS.md` per attempt and run
`node bin/devkit.mjs land --json` in worktree 2 (control then trial) and 3
(trial then control). At each switch, commit the variant change on the
clone's `main` after branching so Land rebases onto it. The resulting
suite inputs match that variant's warm run. Keep every other check enabled.

| Worktree and variant | Land (s) | Node execution / wait (s) | Bun execution / wait (s) |
| --- | ---: | ---: | ---: |
| 2 control | 133.04 | 36.65 / 93.89 | 114.97 / 0.07 |
| 2 trial, rebased | 3.58 | hit | hit |
| 3 trial | 3.88 | hit | hit |
| 3 control, rebased | 159.65 | 40.69 / 116.42 | 115.17 / 0.07 |

All four landed. Match `elapsedMs` and capacity request timestamps in
`devkit-land.jsonl` under the common Git directory to `executionMs` and
`waitMs` in [capacity history](../reference/capacity.md#devkit-capacity-stats).
The controls launched both suites; neither trial reserved capacity. Confirm
both trial hits in separate verbose suite replays (`skipping, this check
already passed`). Waits overlap execution: do not sum columns or extrapolate
these two differences to an idle machine. Warming still took about 109 s
of Bun execution in each variant.

### A false pass with the real suites

In worktree 2 after the trial, move `node_modules/vitest` outside the tree
without changing `bun.lock`. Repeat the suite command: **2/2 hits, exit 0**.
With `HK_CACHE=0` it exited 1: the [Vitest fixture](../../test/vitest.test.mjs)
links the installed package into a temporary project and could not load
`vitest/vitest.mjs`. Repeat in a fourth linked worktree at the trial base,
before any local suite run: again 2/2 hits. Both `node --test test/vitest.test.mjs`
and `bun test test/vitest.test.mjs` failed there and passed after restoring
Vitest. These were suite checks, not a claim that every other Land step
would accept a broken install.

### Separate existing gaps from new ones

Repeat with the `test-suite-cache` stand-in from [hk.pkl](../../hk.pkl)
in two linked worktrees per variant. Log the suite and current directory
outside the keyed files. Use `CI=false`, isolated caches and the verbose
suite command above. For failure probes make the stand-in exit nonzero on
the specified condition and compare with `HK_CACHE=0`. Except for Vitest
above these are synthetic readers, not claims about current tests.

| Probe | Control | Trial |
| --- | --- | --- |
| Warm A, first identical B | 0/2 hits | 2/2 hits |
| Edit `AGENTS.md` after warming B | 2/2 | 2/2 |
| Separately edit a source file, configuration reference or `mise.local.toml`, or rebase onto new source | 0/2 | 0/2 |
| Require branch `main` in A, then check another branch in B | fails | false pass |
| Require tool version 1, resolve version 2 from B's `PATH` instead | fails | false pass |
| After a hit in B, change an ignored dependency, ignored local file or inherited failure flag | false pass | false pass |
| Fail twice on new inputs, or kill both running checks and retry | both rerun | both rerun |
| Start cold in both trees concurrently, then repeat B | both run, then 2/2 | both run, then 2/2 |
| Change keyed source during delayed checks, restore after completion | 0/2 on retry | 0/2 on retry |
| Change an ignored file after both readers read it but before exit | false pass on retry | false pass on retry |

[hk's runner](https://github.com/jdx/hk/blob/v2.18.0/src/step/runner.rs)
recomputes the key before recording success. [Atomic publication](https://github.com/jdx/hk/blob/v2.18.0/src/step/result_cache.rs)
prevents partial entries, not duplicate work or stale reads outside the key.
The [documented inputs](https://hk.jdx.dev/configuration.html#cache) do not
verify actual tools, parent or global mise settings, or ignored installations.
A tracked pin is not evidence that two installations match. Even within one
worktree, force `HK_CACHE=0` when those assumptions change.

### Why not share yet?

The trial exploits the rendered [step directory](https://hk.jdx.dev/configuration.html#step-dir-string),
not a supported worktree mode. [hk 2.19.0](https://github.com/jdx/hk/blob/v2.19.0/src/step/result_cache.rs)
still keys the directory. [Content-based reuse of resolved configuration](https://github.com/jdx/hk/pull/1044)
is a precedent for falling back when inputs are unknown, not result sharing.
[Turborepo](https://turborepo.dev/docs/crafting-your-repository/caching#git-worktree-cache-sharing)
shares local caches natively but adds a second task and input model without
solving installation drift. A fixed checkout would need isolated staging and
synchronization and would no longer test the caller's installation. A custom
cache would duplicate invalidation, concurrency and cleanup logic.

Do not extend [ADR 0006's local trade-off](../adr/0006-land-check-coverage.md)
to accepting another checkout's installation or trusting arbitrary writers.
Revisit only with supported opt-in sharing among trusted worktrees of one
clone, equivalent tools and installations, and reviewed path, Git and
environment dependencies. Run the suites whenever equivalence is uncertain.
Keep full Land coverage and uncached CI; no consumer changes.

## Replay a candidate without skipping checks

Run this Bash probe from the repository root with two committed revisions.
The fixed comparison point is the unmodified pilot tree. Both revisions
must match it everywhere except the report. This deliberately rejects
unrelated changes too: it measures how quickly the evidence expires.
Do not advance the comparison point without reviewing readers again.

```bash
report_candidate() (
  reviewed=494edfa592830d7eb2c74b2986a1e17b00f8069e
  report=docs/benchmarks/local-checks.md
  base=$(git rev-parse --verify --end-of-options "$1^{commit}") || exit 1
  tip=$(git rev-parse --verify --end-of-options "$2^{commit}") || exit 1
  git merge-base --is-ancestor "$base" "$tip" || exit 1
  for rev in "$base" "$tip"; do
    entry=$(git ls-tree "$rev" -- "$report") || exit 1
    case "$entry" in "100644 blob "*) ;; *) exit 1 ;; esac
    git diff --quiet --no-ext-diff --no-renames --ignore-submodules=none \
      "$reviewed" "$rev" -- . ":(exclude)$report" || exit 1
  done
  git diff --quiet --no-ext-diff "$base" "$tip" -- "$report"
  test "$?" = 1
)

if report_candidate main HEAD; then
  echo "Report-only candidate; still run full verification"
else
  echo "Outside pilot or uncertain; still run full verification"
fi
```

In the clone the probe accepted a title-only edit on the pilot tree.
It rejected the same edit on the base with the new reader, a rename,
a mixed change, identical trees and an unresolved revision. Adding this
document itself changes the comparison tree. The probe is not a lasting
allowlist: it cannot establish that tools, environment or untracked inputs
are unchanged. Do not use it as a Land override.

## Terraform alone: no-go

[Issue #110](https://github.com/mrclrchtr/devkit/issues/110) tested just the
`terraform` omission at `cc12d54`. A real OpenTofu assertion can depend on
this report. Neither Git comparison below establishes what the local tools
can read. Keep full verification and revisit
[#111](https://github.com/mrclrchtr/devkit/issues/111) before building a
selector: there is no approved omission to implement. This experiment says
nothing about the inputs of `test`, `test-node22` or `test-bun`; retain all three.

### What runs and what can change it

1. After pre-commit, `src/land/land.mjs` runs the configured `devkit.toml`
   command through the shell: `mise exec -- hk check --all --quiet`.
   `hk.pkl` extends hk's bundled configuration and imports its builtins and
   `pkl/hk.pkl`. The `terraform` step runs `bun run --silent terraform:check`.
   `package.json` maps that to `mise run terraform-check`.
2. `mise.toml` sets a dummy `TF_VAR_state_passphrase` and runs
   `tofu fmt -check -recursive infra`, then, with `-chdir=infra/env/prod`,
   `init -backend=false -lockfile=readonly -input=false`, `validate -no-color`
   and `test -no-color`. Formatting reaches beyond the root module. Init
   resolves `../../modules/github` and `integrations/github` 6.13.0 with
   `.terraform.lock.hcl`. The tests mock GitHub, not the filesystem.
   [Test discovery](https://opentofu.org/docs/cli/commands/test/) includes
   the root and `tests/`, including `tests/github.tftest.hcl`; account for
   new tests, variable files, overrides and any new module sources too.
3. On macOS arm64, the host supplied mise 2026.12.9. The project pins hk
   2.16.0, Pkl 0.33.1, OpenTofu 1.13.11 and the Bun package
   `1.4.5-canary.20261126.1` (the binary reported `1.4.6-canary.1+e13b16bc7`).
   Check resolution against `mise.toml` and `mise.lock`, not just version strings.

[hk's cache inputs](https://hk.jdx.dev/configuration.html) are `infra/**`,
`package.json`, `mise.toml` and `mise.lock`. They key results, not access:
ignored files are excluded and nothing confines a [file read](https://opentofu.org/docs/language/functions/file/)
to those globs. Review the launcher, Pkl imports, Bun configuration, installed
scripts and tool resolution too. [mise merges local, ancestor and global configuration](https://mise.jdx.dev/configuration.html).
The shell environment, `PATH`, Git objects, symlinks, untracked files,
[OpenTofu arguments and data directory](https://opentofu.org/docs/cli/config/environment-variables/),
CLI configuration, installed providers and registry availability are not
fixed by comparing tracked trees. For example, `TF_CLI_ARGS_test` can change
test discovery without a commit. There is no enforced input boundary here.

### Paired title experiment

In a disposable clone at `cc12d54` with dependencies and providers installed,
commit only the title replacement from the failure probe above. On a second
branch from `cc12d54`, first insert this block inside `main_only_moves_forward`
in `infra/env/prod/tests/github.tftest.hcl` and commit it as the new base:

```hcl
  assert {
    condition     = var.repository != "" && startswith(file(join("/", ["../../..", "docs", "benchmarks", "local-checks.md"])), "# Coordinating local checks")
    error_message = "Unexpected report title."
  }
```

The variable reference is required for a valid assertion. Confirm the reader
passes on the original title with `HK_CACHE=0 mise exec -- hk check --all --quiet -S terraform`
(it did), then commit the same title edit. On each edited tip run, in order:

```bash
time HK_CACHE=0 mise exec -- hk check --all --quiet --skip-step terraform
time HK_CACHE=0 mise exec -- hk check --all --quiet
```

| Base | Without Terraform | Full configured check |
| --- | --- | --- |
| `cc12d54` | pass, 126.4 s | pass, 121.6 s |
| Same tree plus reader | pass, 137.4 s | fail, 1.3 s: `Unexpected report title.` |

These are single wall-clock samples, not Land durations or a speed estimate.
The failure stopped the full run early. No saving was observed in the passing
pair. The second pair falsifies selection by the landing diff alone.

### Warm Terraform cache

**The full check passed with a stale Terraform result.** At `5137542`,
only the assertion added for the experiment above read the report. This
demonstrates a risk for undeclared inputs, not an existing dependency on
that title.

Use a disposable clone on macOS arm64 with mise 2026.12.10, hk 2.16.0,
Pkl 0.33.1, Bun 1.4.6-canary.1 (e13b16bc7), Node 26.15.0, OpenTofu 1.13.11
and the locked GitHub provider 6.13.0. Install dependencies with
`bun install --frozen-lockfile`. Commit the assertion above as the base.
Keep the same checkout and cache directory throughout:

```bash
export CI=false HK_CACHE=1 HK_CACHE_DIR="$(mktemp -d)"
mise exec -- hk config dump  # verify cache_dir and empty skip lists
HK_CACHE=0 mise exec -- hk check --all --quiet -S terraform
mise exec -- hk check --all --quiet
```

The focused check passed (exit 0). During warm-up, a debug log showed
`$ bun run --silent terraform:check`, but inherited debug logging broke
an unrelated hook baseline test. The full check passed without file
logging. Repeat the last command for each row below. For both passing
rows, also repeat with `-v` instead of `--quiet` and `HK_QUIET` unset to
see hk's decision. Commit each edit separately.

| Tree | HK_CACHE | Exit | Terraform evidence |
| --- | --- | --- | --- |
| Unchanged base | 1 | 0 | `passed before, unchanged` |
| Change only the title to `# Local checks across worktrees` | 1 | 0 | `passed before, unchanged` |
| Same title commit | 0 | 1 | `main_only_moves_forward`: `Unexpected report title.` |
| Also prepend a comment to `infra/env/prod/tests/github.tftest.hcl` | 1 | 1 | Same assertion failed |

Both failures reported three passes and one failure. Changing the test
file invalidated the result because it matches `infra/**`; changing the
report did not. Review new file reads against `cache_inputs` before relying
on reuse. If the inputs cannot be bounded, evaluate disabling the step's
cache separately. This does not justify omitting Terraform in #111.

### How long would a review last?

Keep the report-only candidate test above separate from review validity.
Compare **both** base and tip to one independently reviewed commit, never to
just each other. For an offline alternative to the fixed tree, freeze every
tracked entry except the report and additions or edits of regular `100644`
Markdown under `docs/` or at `README.md`. This narrow relaxation tests whether
unrelated documentation churn matters. It assumes those files are not inputs;
it does not grant permission to skip. Keep the rule and its approval outside
the candidate tree. Changing the rule itself requires fresh independent review,
even if described only in Markdown.

Using the same local reflog match as above through `cc12d54` gave 33 successful
landings. Of three report-only changes, `12bf6b8` **added** the report; only
`5436e50` and `f18fb86` edited it. For each window below, start at the named
reference and do not renew it. Inspect `git diff --raw --no-renames --ignore-submodules=none <reference> <revision>`
for each endpoint, counting a landing only if both match. These are tracked-tree
survival counts, not verified skips or retrospective approvals.

| Reference | Subsequent matched landings | Fixed tree survives | Relaxed boundary survives | Report edits among survivors |
| --- | ---: | ---: | ---: | ---: |
| `ed3754a` (before the two edits) | 8 | 2 | 2 | 2 each |
| `494edfa` (original replay) | 5 | 0 | 2 | 0 each |

The windows overlap. In the first, the next matched base `b27545a` already
had 14 changed paths outside the exception. In the second, only `f0102f5`
and `4d0f525` survived the relaxation. At `60233c3` four paths required review:
`devkit.toml`, `src/config.mjs`, `src/land/land.mjs` and `test/land.test.mjs`.
To keep a current reference after every landing in that second window would
require five renewals versus two with the relaxation (also `2d96a23`). This
counts review events, not minutes; each needs the changed readers and their
transitive inputs checked again. Neither extra survivor was a report edit.

Against `cc12d54` both comparisons reject the reader base before considering
the title: the test file differs. Neither detects an external override. Under
ADR 0006, recompute under the Land Lock on every rebase or retry. Stale or
unknown evidence requires trusted full coverage, not merely the same command
string from a changed branch. Stop if that coverage cannot be established.
