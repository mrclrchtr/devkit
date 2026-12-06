# devkit

Shared tooling and standards for our repositories: workflow commands for
trunk-based development with Git worktrees. devkit assumes the standard stack
of mise, hk, GitHub Actions, and Conventional Commits
([ADR 0001](docs/adr/0001-standard-stack.md)); the package manager and the
runtime (Node.js ≥ 22 or Bun) are the repository's choice.

```sh
pnpm add -D @mrclrchtr/devkit   # or: bun add -d @mrclrchtr/devkit
```

## Configuration

A repository may override devkit's defaults in an optional `devkit.toml` at its
root. A command-line option overrides the file. An unknown table or key is an
error.

```toml
[land]
# Local-only files that do not block landing (Git glob pathspecs from the root).
allow-dirty = [".pi/settings.json", ".pi/supi/agents/*/profile.json"]
# Default for --each.
each = "pnpm typecheck"
# Default for --failure-pattern.
failure-pattern = '^(verify: FAIL|Full log:)'
# Labels the printed commands remove from the issues the landed commits close.
remove-labels = ["claimed"]
# Default for --timeout: minutes each step of a land may run (default 15).
timeout = 30

[worktree]
# Shell commands that run in a new worktree after the dependency install.
setup = ["cp \"$DEVKIT_MAIN_WORKTREE/.env.local\" .env.local"]
# Shell commands that run in a worktree before its removal.
teardown = ["docker compose down --volumes"]

[docs]
# Path prefixes of Markdown files that `devkit docs links` skips.
ignore = ["docs/contracts/"]
# Paths that documents name although they do not exist.
absent-paths = ["supabase/functions/.env"]

[release]
# Package directories that share the root's release version; dir/* names each
# subdirectory with a package.json. Private packages keep their version.
packages = ["packages/*"]
# Check the CHANGELOG.md in each tarball of release.packages before publishing.
package-changelogs = true
# Shell command that packs one package instead of the package manager.
pack = "node scripts/pack-staged.mjs \"$DEVKIT_PACKAGE_DIR\" --out-dir \"$DEVKIT_PACK_DESTINATION\""
# Shell command that checks one packed tarball before anything is published.
verify = "node scripts/verify-tarball.mjs \"$DEVKIT_TARBALL\""
# Directory of a PklProject released as the pkl Release Unit (pkl-vX.Y.Z tags).
pkl = "pkl"
```

## `devkit worktree`

Create and remove numbered worktrees: a linked worktree in the sibling
directory `<repository>-wtN` on a branch of the same name.

```sh
devkit worktree add [--base <ref>]
devkit worktree remove <N> [--force]
```

- **`add`** takes the next free number and branches from `main` or `--base`. It
  creates the worktree without Git hooks, trusts its mise configuration,
  installs the dependencies its lockfile names (`pnpm-lock.yaml`, `bun.lock`,
  `package-lock.json`) without rewriting it, and runs the `setup` commands of
  `devkit.toml`.
- **`remove`** stops before it changes anything when it runs inside the
  worktree, when a process has its working directory there, when the worktree
  has uncommitted changes, or when its branch has commits that `main` lacks.
  `--force` overrides the last two. It then runs the `teardown` commands and
  deletes the worktree and its branch.
- **Commands.** `setup` and `teardown` run through the shell in the worktree,
  with its mise environment, `DEVKIT_MAIN_WORKTREE` (the path of the main
  worktree), and `DEVKIT_WORKTREE_NUMBER`. A failing command stops `add` or
  `remove`.

## `devkit land`

Land the current worktree branch on local `main`, so that `main` only receives
commits that passed the checks in their final form.

```sh
devkit land [--expect <n>] [--each "<command>"] [--allow-undo] [--failure-pattern <regex>] [--retries <n>] [--timeout <min>] -- <check command...>
```

```mermaid
flowchart TD
  A["Undamaged shared Git config; clean worktree on a branch other than main"] --> B["List commits; --expect must match"]
  B --> C["Run the repository's commit-msg hook on every message and its pre-push hook over the commits"]
  C --> T["Refuse local changes in main's checkout that overlap the branch"]
  T --> L["Take the Land Lock (wait while another land holds it)"]
  L --> D["Rebase onto main (--each runs after every commit)"]
  D --> E["Refuse reverts of recent main commits, name small ones (unless --allow-undo)"]
  E --> P["Run the hk pre-commit steps on the changed files"]
  P --> F["Run the check on the rebased tip"]
  F --> G["HEAD and worktree unchanged?"]
  G --> H["Fast-forward main to the checked commit in its worktree"]
  H -->|"main moved during the check, retries left"| D
  H --> I["Print the commands that close the issues the landed commits close"]
```

Every step must pass; any failure leaves `main` unchanged.

- **Shared Git config.** A `git init` that inherits a hook's `GIT_DIR` writes
  into the config every worktree shares
  ([jdx/hk#1888](https://github.com/jdx/hk/issues/1888)): `core.bare = true`
  hides the main checkout, and a `core.worktree` other than the main checkout
  makes the fast-forward work on another folder's files. land refuses both
  before it looks for `main`'s worktree and prints the `git config` command
  that repairs each.
- **Clean worktree.** Uncommitted and untracked files block landing, so a check
  cannot pass on files that are not part of the landed commits. The refusal
  names up to 20 of them, untracked ones with the age of their modification
  time, so files that another session put there stand out. An untracked
  directory is one entry; its time changes only when entries are added to it or
  removed from it.
- **Local-only files.** `allow-dirty` in the `[land]` table of `devkit.toml`
  lists files that users keep in the worktree on purpose and never commit,
  such as personal tool settings, as Git glob pathspecs relative to the
  repository root (`*` stays within a directory, `**` crosses directories).
  An untracked file or an unstaged change to a tracked file that matches does
  not block landing; a staged change to it still does, and so does every other
  file. land names the files it keeps out of the landed commits, rebases with
  `git rebase --autostash`, which applies their changes again after the rebase
  and also after an abort, without the stash stack that all worktrees share,
  and leaves them in place whatever the outcome. The pre-commit steps and the
  check run with them in the worktree, and `--each` with the untracked ones
  only, so list only files that no check reads.
  land refuses a landing whose rebase would change one of them, that is when
  the branch or `main` changes the same path, and names it.
- **`--expect <n>`** stops unless exactly `n` commits are ahead of `main`, so
  unrelated work on the branch never lands by accident. On a mismatch it names
  the commits whose patch `main` already has under other hashes, as when `main`
  was rewritten after they landed, and suggests `git rebase main` to drop them.
- **Commits.** Each message runs through the repository's `commit-msg` hook,
  and the commits of `main..HEAD` through its hk `pre-push` hook, as in
  [`devkit commits check`](#devkit-commits-check), so commits made with
  `--no-verify` meet the repository's own rules, and the Hook Baseline scans
  every commit for secrets. It warns, as `devkit commits check` does, about a
  breaking commit that counts for several Release Units.
- **Main's checkout.** Uncommitted and untracked files in the worktree that
  has `main` checked out stop the landing before the rebase when the branch
  changes the same paths, because `git merge --ff-only` would refuse them after
  the checks; the error names the paths. Changes to other paths stay and do
  not block.
- **Land Lock.** One land per repository runs from the rebase to the
  fast-forward; another land waits, printing which branch, worktree, and
  process holds the lock, again every minute. The lock is the file
  `devkit-land.lock` in the Git common directory
  (`git rev-parse --git-common-dir`), shared by all worktrees. Every land
  releases it when it ends, also when it fails. A land takes over the lock of a
  process that no longer runs, or whose process ID now belongs to a process
  that started after the lock was taken (`ps -o lstart`). The lock only saves checks: the
  fast-forward still refuses a `main` that moved, so a lost race never lands an
  unchecked commit.
- **`--timeout <min>`** (default 15) limits each step that runs while land
  holds the Land Lock: the rebase (with `--each`, the limit applies once per
  commit), the pre-commit steps, and the check. A step that runs longer gets
  SIGTERM and, 10 seconds later, SIGKILL; land stops with `main` unchanged and
  releases the lock, so a hung test does not block every later land. Each step
  runs as its own process group and session, so the signals reach every
  process it started, and the step has no terminal to prompt on. Land forwards
  SIGINT, SIGTERM, and SIGHUP to the group, so Ctrl-C still stops it. Decimals
  are allowed (`--timeout 0.5`).
- **Rebase.** A conflict or a failing `--each` command aborts the rebase and
  leaves the branch as it was; the error names the conflicting files or the
  failing commit.
- **`--each "<command>"`** runs a fast check after every rebased commit
  (`git rebase --exec`), so every landed commit passes it, not only the tip.
  It runs without the repository-local Git variables (`git rev-parse
  --local-env-vars`, except the config overrides `GIT_CONFIG_PARAMETERS` and
  `GIT_CONFIG_COUNT`) that `git rebase --exec`
  exports in a linked worktree, so a test that runs `git` in a fixture
  repository does not reach this one.
- **Revert guard.** A branch built on a `main` that moved (for example squashed
  with `git reset --soft main` or amended onto it) carries the reverse of
  `main`'s new commits. If the branch reverses at least 80 % of the lines (at
  least 10) that one of the last 30 `main` commits added, deleted, or changed
  in total, land stops: it deletes the lines the commit added or adds back the
  lines it deleted, in the same file. A reversed line does not count when the branch adds (or deletes)
  the same text at another place that reverses no recent commit, so moving
  recent code passes and moving it back does not. Lines with fewer than three
  letters or digits, such as `}`, do not count, and neither does a line deleted
  and added in the same file. The comparison ignores rename detection and the
  user's diff settings. Below the threshold land does not stop: when the
  branch reverses every countable line of a recent `main` commit, it prints a
  notice with the commit and its files before the checks run, because a
  deliberate one-line fix is what a later branch undoes without knowing.
  `--allow-undo` permits an intended revert and silences the notice.
- **Pre-commit steps.** In a repository with `hk.pkl`, land runs
  `hk run pre-commit --check --from-ref main --to-ref HEAD` through mise: the
  read-only steps of the pre-commit hook on every file the branch changes, so
  commits made with `--no-verify` meet them too. The Hook Baseline's gitleaks
  step scans only the staged content there; the `pre-push` hook above scans the
  commits. The check command need not repeat these steps.
- **Check.** A single argument runs through the shell (`-- "a && b"`); several
  arguments run as one program without a shell. Its output streams; on failure
  the error repeats the last 20 lines, or only the lines matching
  `--failure-pattern`. land runs the check on every landing and keeps no
  results, because only the check knows what it reads besides the tree (env
  files, local services, tool versions). To skip work that already passed on
  the same files, name a check that reuses its own results: hk steps with
  [`cache = true`](https://hk.jdx.dev/configuration.html) (and `cache_inputs`
  for what they read beyond their files), or a script that reruns only what
  did not pass on an unchanged tree.
- **Defaults.** `--each`, `--failure-pattern`, and `--timeout` default to the `[land]` table
  of `devkit.toml`; the check is named on every call, because it depends on the
  change.
- **Fast-forward.** `main` moves to the exact commit that was checked, in the
  worktree that has `main` checked out. If it fails because local changes in
  its checkout that appeared during the check overlap the branch, the error
  names the paths.
- **`--retries <n>`** (default 1): when `main` moved during the check, for
  example by a `git pull` in its checkout, land prints the commits that arrived
  and starts again at the rebase, so the checks pass on the new `main` before it
  moves; it stops as usual on a conflict, a revert, or a failed check. After `n`
  retries it stops with the commits that arrived; `--retries 0` stops at the
  first move.
- **Closed issues.** GitHub closes an issue that a closing keyword names
  (`Closes #8`, `fixes: owner/repo#8`, `Resolves https://github.com/owner/repo/issues/8`)
  only when the commit is pushed. After the fast-forward, land prints a
  `gh issue close` command for each issue the landed messages close; with
  `remove-labels` in `devkit.toml`, each is followed by
  `gh issue edit --remove-label` for those labels.
  It does not run them, so it needs neither `gh` nor the network. Without
  closing keywords it prints nothing more.

Examples:

```sh
devkit land --expect 2 --each "pnpm typecheck" -- pnpm verify
devkit land -- "bun run lint && bun run test"
```

## `devkit commit-msg`

Check one commit message file against the shared commit-message rules with
commitlint. The [Hook Baseline](#hook-baseline)'s `commit-msg` hook runs it on
every commit, and [`devkit commits check`](#devkit-commits-check) and
[`devkit land`](#devkit-land) through that hook on every message of their
range.

```sh
devkit commit-msg <file>
```

### Commit messages

The rules are devkit's commitlint configuration
(`src/commits/commitlint.config.mjs`); a repository needs no commitlint
configuration or `@commitlint/*` dependency of its own:

- **config-conventional.** The rules of
  [`@commitlint/config-conventional`](https://github.com/conventional-changelog/commitlint/tree/master/%40commitlint/config-conventional):
  a Conventional Commits title of at most 100 characters whose description
  starts in lower case and ends without `.`, and body and footer lines of at
  most 100 characters, except lines with a URL and trailers with an email
  address such as `Co-authored-by:`. Put a name that starts in upper case in
  backticks: ``feat: `Owner` list``.
- **Blank line after the title.** An error, not a warning: without it Git
  joins the second line into the title.
- **Breaking marker.** `!` or a `BREAKING CHANGE:` footer only on `feat`,
  `fix`, `perf`, `refactor`, and `revert`, because git-cliff turns the marker
  into a major release. Only a line that starts with the token counts; a bullet
  such as `* BREAKING CHANGE:` does not.

commitlint skips comment lines, everything below the scissors line of
`git commit --verbose`, and the titles Git writes, such as `fixup!`, merges,
and reverts.

## `devkit commits check`

Check the commits of a range against the repository's hooks: every message
against the `commit-msg` hook, and the range against the hk `pre-push` hook,
where the [Hook Baseline](#hook-baseline) scans every commit for secrets. The
hooks are the single source of the rules: the standard rules are the steps of
the Hook Baseline, and a repository adds its own rules as further steps of the
hooks.

```sh
devkit commits check --from <commit> [--to <commit>]
```

- **Range.** Every non-merge commit in `<from>..<to>`; `--to` defaults to
  `HEAD`. When `--from` is not a commit in the checkout, as the all-zero
  previous tip of a new branch's push, only the `--to` commit is checked
  (`<to>^..<to>` for the `pre-push` hook, none for a root commit).
- **commit-msg.** In a repository with `hk.pkl` each message runs through
  `hk run commit-msg` with mise, which needs no installed Git hooks; otherwise
  through `git hook run --ignore-missing commit-msg`.
- **pre-push.** In a repository with `hk.pkl` the range runs through
  `hk run pre-push --from-ref <from> --to-ref <to>` with mise, as a push of
  these commits would. Without `hk.pkl`, or when `hk.pkl` has no `pre-push`
  hook, it warns and runs none.
- **Release Units.** With more than one Release Unit (`release.pkl` in
  `devkit.toml`), it warns about a breaking commit that counts for several of
  them, because each unit gets a major release; usually one commit should
  carry the breaking change of one unit. git-cliff decides with each unit's
  path filter, as `devkit release prepare` does. When git-cliff fails or
  `devkit.toml` is invalid, it warns and checks none.
- **Errors.** It reports the rejections of both hooks, each with the end of
  the hook's output.
- **CI.** The local hooks only cover commits made and pushed with the hooks
  installed; see [CI](#ci) for the workflow step.

## `devkit docs links`

Check the links and repository paths in Markdown files. External links are not
requested.

```sh
devkit docs links [<file.md>...]
```

- **Files.** Without arguments, every tracked and every untracked, not ignored
  Markdown file, so a new document is checked before it is staged. `.agents/`,
  `.pi/`, `.claude/`, and the `ignore` prefixes of `devkit.toml` are skipped.
- **Links.** A relative link must name an existing file; a link to a heading
  must match a GitHub heading anchor of the target Markdown file.
- **Paths.** An inline code span that starts with a tracked top-level directory
  (`src/land/land.mjs`, also with a `:line` suffix) must name a tracked file or
  directory, because CI checks out tracked files only. Globs and placeholders
  are not paths; `absent-paths` in `devkit.toml` lists the exceptions.
- **hk.** As a pre-commit step on the staged Markdown files:

  ```pkl
  ["docs-links"] {
    glob = List("**/*.md")
    check = "pnpm exec devkit docs links {{files}}"
    stomp = true
  }
  ```

## `devkit github run failures`

Print the failure excerpts of the failed jobs of a GitHub Actions workflow run.

```sh
devkit github run failures [<run-id>] [--attempt <n>]
```

- **Run.** Without `<run-id>` it takes the newest failed run of the current
  `HEAD` commit; `--attempt <n>` reads an earlier attempt.
- **Excerpt.** For every failed job it names the failed steps and prints the
  Vitest failure section, or the lines around each error marker, at most 150
  lines per job.
- **Access.** It reads one job log at a time through `gh api` and retries
  transient GitHub errors, where `gh run view --log-failed` often aborts on
  large logs. It needs an authenticated `gh`.

## `devkit github run watch`

Wait for a GitHub Actions workflow run to finish and print its result in one
line.

```sh
devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>]
```

- **Run.** Without `<run-id>` it waits for the newest run of the workflow
  `--workflow` (default `ci.yml`) for the commit `--commit` (default `HEAD`),
  until one appears after a push; the newest, because a retry by
  `workflow_dispatch` runs the same commit again.
- **Waiting.** It reads the run's status every `--interval` seconds (default
  30) and prints nothing meanwhile. It waits through transient GitHub errors
  such as HTTP 502, where `gh run watch --exit-status` exits 1 while the run
  goes on; any other GitHub error ends it at once.
- **Result.** It prints `<conclusion> <url>` and exits 0 for `success` and 1
  for any other conclusion, followed on 1 by the Run Failures as
  `devkit github run failures` prints them. When the run is still going after
  `--timeout` minutes (default 30), it prints `running <url>` and exits 2: the
  result is unknown, so watch it again with `devkit github run watch <run-id>`.
  Without a run by then it fails and asks whether the commit is pushed, or
  names the last GitHub error when GitHub did not answer.
- **Access.** The repository is `GITHUB_REPOSITORY`, else the checkout's
  GitHub repository. It needs an authenticated `gh`.

## `devkit release prepare`

Prepare a release of one Release Unit in the working tree: the version, its
draft notes, and the manifests. Committing `chore: release X.Y.Z` (or
`chore(pkl): release X.Y.Z` for the pkl unit) with the curated notes makes it a
Release Commit.

```sh
devkit release prepare [--version <X.Y.Z>] [--unit <npm|pkl>]
```

- **Units.** `--unit npm`, the default, releases the npm packages with
  `vX.Y.Z` tags and `CHANGELOG.md`. `--unit pkl` releases the PklProject in
  the directory that `pkl` in the `[release]` table names, with `pkl-vX.Y.Z`
  tags and the changelog `<dir>/CHANGELOG.md`; its version is in no file, so
  the subject and the first changelog section carry it. git-cliff selects the
  pkl unit's commits with `--include-path <dir>/**` and its tags with
  `--tag-pattern`; with `pkl` set, the npm unit passes `--exclude-path
  <dir>/**` and its own `--tag-pattern`, so a commit counts for the unit whose
  files it changes, or for both. The `cliff.toml` heading must drop the
  `pkl-` prefix of the tag as it drops `v`, so the section names `X.Y.Z`.
  Without a `pkl-v` tag, git-cliff starts at 0.1.0; `--version` overrides it.
- **Preconditions.** A clean working tree on `main` that equals `origin/main`.
  It never commits, tags, or pushes.
- **Version.** `--version`, else the root `package.json` version (pkl unit:
  the first changelog section) when it is untagged and newer than the unit's
  latest tag (re-prepare), else `git-cliff --bumped-version`. A tagged, older, or prerelease version is
  refused: a version is consumed only by its tag.
- **Notes.** git-cliff drafts the commits since the latest tag. It runs
  through mise in the repository root, so the repository's mise configuration
  provides it and its `cliff.toml` renders the draft as `*` or `-` bullets.
  The draft becomes the first section of the unit's changelog, below its
  title; a missing changelog is created. When the section of the version already
  exists (re-prepare), it stays, and only the commits after the last Release
  Commit for the version are printed. Without release-relevant commits it
  stops.
- **Packages.** For the npm unit, it sets the version in the root `package.json` and in every
  public package of `packages` in the `[release]` table of `devkit.toml`, and
  prints a git-cliff draft per package (commits that touch the directory since
  the latest tag); it writes no package changelog. When a package's version
  changed, a `bun.lock`, which records workspace versions, is refreshed with
  `bun install --lockfile-only`. If that fails, the error names the files
  already changed.

## `devkit release plan`

Plan a GitHub Actions run of CI: whether it only checks, releases a Release
Commit, or retries publishing. Later jobs check out the planned commit.

```sh
devkit release plan
```

- **Plans.** It appends `mode`, `sha`, `version`, and `unit` (`npm` or `pkl`
  for a release or publish, empty for checks) to `GITHUB_OUTPUT`:
  - `checks` for a pull request, an ordinary push, and a manual run without
    inputs;
  - `release` for a push to `main` whose tip is a valid Release Commit, and for
    a manual run on `main` with the input `release_sha` (an untagged Release
    Commit on `main`, or one whose tag points at it);
  - `publish` for a manual run on `main` with the input `publish_tag`, a
    `vX.Y.Z` tag with a published GitHub release, to retry publishing. A
    `pkl-vX.Y.Z` tag fails: the pkl unit has nothing to publish, and
    `release_sha` finishes its release.
- **Rules.** The commit is a Release Commit (`GLOSSARY.md`), read from the
  commit itself, including the `devkit.toml` it contains; a pkl Release
  Commit needs `pkl` in its `[release]` table, a `PklProject` in that
  directory, and `<dir>/CHANGELOG.md` starting with its version. `main`
  contains it, and its tag (`vX.Y.Z` or `pkl-vX.Y.Z`) is absent or points at
  it. Without the tag, no later Release
  Commit for `X.Y.Z` may follow it on `main`; with the tag at the commit, the
  tag decides, so a retry can still finish it.
- **Failures.** A push whose tip subject starts with `chore: release` (or
  `chore(pkl): release` with `pkl` set) but breaks a rule, as a squash title
  `chore: release 1.2.0 (#7)`, fails instead of running as an ordinary push.
- **Environment.** It reads `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH`,
  `GITHUB_REF`, `GITHUB_REPOSITORY`, `GITHUB_SHA`, and `GITHUB_OUTPUT`, and
  reads tags and releases through an authenticated `gh`. The checkout must be
  `GITHUB_SHA` with the full history (`fetch-depth: 0`).

## `devkit release create`

Tag a verified Release Commit and create its GitHub release.

```sh
devkit release create --sha <commit>
```

- **Checks.** The same rules as `release plan`, against `origin/main`, before
  it creates anything; a draft release of an npm version also stops it. For
  the pkl unit it also builds the package first, as `release publish --check`
  does.
- **Tag and release.** It creates `vX.Y.Z` at the commit, then a published
  GitHub release whose body is the first `CHANGELOG.md` section. GitHub keeps
  the highest version as "Latest". Run again, it creates only what is missing;
  when the release fails after the tag, the error says so. It never moves a
  tag.
- **pkl unit.** It creates `pkl-vX.Y.Z`, then a draft release whose body is the
  first section of `<dir>/CHANGELOG.md`, attaches the four package files, and
  publishes the release last, because an import of the package resolves only
  through them. A pkl release is never "Latest" (`make_latest: false`). Run
  again, it finishes a draft and attaches only the missing files.
- **Environment.** It needs a checkout with the commit and `origin/main`, and
  an authenticated `gh` whose token may create the tag; in this repository
  only the release GitHub App may (see `infra/README.md`). The repository is
  `GITHUB_REPOSITORY`, else the checkout's GitHub repository.

## `devkit release publish`

Publish the packages of a released Release Commit to npm, or with `--check`
only pack and check them. For a pkl Release Commit, `--check` builds and
checks its Pkl package, and without `--check` it publishes nothing and says
so, because `release create` attaches the package to the release.

```sh
devkit release publish --sha <commit> [--check]
```

- **Packages.** The root package unless it is private, and the public packages
  of `release.packages`, each after the packages among them it depends on
  (`dependencies`, `peerDependencies`, `optionalDependencies`).
- **Checks first.** It packs and checks every package before it publishes the
  first. The checkout is the commit and clean, the commit is a Release Commit,
  and without `--check` the tag `vX.Y.Z` points at it. Each tarball holds only
  `package/` entries without `..`, a `package.json` with the name and version
  and no `workspace:` range, and the files of its `bin` and `main`.
- **Package changelogs.** With `package-changelogs = true`, each tarball of
  `release.packages` must contain a `CHANGELOG.md` (the package's `files`
  must include it) with at least one section; every `## ` heading is
  `## X.Y.Z` or `## [X.Y.Z](…)` with notes, unique, newest first, and not
  newer than the release. An `## Unreleased` heading is refused.
- **`--check`.** It stops after the checks and publishes nothing; it needs
  neither the tag nor a registry. CI runs it before the tag, because the tag
  consumes the version.
- **Pack and verify.** Without `pack` it packs with the package manager of the
  lockfile (`pnpm pack`, `bun pm pack`, else `npm pack`); pnpm and bun replace
  `workspace:` ranges. `pack` runs through mise in the repository root with
  `DEVKIT_PACKAGE_DIR` and `DEVKIT_PACK_DESTINATION`, an empty directory that
  must receive exactly one `.tgz`. `verify` runs after the built-in checks with
  `DEVKIT_PACKAGE_DIR` and `DEVKIT_TARBALL`.
- **Pkl package.** `mise exec -- pkl project package <dir> -e VERSION=X.Y.Z
  --output-path <tmp>` builds it from the commit's tree, with pkl's publish
  check, which fails when the version's URL serves different content. It
  must yield exactly `<name>@X.Y.Z`, `<name>@X.Y.Z.zip`, and a `.sha256` of
  each; the metadata has version `X.Y.Z` and a `packageZipUrl` on the release
  `pkl-vX.Y.Z`.
- **Publish.** `npm publish <tarball> --access public` publishes exactly the
  checked tarball. The dist-tag is `latest`, or `release-X.Y.Z` when npm has a
  newer stable version, so a retry of an older version keeps `latest`. A
  version on npm is skipped, so a rerun finishes a partial publish; a publish
  that fails but reached npm counts as published, and a failure names what was
  already published.
- **Environment.** npm authenticates itself: in GitHub Actions through trusted
  publishing, which needs `id-token: write` and npm 11.5.1 or later. The tag is
  read through an authenticated `gh` from `GITHUB_REPOSITORY`, else the
  checkout's GitHub repository.

## Hook Baseline

The Hook Baseline is the hk configuration that every repository using devkit
shares ([ADR 0002](docs/adr/0002-shared-hook-baseline-as-pkl-package.md)):
the Pkl module `pkl/hk.pkl`, released as the Pkl package `devkit` with the
`pkl-vX.Y.Z` tags. It contains:

- **pre-commit.** Read-only (`fix = false`, `stash = "none"`, `stage = false`):
  a commit never rewrites a file. Fixes run explicitly through `hk fix`.
- **Steps.** `check-merge-conflict`, `check-added-large-files`,
  `trailing-whitespace`, and gitleaks on the staged files. hk runs the
  top-level `steps` in the `pre-commit`, `fix`, and `check` hooks.
- **pre-push.** gitleaks on every commit of the pushed range
  (`scan = "commits"`), so a secret that a later commit removes still fails.
  The scan needs one range: a `git push` that updates several refs at once
  fails; push them one at a time. `devkit commits check` and `devkit land` run
  this hook over their range.
- **commit-msg.** The `commitlint` step runs
  `node_modules/.bin/devkit commit-msg` (see
  [Commit messages](#commit-messages)), so it needs `@mrclrchtr/devkit` 1.3.0
  or newer among the repository's dependencies. Without `node_modules` only
  this step fails.
- **Install hooks.** `post-checkout` (branch switches), `post-merge`
  (including `git pull`), and `post-rewrite` (rebases) run the repository's
  install command.

The module requires hk 2.15.0 or newer. A repository's `hk.pkl` stays a normal
hk configuration: it amends hk's `Config.pkl`, imports the module as a library,
and assigns `steps` and `hooks` from it. `hooks` takes the command that
installs the dependencies with a frozen lockfile. The baseline applies only
where the repository assigns both; a repository that writes its own `steps` or
`hooks` instead drops the baseline's.

```pkl
amends "hk:/Config.pkl"

import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

steps = devkit.steps
hooks = devkit.hooks("pnpm install --frozen-lockfile")
```

The repository adds its own steps and hooks, overrides a baseline step's
parameters, and sets hk's top-level settings such as `exclude`. An override
needs the amend expression `(devkit.steps) { ... }`: a spread
(`...devkit.steps`) followed by the same key fails with a duplicate
definition.

```pkl
amends "hk:/Config.pkl"

import "hk:/Builtins.pkl"
import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

exclude = List("node_modules")

// Added to the baseline steps of pre-commit, fix, and check.
steps = (devkit.steps) {
  // Overrides a parameter of a baseline step.
  ["check-added-large-files"] {
    exclude = List("fixtures/**")
  }
  ["biome"] = Builtins.biome
}

hooks = (devkit.hooks("bun install --frozen-lockfile --no-progress")) {
  ["commit-msg"] {
    steps {
      ["no-wip"] {
        check = "! grep -q '^WIP' {{commit_msg_file}}"
      }
    }
  }
  ["check"] {
    steps {
      ["test"] {
        check = "bun test"
      }
    }
  }
}
```

The repository pins hk and gitleaks in mise; hk evaluates `hk.pkl` itself, so
the `pkl` CLI is not needed. hk downloads the package on the first run; later
runs use its cache. The Git hooks run only after `hk install --mise`, as
devkit's mise task does:

```toml
[tasks.hooks]
description = "Install git hooks (via hk, using mise)"
run = "hk install --mise"
```

hk serves the `hk:` modules itself. The `pkl` CLI and editors need it as an
external module reader (`pkl eval --external-module-reader 'hk=hk read'
hk.pkl`), and pkl-lsp does not resolve `hk:` yet.

In an existing repository, the baseline replaces:

- the repository's commitlint configuration and `@commitlint/*` dependencies,
  by the `commitlint` step with devkit's configuration;
- `detect-private-key`, by gitleaks on the staged content and on the commits
  of a push;
- fixing on commit (`fix = true` in `pre-commit`), by the read-only pre-commit
  hook and an explicit `hk fix`;
- the repository's own install steps in `post-checkout`, `post-merge`, and
  `post-rewrite`, by `devkit.hooks(...)` with its install command.

hk installs one Git hook per hook of `hk.pkl`, so a clone runs a hook that a
new Hook Baseline adds, such as `pre-push`, only after `mise run hooks` again.

devkit's own `hk.pkl` imports `pkl/hk.pkl` by relative path, so its hooks run
every change of the module before it is released. devkit is not in its own
`node_modules`, so its `hk.pkl` runs the `commitlint` step as
`node bin/devkit.mjs commit-msg`.

## CI

A repository's CI runs the checks of [`devkit land`](#devkit-land) on every
pull request and push to `main`, so they pass or fail as on a laptop
([ADR 0003](docs/adr/0003-ci-runs-the-land-checks.md)):

```yaml
- uses: actions/checkout@<sha> # v7
  with:
    # devkit commits check reads the commits of the range.
    fetch-depth: 0
    persist-credentials: false
- uses: jdx/mise-action@<sha> # v5
- run: pnpm install --frozen-lockfile
- name: Check the commits
  env:
    FROM_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}
    TO_SHA: ${{ github.event.pull_request.head.sha || github.sha }}
  run: mise exec -- pnpm exec devkit commits check --from "$FROM_SHA" --to "$TO_SHA"
- name: Run hk checks
  run: mise exec -- hk check --all
```

- **`devkit commits check`** runs the `commit-msg` hook on every message and
  the `pre-push` hook over the commits, which scans them for secrets (see
  [`devkit commits check`](#devkit-commits-check)).
- **`hk check --all`** runs the checks that need only the files: the top-level
  `steps` and the repository's `check` hook. It is also the landing's check
  (`devkit land -- "mise exec -- hk check --all --quiet"`); a further check
  goes into the `check` hook, so CI runs it only through `hk check --all`, not
  in a job of its own.
- **Other jobs.** A check that needs its own environment, such as an
  operating-system matrix, a database, or end-to-end tests, stays a job of its
  own.

## Renovate preset

`default.json` is the Renovate standard of our repositories:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>mrclrchtr/devkit"]
}
```

It sets the base presets, the time zone, labels, the commit body of grouped
updates, a seven-day minimum release age (not for `@mrclrchtr/devkit`, the
Hook Baseline, and security updates), one group for routine non-major updates,
and groups that keep GitHub Actions, hk with its `hk.pkl` imports, Biome, and
Terraform together. A rule for a tool the repository does not use matches
nothing.

The preset updates the [Hook Baseline](#hook-baseline) import in the root
`hk.pkl` to the latest `pkl-vX.Y.Z` release as the dependency
`devkit-hook-baseline`; the npm releases `vX.Y.Z` do not count. Each update
gets its own pull request, outside the routine group and without automerge,
because it changes the repository's hooks and a new check can fail on existing
files. It
does not move with hk: the module evaluates against the hk version the
repository pins.

Renovate reads the preset from devkit's `main` branch, so a change reaches
every repository without a release. The repository's own `packageRules` come
after the preset's and override them.

## `setup-devkit` skill

The agent skill `setup-devkit` sets up a new repository on the devkit standard
and aligns an existing one. It surveys the mise configuration, the package
manager's release cooldown, the `@mrclrchtr/devkit` devDependency and
`devkit.toml`, `hk.pkl` on the [Hook Baseline](#hook-baseline), the
[Renovate preset](#renovate-preset), the agent workflow in `AGENTS.md` or
`CLAUDE.md`, and the [CI](#ci) checks. It shows each deviation, asks before it
removes or replaces existing behavior, applies the changes, and runs each
area's check.

Install it into the repository with the [skills CLI](https://github.com/vercel-labs/skills)
and invoke it by name (`/setup-devkit`); it is user-invoked only:

```sh
npx skills add mrclrchtr/devkit --skill setup-devkit
```

The skill lives in `skills/setup-devkit/`; the npm package does not ship it.

## Development

```sh
mise install                   # pinned tools from mise.toml
bun install --frozen-lockfile  # dependencies
mise run hooks                 # install the hk Git hooks
node --test                    # or: bun test
hk check --all                 # all CI checks except the commit check and the online workflow audit
```

`hk.pkl` imports the [Hook Baseline](#hook-baseline) from `pkl/hk.pkl` and
adds devkit's own steps. The pre-commit hook only checks; `hk fix` applies the
fixes. The Git hooks run `bun install --frozen-lockfile --no-progress` after
branch switches, merges (including `git pull`), and rebases, so `node_modules`
follows `bun.lock`.

## Releasing

devkit releases itself with its own `devkit release` commands, as two Release
Units with their own versions: the npm package `@mrclrchtr/devkit` (tags
`vX.Y.Z`) and the Pkl package `devkit` of the [Hook Baseline](#hook-baseline)
(tags `pkl-vX.Y.Z`). The maintainer prepares and pushes a Release Commit of
one unit, and CI tags it and creates the GitHub release; for the npm unit it
then publishes to npm, for the pkl unit the release carries the package files.
[docs/release.md](docs/release.md) describes the steps of both units, the
rules, and what to do when a step fails; the `release` skill walks an agent
through them.

Renovate proposes each new version in the consuming repositories. Apply the
wrapper or `hk.pkl` changes its release notes name in the same pull request.
