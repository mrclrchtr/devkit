# devkit

devkit gives a repository one workflow for trunk-based development with Git
worktrees: work in isolated worktrees, land on `main` only what passed the
checks, and run the same checks in the Git hooks and in CI. It ships as an npm
package with the `devkit` command, a shared hk configuration, and a Renovate
preset.

## What devkit solves

| Problem | With devkit |
| --- | --- |
| Several tasks or coding agents work in one checkout and overwrite each other's files. | Each task gets its own **Numbered Worktree** `../<repository>-wtN`, created with its dependencies installed by one command. |
| A branch passed its checks, but `main` moved since, and the merged result is broken. | **`devkit land`** rebases onto local `main` and repeats checks if new commits prevent a fast-forward. |
| Two landings at the same time check against a `main` that the other one changes. | A second landing waits until the first one ends. |
| CI and local check definitions drift apart. | CI runs the full shared checks: `devkit commits check` and `hk check --all`. |
| Every repository maintains its own hooks, commitlint configuration, and secret scan. | The **Hook Baseline** is one shared hk configuration: commit-message rules, a secret scan (gitleaks), and file checks. The repository adds its own steps. |
| Dependency updates are configured differently in every repository. | One **Renovate preset** groups routine updates and applies a seven-day minimum release age. |

```mermaid
flowchart TD
  A["devkit worktree add: Numbered Worktree with dependencies"] --> B["Commit: hooks check the message and the staged files"]
  B --> C["devkit land: rebase onto main and check the final commits"]
  C -->|"a check fails"| B
  C -->|"all checks pass"| D["Local main is fast-forwarded"]
  D --> E["git push: CI runs the same checks"]
```

## Requirements

devkit assumes the standard stack of [mise](https://mise.jdx.dev),
[hk](https://hk.jdx.dev), GitHub Actions, and Conventional Commits
([ADR 0001](https://github.com/mrclrchtr/devkit/blob/main/docs/adr/0001-standard-stack.md)),
and a trunk named `main`. The package manager (pnpm, Bun, or npm) and the
runtime (Node.js ≥ 26.15.0 or Bun) are the repository's choice. A repository
without `package.json`, such as a Gradle or Maven project, pins Node.js and
devkit in mise instead
([Hook Baseline](docs/reference/hook-baseline.md#without-packagejson)).

## Quick start

### With the setup skill (recommended)

The agent skill `setup-devkit` sets up a new repository and aligns an existing
one. Install it with the [skills CLI](https://github.com/vercel-labs/skills)
and invoke it by name in your coding agent (`/setup-devkit`); it is
user-invoked only:

```sh
npx skills add mrclrchtr/devkit --skill setup-devkit
```

It surveys the repository, shows each deviation from the standard, asks before
it removes or replaces existing behavior, applies the changes, and runs each
area's check. Beyond the steps below, it aligns the package manager's release
cooldown and the agent workflow in `AGENTS.md` or `CLAUDE.md`, and it moves
existing hooks, commitlint configuration, and CI jobs onto the standard.

### By hand

The examples use pnpm; with Bun or npm, replace the install command and
`pnpm exec`.

**1. Pin hk and gitleaks in `mise.toml`** and add the task that installs the
Git hooks. The Hook Baseline needs hk 2.15.0 or newer:

```toml
[tools]
hk = "2.15.0"
gitleaks = "8.30.1"

[tasks.hooks]
description = "Install git hooks (via hk, using mise)"
run = "hk install --mise"
```

**2. Install devkit** as a devDependency:

```sh
mise install
pnpm add -D --save-exact @mrclrchtr/devkit   # or: bun add -d --exact @mrclrchtr/devkit
```

**3. Create `hk.pkl`**, which imports the Hook Baseline and passes the
repository's frozen install command (`pnpm install --frozen-lockfile`,
`bun install --frozen-lockfile`, or `npm ci`):

```pkl
amends "hk:/Config.pkl"

import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

steps = devkit.steps
hooks = devkit.hooks("pnpm install --frozen-lockfile")
```

Replace `X.Y.Z` with the latest Hook Baseline release, which this command
prints:

```sh
git ls-remote --tags --refs https://github.com/mrclrchtr/devkit.git 'pkl-v*' | sed 's|.*refs/tags/pkl-v||' | sort -V | tail -1
```

[Hook Baseline](docs/reference/hook-baseline.md) shows how to add the
repository's own steps and hooks, such as lint and tests in the `check` hook,
and what the baseline replaces in an existing repository.

**4. Install the Git hooks and run the checks:**

```sh
mise run hooks
mise exec -- hk check --all
```

Run `mise run hooks` again after an update of the baseline that adds a hook.

Set `HK_QUIET=1` in the environment of coding agents (hk 2.16.0 or newer), for
example in the agent harness's settings: a passing hook then prints nothing,
where it otherwise puts every step into the agent's context on each commit. A
failing step still prints its diagnostics, the fix hint, and the path of
`output.log`. A human's terminal keeps the progress output;
`git config --local hk.quiet true` would quiet it too.

**5. Run the checks in CI**, on every pull request and push to `main`:

```yaml
- name: Check the commits
  env:
    FROM_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}
    TO_SHA: ${{ github.event.pull_request.head.sha || github.sha }}
  run: mise exec -- pnpm exec devkit commits check --from "$FROM_SHA" --to "$TO_SHA"
- name: Run hk checks
  env:
    HK_CACHE: "0"
  run: mise exec -- hk check --all
```

[CI](docs/reference/ci.md) has the complete job, including the checkout with
the full history that `devkit commits check` needs.

**6. Extend the Renovate preset** in `.github/renovate.json`:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>mrclrchtr/devkit"]
}
```

It also proposes each new Hook Baseline in its own pull request. The
repository's own `packageRules` override the preset's;
[Renovate preset](docs/reference/renovate.md) lists what it sets.

Commit the setup, then start with the [daily workflow](#daily-workflow).

## Daily workflow

```sh
# 1. Create the next Numbered Worktree, ../<repository>-wtN, on a branch of the same name.
pnpm exec devkit worktree add

# 2. Work and commit there. The hooks check each commit message and the staged files.

# 3. Land one commit with land.check configured in devkit.toml.
pnpm exec devkit land

# 4. Push main, then remove the worktree from the main checkout.
git push
pnpm exec devkit worktree remove <N>
```

- **Rebase.** Run every check a rebase can invalidate inside land. If an
  earlier review or check requires the current base, pass `--no-rebase`.
- **Multiple commits.** Preview with `devkit land --dry-run` and pass
  `--expect <n>` for the number you intend to land. The default is one.
- **The check** comes from [configuration](#configuration) or a command
  after `--`. Use `mise exec -- hk check --all --quiet` to match CI.
- **A second landing** in the same repository waits until the first one ends.
- **Closed issues.** After landing, comment on each issue named by a closing
  keyword (`Closes #8`) with the outcome and its impact. `devkit land` prints
  the commands to close each issue and list the open issues it blocks, which
  get a comment on what shipped.

[`devkit land`](docs/reference/land.md) describes every step and option.

## Commands

Where supported, `--json` prints one final JSON document, `--jsonl` streams
one JSON event per line, and `--compact` suppresses check logs without hiding
progress or the result. See [CLI output](docs/reference/output.md) for supported
formats and compatibility notes, or each command's `--help` for available options.

| Command | Purpose |
| --- | --- |
| [`devkit doctor`](docs/reference/doctor.md) | Diagnose local configuration, tools, hooks and GitHub authentication. |
| [`devkit status`](docs/reference/worktree.md) | Show local changes, the relation to main and overlaps with sibling worktrees. |
| [`devkit worktree list`](docs/reference/worktree.md) | List worktrees, branches and local changes. |
| [`devkit worktree setup`](docs/reference/worktree.md) | Repeat dependency installation and setup in a numbered worktree. |
| [`devkit worktree add`](docs/reference/worktree.md) | Create the next Numbered Worktree and install its dependencies. |
| [`devkit worktree remove <N>`](docs/reference/worktree.md) | Remove a worktree and its branch; refuses uncommitted or unlanded work. |
| [`devkit worktree behind`](docs/reference/worktree.md) | Warn when local `main` has commits the current branch lacks, and name the files they share with it. |
| [`devkit land`](docs/reference/land.md) | Land the current branch on local `main` after the checks passed. |
| [`devkit capacity run`, `status`, `stats`](docs/reference/capacity.md) | Coordinate participating local checks with Pitchfork and compare profiles. |
| [`devkit land stats`](docs/reference/land.md#devkit-land-stats) | Summarize local landing times and outcomes across worktrees. |
| [`devkit commit-msg <file>`](docs/reference/commits.md#devkit-commit-msg) | Check one commit message; the `commit-msg` hook runs it. |
| [`devkit commits check`](docs/reference/commits.md#devkit-commits-check) | Check the commits of a range against the repository's hooks, as CI does. |
| [`devkit docs links`](docs/reference/docs-links.md) | Check the links and repository paths in Markdown files. |
| [`devkit github issues publish`](docs/reference/github.md#devkit-github-issues-publish) | Publish and verify a batch of sub-issues with dependencies. |
| [`devkit ci inspect`](docs/reference/github.md#devkit-ci-inspect) | Inspect a GitHub Actions job, compare attempts and trace hk checks. |
| [`devkit ci stats`](docs/reference/github.md#devkit-ci-stats) | Compare GitHub Actions job and step timings. |
| [`devkit github run watch`](docs/reference/github.md#devkit-github-run-watch) | Wait for a GitHub Actions run and print its result in one line. |
| [`devkit github run failures`](docs/reference/github.md#devkit-github-run-failures) | Print the failure excerpts of a failed run. |
| [`devkit release prepare`](docs/reference/release.md#devkit-release-prepare) | Prepare a release in the working tree: version, draft notes, manifests. |
| [`devkit release plan`, `create`, `publish`](docs/reference/release.md) | The release steps that CI runs for a pushed Release Commit. |
| `devkit --version` | Print the installed devkit version. |
| `devkit --help`, `devkit <command> --help` | Print every command with its options, the commands of a group, or the options of one command; `-h` is short for `--help`. |

`devkit` without arguments prints every command with its options, as `devkit --help` does.

[CHANGELOG.md](CHANGELOG.md) lists the changes of each version, breaking
changes first with their migration steps.

## Configuration

A repository may override devkit's defaults in an optional `devkit.toml` at its
root; without the file, the defaults apply. A command-line option overrides the
file, and an unknown table or key is an error.

```toml
[land]
# With this default, run devkit land without a trailing command.
check = "mise exec -- hk check --all --quiet"

# Local-only files that do not block landing.
allow-dirty = [".pi/settings.json"]

[worktree]
# Shell commands that run in a new worktree after the dependency install.
setup = ["cp \"$DEVKIT_MAIN_WORKTREE/.env.local\" .env.local"]
```

[Configuration](docs/reference/configuration.md) lists every key.

## Hook Baseline

The Hook Baseline is the hk configuration that every repository using devkit
shares, released as a Pkl package and imported by the repository's `hk.pkl`
([Quick start](#by-hand), step 3):

- **pre-commit** only checks and never rewrites a file: merge conflict
  markers, large files (only additions from Hook Baseline 2.3.2 on), trailing
  whitespace, and secrets (gitleaks) in the staged files. The marker check
  runs even outside a merge, including when `devkit land` runs it after a
  rebase. `hk fix` applies fixes.
- **commit-msg** checks the message against the
  [commit-message rules](docs/reference/commits.md#commit-messages):
  Conventional Commits with a few additions. The repository needs no
  commitlint configuration of its own.
- **pre-push** scans every pushed commit for secrets.
- **post-checkout, post-merge, post-rewrite** run the repository's install
  command, so `node_modules` follows the lockfile; a repository without
  `package.json` leaves them out.

[Hook Baseline](docs/reference/hook-baseline.md) describes each hook and how
to extend or override it.

## Updating

Renovate proposes each new version of `@mrclrchtr/devkit` and of the Hook
Baseline. Apply the wrapper or `hk.pkl` changes that the release notes name in
the same pull request. [CHANGELOG.md](CHANGELOG.md) lists the npm releases, and
[pkl/CHANGELOG.md](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md) those of the Hook Baseline.

## Contributing

[CONTRIBUTING.md](https://github.com/mrclrchtr/devkit/blob/main/CONTRIBUTING.md) describes how to work on devkit itself and
how it is released.
