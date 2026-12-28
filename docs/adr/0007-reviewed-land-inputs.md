# Land may rely on reviewed check inputs

For opt-in Land selection, we accept the same risk as for local result
caching: a reviewer may miss a file that a check reads. This changes the
evidence required by [ADR 0006](0006-land-check-coverage.md), not the
default full check. It approves no specific omission.

For each proposed omission, review the check's declared inputs against
what it reads, including indirect dependencies. Update the declaration
in the same change that adds a reader. A matching path or a cache hit
alone is not evidence. Keep ADR 0006's failure probes, per-repository
review and Land Lock safeguards. Changed rules, check definitions or
declared inputs, stale declarations and known gaps still require trusted
full coverage. Stop if that coverage is unavailable.

Only accept this risk where CI independently runs the full checks without
local result reuse on pull requests and pushes to `main`. An undeclared
dependency can let a broken change reach local `main` before CI detects it.
If one surfaces, restore full coverage for the affected check until its
inputs are corrected and reviewed.

## Considered Options

Requiring proof that a future reader cannot access an undeclared file
would rule out checks whose tools can read arbitrary paths. In the
[Terraform experiment](../benchmarks/land-selection.md#terraform-alone-no-go),
a deliberately added reader fooled both path selection and a warm cache.
[Review of the actual configuration](https://github.com/mrclrchtr/devkit/issues/123#issuecomment-7838663053)
found no comparable dependency. We accept the risk of a missed reader,
not a known missing input.
