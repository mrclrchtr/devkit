# Can Land skip runtime tests for a benchmark report?

**Keep the full check.** A report-only change is cheap to check in isolation,
but a new reader can make the same selection unsafe without changing any
path rule. This [#107](https://github.com/mrclrchtr/devkit/issues/107)
pilot compares candidates offline. It does not change Land, standalone
verification or [CI parity](../adr/0003-ci-runs-the-land-checks.md).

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
