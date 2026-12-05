# Changelog

## [1.1.0](https://github.com/mrclrchtr/devkit/compare/v1.0.0...v1.1.0) (2026-12-05)

devkit can release a Pkl package as a second Release Unit next to the npm packages, and the Renovate preset updates the Hook Baseline import.

### devkit release

* With `pkl = "<dir>"` in the `[release]` table of `devkit.toml`, the PklProject in that directory becomes the Release Unit `pkl`, with `pkl-vX.Y.Z` tags, the Release Commit `chore(pkl): release X.Y.Z`, and the changelog `<dir>/CHANGELOG.md`. Without the key, releases work as before.
* `devkit release prepare --unit pkl` drafts the version and notes from the commits that change the unit's directory only. With `pkl` set, the npm unit skips commits that change only that directory; a commit that changes both counts for both.
* `devkit release plan` writes the additional output `unit` (`npm` or `pkl`).
* `devkit release create` tags a pkl Release Commit and attaches the four files of `pkl project package` to its GitHub release, which stays a draft until all files are uploaded and never becomes "Latest". A rerun uploads only what is missing.
* `devkit release publish --check` builds and checks the Pkl package of a pkl Release Commit before the tag consumes the version; without `--check` it publishes nothing for the pkl unit.
* The first changelog section of a unit without an earlier tag links its release instead of a broken compare link. A repository that enables the pkl unit drops the `pkl-` prefix in its `cliff.toml` heading as it drops `v` (see the README).

### Renovate preset

* The preset updates the Hook Baseline import (`package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/…`) in a repository's `hk.pkl` from the `pkl-v*` releases, without the cooldown, in its own pull request without automerge, because a new Hook Baseline can change what a repository's hooks reject. ([#20](https://github.com/mrclrchtr/devkit/issues/20))

## [1.0.0](https://github.com/mrclrchtr/devkit/compare/v0.1.0...v1.0.0) (2026-12-04)

devkit grows from `devkit land` into the shared toolkit of our repositories: new commands for releases, worktrees, commit messages, Markdown links, and CI failures, an optional `devkit.toml`, a shared Renovate preset, and a stricter `devkit land`.

### ⚠ BREAKING CHANGES

* **land:** In a repository with `hk.pkl`, `devkit land` now runs the read-only steps of the hk pre-commit hook on every file the branch changes and fails when one fails. Such a repository needs `mise` and `hk` wherever it lands, including CI. Migration: fix what `hk run pre-commit --check --from-ref main --to-ref HEAD` reports on open branches, and drop steps from your check command that only repeat the pre-commit hook.

### devkit release

* `devkit release prepare` picks the next version from the commits since the last tag (or `--version`), sets it in `package.json` and in the packages that `release.packages` names, and drafts the first `CHANGELOG.md` section with git-cliff. Preparing an untagged version again keeps the curated notes and drafts only the new commits.
* `devkit release plan` turns a GitHub Actions event into a plan (checks, release, or publish) and refuses a malformed Release Commit or a version whose tag sits at another commit.
* `devkit release create` tags a verified Release Commit and creates the GitHub release from the first `CHANGELOG.md` section. A rerun creates only what is missing and never moves a tag.
* `devkit release publish` packs and checks every package before the first publish, then publishes exactly the checked tarballs to npm, dependencies first. `--check` stops after the checks, so CI can run it before the tag consumes the version. Versions already on npm are skipped, so a rerun finishes a partial publish.
* New `[release]` keys in `devkit.toml`: `packages`, `package-changelogs`, `pack`, and `verify`.

### devkit land

* After the fast-forward, `land` prints the `gh issue close` commands for the issues that the landed commits close, because GitHub closes them only on push. With `[land] remove-labels` in `devkit.toml`, it also prints the `gh issue edit --remove-label` commands. It runs none of them. ([#8](https://github.com/mrclrchtr/devkit/issues/8))
* The revert guard no longer mistakes moved code for a revert. It now also refuses a branch that adds back lines that a recent commit deleted or that reverses a rename, and the user's diff settings no longer hide a revert. ([#5](https://github.com/mrclrchtr/devkit/issues/5))
* `--each` runs without the Git variables that `git rebase --exec` exports in a linked worktree, so a test that runs `git` in a fixture repository no longer reaches the real one. ([#11](https://github.com/mrclrchtr/devkit/issues/11))
* `--each` and `--failure-pattern` default to the `[land]` table of `devkit.toml`.
* With `hk.pkl`, commit messages are checked through `hk run commit-msg` via mise, so the check no longer depends on installed Git hooks.

### devkit worktree

* `devkit worktree add` creates the next numbered worktree (`<repository>-wtN`), trusts its mise configuration, installs dependencies from the lockfile, and runs the `[worktree] setup` commands.
* `devkit worktree remove <N>` refuses to remove a worktree that has uncommitted changes, unmerged commits, or a process working in it (`--force` overrides the first two), runs the `[worktree] teardown` commands, and deletes the worktree and its branch.

### More commands

* `devkit commits check` checks every commit message of a range against the repository's `commit-msg` hook. CI can replace its shell loop with one call.
* `devkit docs links` checks relative links, heading anchors, and repository paths in inline code of Markdown files. `[docs] ignore` and `absent-paths` in `devkit.toml` tune it.
* `devkit github run failures [<run-id>]` prints the failure excerpts of a workflow run's failed jobs. Without an ID it takes the newest failed run of `HEAD`.

### Configuration

* An optional `devkit.toml` at the repository root sets the defaults of the commands. A command-line option overrides it, and an unknown table or key is an error. Parsing it adds devkit's first runtime dependency, `smol-toml`.
* Every command now says when it runs outside a Git repository instead of failing with a bare `fatal: not a git repository`.

### Renovate preset

* `default.json` is a shared Renovate preset. Extend it with `"extends": ["github>mrclrchtr/devkit"]`. It sets labels, the time zone, a seven-day minimum release age (except for `@mrclrchtr/devkit` and security updates), and groups for routine updates, GitHub Actions, hk, Biome, and Terraform. It is read from `main`, so changes reach repositories without a release.

### Releases of devkit

* devkit is now released by CI: a pushed Release Commit is verified, tagged, and published to npm through trusted publishing. `v*` tags are protected and never move.
