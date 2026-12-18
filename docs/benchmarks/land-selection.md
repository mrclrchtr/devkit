# Can Land skip runtime tests for a benchmark report?

**Keep the full check.** A report-only change is cheap to check in isolation,
but a new reader can make the same selection unsafe without changing any
path rule. This [#107](https://github.com/mrclrchtr/devkit/issues/107)
pilot now reports path-only candidates in [Land](../reference/land.md#shadow-comparison)
using `land.shadow-path` and `land.shadow-steps`. The stricter replay below
remains offline. Neither changes the check, standalone verification or CI coverage.
[ADR 0006](../adr/0006-land-check-coverage.md) permits a narrower Land check
only with evidence that this path-only comparison cannot provide.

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
hk check --all -S test -S test-node22 -S test-bun -v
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
