# Conditions for omitting checks in Land

[ADR 0007](0007-reviewed-land-inputs.md) accepts reviewed input declarations
instead of proof that changed files cannot affect a check, but only where
CI independently runs the full checks without local result reuse on pull
requests and pushes to `main`. The safeguards below still apply.

CI and Land share check definitions, not necessarily the same selection.
This replaces only the equal-coverage rule in [ADR 0003](0003-ci-runs-the-land-checks.md).
Each repository must separately review and opt into any narrower Land policy;
this decision approves no omissions.

## Conditions for a narrower Land check

- CI keeps the full commit range checks, `hk check --all` and its separate
  jobs. Standalone verification stays unchanged. Land keeps commit checks,
  secret scans, pre-commit, per-commit commands and Git safeguards regardless
  of the final tree diff.
- For each omission, document the evidence, how new dependencies invalidate
  it and how the policy fares against full checks and deliberate failures. A path match alone is not
  evidence. In the [pilot](../benchmarks/land-selection.md), adding a test
  that read a report title made a later report-only edit fail that test.
- Recompute the minimum under the Land Lock after every rebase or retry
  against the verified base and final tip, including deletions and both
  sides of renames. Callers may add checks, never subtract from the minimum.
- Unknown paths, uncertain comparisons, unresolved dependencies or changes
  to rules or check definitions require trusted coverage at least as strong
  as the previous full Land check. A change cannot authorize its own shortcut.
  Stop if mandatory coverage cannot be established. Restore full checks on
  any coverage gap; do not defer it to CI.

## Local reuse of test results

Devkit selects all supported runtime suites in Land. For local result
reuse, we accept reviewed, explicit hk cache inputs instead of proof that
no future test can read another file. This applies to standalone local
checks too. Update the inputs with the reader, as required by the
[testing standards](../../CODING_STANDARDS.md#tests).

A missed input can leave a stale pass on local `main`. We accept that risk:
CI independently runs the full check with `HK_CACHE=0` on pull requests
and pushes to `main`. This does not authorize path-based omissions in Land.

## Considered Options

[ADR 0003](0003-ci-runs-the-land-checks.md) required identical coverage to
prevent independently maintained CI commands from drifting away from hooks.
Keeping one set of definitions still prevents that drift without requiring
every local run to pay for demonstrably unrelated work. We rejected
unconditional path filters because CI may discover the mistake only after
the change has reached local `main`.
