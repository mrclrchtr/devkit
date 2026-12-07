# devkit

Shared tooling and standards for our repositories: workflow commands for
trunk-based development with Git worktrees, a shared set of Git hooks, and a
Renovate preset.

- **Work in Numbered Worktrees.** One command creates a worktree with its
  dependencies installed; another removes it safely.
- **Land on `main` only what passed.** `devkit land` rebases the branch, runs
  the checks on the final commits, and fast-forwards local `main`. Any failure
  leaves `main` unchanged.
- **One set of rules, locally and in CI.** The Hook Baseline checks commit
  messages, scans for secrets, and keeps commits read-only; CI runs the same
  checks as a landing.

## Requirements

devkit assumes the standard stack of [mise](https://mise.jdx.dev),
[hk](https://hk.jdx.dev), GitHub Actions, and Conventional Commits
([ADR 0001](https://github.com/mrclrchtr/devkit/blob/main/docs/adr/0001-standard-stack.md)). The package manager (pnpm, Bun,
or npm) and the runtime (Node.js ≥ 22.12 or Bun) are the repository's choice.

## Setup

The agent skill `setup-devkit` sets up a new repository on the devkit standard
and aligns an existing one. It surveys the mise configuration, the package
manager's release cooldown, the devkit dependency and `devkit.toml`, `hk.pkl`,
the Renovate configuration, the agent workflow in `AGENTS.md` or `CLAUDE.md`,
and the CI checks. It shows each deviation, asks before it removes or replaces
existing behavior, applies the changes, and runs each area's check.

Install it with the [skills CLI](https://github.com/vercel-labs/skills) and
invoke it by name (`/setup-devkit`); it is user-invoked only:

```sh
npx skills add mrclrchtr/devkit --skill setup-devkit
```

To set up by hand, install the package and follow the sections
[Hook Baseline](#hook-baseline), [CI](#ci), and [Renovate](#renovate) below:

```sh
pnpm add -D @mrclrchtr/devkit   # or: bun add -d @mrclrchtr/devkit
```

## Daily workflow

```sh
# 1. Create the next Numbered Worktree, ../<repository>-wtN, on a branch of the same name.
pnpm exec devkit worktree add

# 2. Work and commit there. The hooks check each commit message and the staged files.

# 3. Land the branch on local main: rebase, check, fast-forward.
pnpm exec devkit land --expect 2 -- "mise exec -- hk check --all --quiet"

# 4. Push main, then remove the worktree from the main checkout.
git push
pnpm exec devkit worktree remove <N>
```

- **`--expect <n>`** stops unless exactly `n` commits are ahead of `main`, so
  unrelated work never lands by accident.
- **The check** after `--` runs on the rebased tip. `hk check --all` is also
  what CI runs, so a landing passes or fails as CI does.
- **A second landing** in the same repository waits until the first one ends.
- **Closed issues.** After the landing, `devkit land` prints a
  `gh issue close` command for each issue the landed commits close
  (`Closes #8`) and a command that lists the open issues it blocks, which
  get a comment on what shipped.

[`devkit land`](docs/reference/land.md) describes every step and option.

## Commands

| Command | Purpose |
| --- | --- |
| [`devkit worktree add`](docs/reference/worktree.md) | Create the next Numbered Worktree and install its dependencies. |
| [`devkit worktree remove <N>`](docs/reference/worktree.md) | Remove a worktree and its branch; refuses uncommitted or unlanded work. |
| [`devkit worktree behind`](docs/reference/worktree.md) | Warn when local `main` has commits the current branch lacks. |
| [`devkit land`](docs/reference/land.md) | Land the current branch on local `main` after the checks passed. |
| [`devkit commit-msg <file>`](docs/reference/commits.md#devkit-commit-msg) | Check one commit message; the `commit-msg` hook runs it. |
| [`devkit commits check`](docs/reference/commits.md#devkit-commits-check) | Check the commits of a range against the repository's hooks, as CI does. |
| [`devkit docs links`](docs/reference/docs-links.md) | Check the links and repository paths in Markdown files. |
| [`devkit github run watch`](docs/reference/github.md#devkit-github-run-watch) | Wait for a GitHub Actions run and print its result in one line. |
| [`devkit github run failures`](docs/reference/github.md#devkit-github-run-failures) | Print the failure excerpts of a failed run. |
| [`devkit release prepare`](docs/reference/release.md#devkit-release-prepare) | Prepare a release in the working tree: version, draft notes, manifests. |
| [`devkit release plan`, `create`, `publish`](docs/reference/release.md) | The release steps that CI runs for a pushed Release Commit. |
| `devkit --version` | Print the installed devkit version. |

`devkit` without arguments prints every command with its options.

[CHANGELOG.md](CHANGELOG.md) lists the changes of each version, breaking
changes first with their migration steps.

## Configuration

A repository may override devkit's defaults in an optional `devkit.toml` at its
root; without the file, the defaults apply. A command-line option overrides the
file, and an unknown table or key is an error.

```toml
[land]
# Local-only files that do not block landing.
allow-dirty = [".pi/settings.json"]

[worktree]
# Shell commands that run in a new worktree after the dependency install.
setup = ["cp \"$DEVKIT_MAIN_WORKTREE/.env.local\" .env.local"]
```

[Configuration](docs/reference/configuration.md) lists every key.

## Hook Baseline

The Hook Baseline is the hk configuration that every repository using devkit
shares, released as a Pkl package:

- **pre-commit** only checks and never rewrites a file: merge conflict
  markers, large files, trailing whitespace, and secrets (gitleaks) in the
  staged files. `hk fix` applies fixes.
- **commit-msg** checks the message against the
  [commit-message rules](docs/reference/commits.md#commit-messages):
  Conventional Commits with a few additions. The repository needs no
  commitlint configuration of its own.
- **pre-push** scans every pushed commit for secrets.
- **post-checkout, post-merge, post-rewrite** run the repository's install
  command, so `node_modules` follows the lockfile.

The repository's `hk.pkl` imports the baseline and passes its install command:

```pkl
amends "hk:/Config.pkl"

import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

steps = devkit.steps
hooks = devkit.hooks("pnpm install --frozen-lockfile")
```

It needs hk 2.15.0 or newer and gitleaks, both pinned in mise. Install the Git
hooks with `hk install --mise`, and again after an update of the baseline that
adds a hook.

[Hook Baseline](docs/reference/hook-baseline.md) shows how to add steps and
hooks, override a baseline step, and what the baseline replaces in an existing
repository.

## CI

A repository's CI runs the checks of `devkit land` on every pull request and
push to `main`:

```yaml
- name: Check the commits
  env:
    FROM_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}
    TO_SHA: ${{ github.event.pull_request.head.sha || github.sha }}
  run: mise exec -- pnpm exec devkit commits check --from "$FROM_SHA" --to "$TO_SHA"
- name: Run hk checks
  run: mise exec -- hk check --all
```

[CI](docs/reference/ci.md) has the complete job, including the checkout with
the full history that `devkit commits check` needs.

## Renovate

`.github/renovate.json` extends devkit's preset:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>mrclrchtr/devkit"]
}
```

It groups routine updates, applies a seven-day minimum release age, and
proposes each new Hook Baseline in its own pull request. The repository's own
`packageRules` override the preset's.
[Renovate preset](docs/reference/renovate.md) lists what it sets.

## Updating

Renovate proposes each new version of `@mrclrchtr/devkit` and of the Hook
Baseline. Apply the wrapper or `hk.pkl` changes that the release notes name in
the same pull request. [CHANGELOG.md](CHANGELOG.md) lists the npm releases, and
[pkl/CHANGELOG.md](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md) those of the Hook Baseline.

## Contributing

[CONTRIBUTING.md](https://github.com/mrclrchtr/devkit/blob/main/CONTRIBUTING.md) describes how to work on devkit itself and
how it is released.
