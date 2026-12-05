# Changelog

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
