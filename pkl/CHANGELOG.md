# Changelog

## [2.3.3](https://github.com/mrclrchtr/devkit/compare/pkl-v2.3.2...pkl-v2.3.3) (2026-12-16)

The `main-behind` warning now makes clear that falling behind local `main` does not block a commit.

### `pre-commit`

- If a commit fails, the warning directs you to the failing check. It now recommends syncing the branch that integrates the change with `main` instead of telling you to rebase the current branch. ([#102](https://github.com/mrclrchtr/devkit/issues/102))

## [2.3.2](https://github.com/mrclrchtr/devkit/compare/pkl-v2.3.1...pkl-v2.3.2) (2026-12-13)

Editing or renaming an existing large file no longer triggers the file size check.

### steps

- `check-added-large-files` checks only newly staged files during `pre-commit` and only files added in the specified Git range during range checks. Existing exclusions still apply. [#63](https://github.com/mrclrchtr/devkit/issues/63)
- Outside `pre-commit`, the step skips the size check when no range is specified, including during `hk check --all` and `hk fix`.

## [2.3.1](https://github.com/mrclrchtr/devkit/compare/pkl-v2.3.0...pkl-v2.3.1) (2026-12-08)

The `commit-msg` hook's `commitlint` step now also works when Bun runs as `node`. No repository needs to change its `hk.pkl`; supi and octalog-next take the update as is.

### commit-msg

* In a repository that runs its package scripts with Bun as `node` (`[run] bun = true` in `bunfig.toml`, or `bun --bun run`), the `commitlint` step rejected every message when it ran inside a package script, such as `devkit land` started through `bun run`, with `No commit message file found at …/undefined`. It now checks the message as under Node.js, so starting `land` outside `bun run` as a workaround is no longer needed. ([#59](https://github.com/mrclrchtr/devkit/issues/59))

## [2.3.0](https://github.com/mrclrchtr/devkit/compare/pkl-v2.2.0...pkl-v2.3.0) (2026-12-08)

The `pre-commit` hook's `main-behind` warning now points to `devkit worktree behind` for the files that `main`'s new commits share with the branch. No repository needs to change its `hk.pkl`; supi and octalog-next take the update as is.

### pre-commit

* The `main-behind` step ends its warning with `Run devkit worktree behind for the files they share with this branch.` It still prints the count and subjects in shell and needs no newer devkit; the listed files need devkit 1.6.0 or newer, where an older `devkit worktree behind` prints only the count and subjects. ([#56](https://github.com/mrclrchtr/devkit/issues/56))

## [2.2.0](https://github.com/mrclrchtr/devkit/compare/pkl-v2.1.0...pkl-v2.2.0) (2026-12-07)

The Hook Baseline now works in a repository without `package.json`, such as a Gradle or Maven project that pins devkit in mise. No repository needs to change its `hk.pkl`; supi and octalog-next take the update as is.

### commit-msg

* The `commitlint` step takes devkit from `node_modules` first and, without it there, from `PATH`, as mise puts `npm:@mrclrchtr/devkit` there. A devkit on `PATH` must be 1.4.0 or newer; an older one fails with the needed and the found version and names `mise.toml` to raise it.
* A repository with `package.json` whose `node_modules` lacks devkit now runs a devkit on `PATH`, if one answers, instead of failing. Without one, the message names both places and the error of `devkit --version`, such as a mise shim without an installed devkit.
* A devkit in `node_modules` that cannot start, such as a missing `.bin/devkit`, fails with a message that names the install command instead of the shell's bare `not found`.

### Install hooks

* `devkit.hooks(null)` leaves out the `post-checkout`, `post-merge`, and `post-rewrite` hooks, for a repository without dependencies to install. A repository that passes its install command keeps them unchanged.

## [2.1.0](https://github.com/mrclrchtr/devkit/compare/pkl-v2.0.0...pkl-v2.1.0) (2026-12-07)

The `pre-commit` hook warns when local `main` has moved past the branch, and the `commit-msg` hook names the devkit version it needs. No repository needs to change its `hk.pkl`; supi and octalog-next take the update as is.

### pre-commit

* New step `main-behind`: on a commit, it lists the commits that local `main` has and the branch lacks (the newest ten subjects) and suggests `git rebase main`, so an agent in a worktree learns early that other work has landed. It never blocks the commit; without a local `main`, as in CI, or on `main` itself, it stays silent. It runs in shell and needs no newer devkit. ([#49](https://github.com/mrclrchtr/devkit/issues/49))

### commit-msg

* The `commitlint` step checks the installed `@mrclrchtr/devkit` first. With a devkit older than 1.3.0 it fails with the needed and the installed version, and without devkit in `node_modules` it names the missing install, instead of printing devkit's usage or `not found`. `devkit commits check` and `devkit land` repeat the message. Renovate proposes the npm update and this update in separate pull requests; merge the npm update first. ([#42](https://github.com/mrclrchtr/devkit/issues/42), [#43](https://github.com/mrclrchtr/devkit/issues/43))

## [2.0.0](https://github.com/mrclrchtr/devkit/compare/pkl-v1.0.0...pkl-v2.0.0) (2026-12-06)

The `commit-msg` hook now checks messages with devkit's commitlint configuration through `devkit commit-msg`, which adds length, case, full-stop, and blank-line rules to the Conventional Commits check.

### ⚠ BREAKING CHANGES

* The `commit-msg` hook runs `node_modules/.bin/devkit commit-msg`, so it needs `@mrclrchtr/devkit` 1.3.0 or newer among the repository's dependencies. Add or raise it, for example `pnpm add -D @mrclrchtr/devkit@^1.3.0`. Without `node_modules` only this step fails; a CI job that runs `devkit commits check` through `pnpm dlx` or `npx` without installing the repository's dependencies fails too, so install them first. ([#32](https://github.com/mrclrchtr/devkit/issues/32))
* The `commit-msg` steps `check-conventional-commit` and `breaking-type` are gone; the single step is now `commitlint`. Remove overrides of the old steps and the repository's own commitlint step from `hk.pkl`:

  ```pkl
  // before
  hooks = (devkit.hooks("pnpm install --frozen-lockfile")) {
    ["commit-msg"] {
      steps {
        ["check-conventional-commit"] { ... }
        ["commitlint"] { check = "pnpm exec commitlint --edit {{commit_msg_file}}" }
      }
    }
  }

  // after
  hooks = devkit.hooks("pnpm install --frozen-lockfile")
  ```

  Remove the repository's `commitlint.config.*` and its `@commitlint/*` dependencies too; devkit ships the configuration.

### commit-msg

* A message is now rejected when it breaks a rule of [`@commitlint/config-conventional`](https://github.com/conventional-changelog/commitlint/tree/master/%40commitlint/config-conventional): a title longer than 100 characters, a description that starts in upper case or ends with `.`, or a body or footer line longer than 100 characters (lines with a URL and trailers with an email address such as `Co-authored-by:` are exempt). Put a name that starts in upper case in backticks: ``feat: `Owner` list``.
* A message without a blank line after the title is rejected, because Git would join the second line into the title.
* `!` or a `BREAKING CHANGE:` footer is still accepted only on `feat`, `fix`, `perf`, `refactor`, and `revert`; a bullet such as `* BREAKING CHANGE:` in the body still does not count.
* Comment lines, everything below the scissors line of `git commit --verbose`, and titles Git writes (`fixup!`, merges, reverts) are still skipped.

## [1.0.0](https://github.com/mrclrchtr/devkit/releases/tag/pkl-v1.0.0) (2026-12-05)

The first release of the Hook Baseline as the Pkl package `devkit`: shared commit checks, a secret scan over every pushed commit, and dependency installs after pulls and checkouts, for any repository whose `hk.pkl` imports it. It needs hk 2.15.0 or newer.

### Setup

* Import the package in a repository's `hk.pkl` and build `steps` and `hooks` from it; pass the repository's frozen-lockfile install command to `hooks`:

  ```pkl
  amends "hk:/Config.pkl"

  import "package://github.com/mrclrchtr/devkit/releases/download/pkl-v1.0.0/devkit@1.0.0#/hk.pkl" as devkit

  steps = devkit.steps
  hooks = devkit.hooks("bun install --frozen-lockfile --no-progress")
  ```

* The module imports hk's modules by `hk:` URIs, so the repository's `hk.pkl` must amend `hk:/Config.pkl` too; it then works with both hk's embedded evaluator and the `pkl` CLI.
* Override or add steps by amending them: `steps = (devkit.steps) { ... }`.

### steps

* `steps` adds `check-merge-conflict`, `check-added-large-files`, `trailing-whitespace`, and `gitleaks` over the staged content to the `check`, `fix`, and `pre-commit` hooks.

### pre-commit

* `pre-commit` only checks and fails on a file a fixer would change; it never rewrites or stashes files. Fixes run explicitly through `hk fix`.

### pre-push

* `pre-push` scans every commit of a push for secrets with gitleaks, including commits made with `--no-verify` and secrets that a later commit removes. A push that updates several refs at once fails; push them one at a time.

### commit-msg

* `commit-msg` rejects a message that is no Conventional Commit.
* `commit-msg` rejects `!` or a `BREAKING CHANGE:` footer on any type other than `feat`, `fix`, `perf`, `refactor`, and `revert`, because the marker forces a major release. Only a footer line counts: a bullet such as `* BREAKING CHANGE:` in the body is accepted.

### Install hooks

* `post-checkout` on a branch switch, `post-merge`, and `post-rewrite` after a rebase run the install command given to `hooks`, so dependencies stay in sync after pulls, merges, rebases, and branch switches.
