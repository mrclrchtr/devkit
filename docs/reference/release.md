# `devkit release`

## `devkit release prepare`

Prepare a release of one Release Unit in the working tree: the version, its
draft notes, and the manifests. Committing `chore: release X.Y.Z` (or
`chore(pkl): release X.Y.Z` for the pkl unit) with the curated notes makes it a
Release Commit.

```sh
devkit release prepare [--version <X.Y.Z>] [--unit <npm|pkl>] [--dry-run]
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
- **Preview.** `--dry-run` runs the same checks and prints the Release Unit,
  version, draft notes, and files it would write. It uses local commits and
  tags without fetching. It lists a planned `bun.lock` refresh separately:
  it neither runs Bun nor writes files.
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
  and no `workspace:` range, and the files of its `bin` and `main`. Every
  relative link in a packed Markdown file names a file or directory of the
  tarball, because agents read the documents under `node_modules/<name>/`;
  a link to a repository file the package does not ship becomes an absolute
  URL.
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
