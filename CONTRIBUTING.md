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

`hk check --all` skips the tests and the `terraform` step when they passed
before on the same files of the worktree (hk's `cache = true`); run
`HK_CACHE=0 hk check --all` to run them anyway.

`hk.pkl` imports the [Hook Baseline](docs/reference/hook-baseline.md) from
`pkl/hk.pkl` by relative path and adds devkit's own steps, so its hooks run
every change of the module before it is released. devkit is not in its own
`node_modules`, so its `hk.pkl` runs the `commitlint` step as
`node bin/devkit.mjs commit-msg`. The pre-commit hook only checks; `hk fix`
applies the fixes. The Git hooks run
`bun install --frozen-lockfile --no-progress` after branch switches, merges
(including `git pull`), and rebases, so `node_modules` follows `bun.lock`.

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
