# Contributing to devkit

`README.md` is for the users of devkit; `docs/reference/` describes every
command, option, and `devkit.toml` key. `CODING_STANDARDS.md` holds the rules
a review checks, and `GLOSSARY.md` the terms.

## Development

```sh
mise install                   # pinned tools from mise.toml
bun install --frozen-lockfile  # dependencies
mise run hooks                 # install the hk Git hooks
node --test                    # or: bun test
hk check --all                 # all CI checks except the commit check and the online workflow audit
```

For local full checks, put a Pitchfork build with [foreground reservations](https://github.com/jdx/pitchfork/commit/027692308f84a9385d4e5b11c1872c827ba60b60)
on `PATH`. The 2.39.0 release predates that commit, so use a local build
until a release includes it. [Configure a positive Pitchfork CPU
budget](docs/reference/capacity.md#opt-in) and verify it with
`node bin/devkit.mjs capacity status`. An uncached Node suite requests
8 units and Bun requests 2. A budget of 10 lets them run together but
queues a second Node suite. This controls starts, not CPU use. CI and
direct test commands run without a reservation. To compare worker counts or
count Git and Node starts, see [test benchmarks](docs/benchmarks/local-checks.md#compare-devkit-test-workers).

`hk check --all` skips the tests and the `terraform` step when they passed
before with the same declared inputs in this worktree. When changing what
a test reads, [update its cache inputs](CODING_STANDARDS.md#tests).
Run `HK_CACHE=0 hk check --all` for a fresh check, as CI does.

When running `setup-devkit` here, keep the CLI and Hook Baseline local.
`node bin/devkit.mjs doctor --standard` checks consumer repositories, so
it reports the missing npm dependency and versioned Pkl import even when
this checkout matches both releases. Do not install devkit into itself.

`hk.pkl` imports the [Hook Baseline](docs/reference/hook-baseline.md) from
`pkl/hk.pkl` by relative path and adds devkit's own steps, so its hooks run
every change of the module before it is released. devkit is not in its own
`node_modules`, so its `hk.pkl` runs the `commitlint` step as
`node bin/devkit.mjs commit-msg`. The pre-commit hook only checks; `hk fix`
applies the fixes. The Git hooks run
`bun install --frozen-lockfile --no-progress` after branch switches, merges
(including `git pull`), and rebases, so `node_modules` follows `bun.lock`.

### Testing hk steps

For a step defined in the root [hk.pkl](hk.pkl), put its tests on the step
and run them by name, for example `hk test --step test-status-message`.
Add that invocation to `hook-baseline-tests` before it switches to the
scratch configuration so the tests also run in CI.

For a shared step, put its tests in [pkl/hk.pkl](pkl/hk.pkl). The scratch
configuration imports only the Hook Baseline, so it tests the shared steps
without devkit's local overrides. Run both sets with
`hk check --all -S hook-baseline-tests`.

## Releasing

devkit releases itself with its own `devkit release` commands, as two Release
Units with their own versions: the npm package `@mrclrchtr/devkit` (tags
`vX.Y.Z`) and the Pkl package `devkit` of the Hook Baseline (tags
`pkl-vX.Y.Z`). The maintainer prepares and pushes a Release Commit of one
unit, and CI tags it and creates the GitHub release; for the npm unit it then
publishes to npm, for the pkl unit the release carries the package files.
[docs/release.md](docs/release.md) describes the steps of both units, the
rules, and what to do when a step fails; the `release` skill walks an agent
through them.

The `setup-devkit` skill lives in `skills/setup-devkit/`; the npm package does
not ship it.
