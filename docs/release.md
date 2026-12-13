# Releasing devkit

devkit has two **Release Units** (`GLOSSARY.md`), each with its own version:
the npm package `@mrclrchtr/devkit` and the Pkl package `devkit`, which holds
the Hook Baseline (`pkl/`). A release is a **Release Commit** of one unit on
`main`. Pushing it is the release: CI verifies it, tags it, and creates the
GitHub release from the first section of the unit's changelog. For the npm
unit CI then publishes to npm; for the pkl unit the GitHub release carries the
package. Nobody runs `npm publish` or uploads a package locally. The `release`
skill (`.agents/skills/release/`) walks an agent through the steps below.

| | npm unit | pkl unit |
| --- | --- | --- |
| Commits | those that change files outside `pkl/` | those that change files in `pkl/` |
| Tag | `vX.Y.Z` | `pkl-vX.Y.Z` |
| Release Commit subject | `chore: release X.Y.Z` | `chore(pkl): release X.Y.Z` |
| Changelog | `CHANGELOG.md` | `CHANGELOG.md` in `pkl/` |
| Version files | `package.json` | none; the subject and the changelog carry it |
| Prepare | `devkit release prepare` | `devkit release prepare --unit pkl` |
| Ships | npm through trusted publishing | four package files on the GitHub release |

```mermaid
flowchart TD
  A["devkit release prepare [--unit pkl]"] --> B["Curate the unit's changelog; the maintainer reviews the diff"]
  B --> C["Commit 'chore: release X.Y.Z' or 'chore(pkl): release X.Y.Z', push main"]
  C --> D["verify: plan, checks, package check"]
  D -->|"green, npm"| E["release: tag vX.Y.Z, GitHub release"]
  E --> F["publish: npm through trusted publishing"]
  D -->|"green, pkl"| P["release: tag pkl-vX.Y.Z, draft release, attach package, publish release"]
  D -->|"code failure"| G["Fix on main, prepare X.Y.Z again, push a new Release Commit"]
  D -->|"transient failure"| H["Re-run the failed jobs, or dispatch release_sha"]
```

## Rules

- A version is consumed only by its tag, `vX.Y.Z` or `pkl-vX.Y.Z`. An
  untagged version can be prepared again; a tag is never moved or deleted.
  Two rulesets enforce this: only the `mrclrchtr-bot` GitHub App creates
  `v*` and `pkl-v*` tags, and nobody moves or deletes them
  (`infra/README.md`). The units' versions are independent: pkl 1.0.0 and npm
  1.0.0 are two releases.
- The version follows the unit's commits since its last tag (`cliff.toml`):
  the pkl unit counts the commits that change files in `pkl/`, the npm unit
  those that change files outside it, and a commit that changes both counts
  for both. A breaking change bumps the
  major version, also below 1.0.0, because Renovate types `0.x` → `0.y` as a
  minor update, which the shared preset automerges. `--version` overrides the
  bump.
- For the npm unit, a command's contract is its options, its `--json`
  output, its exit codes, and the `devkit.toml` keys it reads. A change that
  a repository relying on the contract must follow, such as a removed option
  or a renamed JSON field, is breaking. Its release note names the migration
  step, including any change a consuming repository's wrapper scripts or CI
  need. Text output is for people and agents, outside the contract: changing
  it is not breaking.
- For the pkl unit, a change that requires a consuming repository to change
  its `hk.pkl` or to pin a newer hk is breaking. Its release note names the
  change to `hk.pkl` or the new minimum hk version.
- Each changelog keeps one section per version, newest first. The first
  section of the Release Commit becomes the GitHub release body unchanged.
- After its opening sentence, each npm section names the latest stable Hook
  Baseline published at release time and links to the current
  [Hook Baseline changelog](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md)
  for later updates. If the npm release requires a minimum Hook Baseline,
  state that version separately.
- A correction to a released version, such as a migration step its note
  missed, goes into that version's section through a normal commit, and the
  maintainer copies the section into the release body
  (`gh release edit <tag> --notes-file <file>`), so both stay the same.

## Steps

The `release` skill holds the commands and the curation rules of each step.
Release one unit per Release Commit; with releasable commits for both, release
one after the other.

1. **Prepare** with `devkit release prepare` (npm) or `devkit release prepare
   --unit pkl` on `main`, equal to `origin/main`.
2. **Curate** the draft into notes for a user of the unit: a user of devkit's
   commands, or a repository that imports the Hook Baseline.
3. **Review** the notes and the diff; the maintainer approves.
4. **Commit and push** the Release Commit; its subject is exactly
   `chore: release X.Y.Z` or `chore(pkl): release X.Y.Z`.
5. **Watch CI** until the release is complete:
   - npm: the tag `vX.Y.Z`, the GitHub release, and the npm version exist.
   - pkl: the tag `pkl-vX.Y.Z` and a published GitHub release with the four
     package files `devkit@X.Y.Z`, `devkit@X.Y.Z.sha256`, `devkit@X.Y.Z.zip`,
     and `devkit@X.Y.Z.zip.sha256` exist. The `verify` job builds and checks
     the package before the tag, and refuses the release while npm lacks the
     `@mrclrchtr/devkit` version that `minimumDevkitVersion` or
     `minimumPathDevkitVersion` in `pkl/hk.pkl` names, whichever is higher;
     the `release` job tags, creates a draft release, attaches the files, and
     publishes the release last, because an import resolves only through them. The `publish` job does not run.
     Then a scratch repository whose `hk.pkl` amends the `Config.pkl` URI of
     the released `pkl/hk.pkl` and imports
     `package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl`
     with `steps = devkit.steps` and `hooks = devkit.hooks("true")` passes
     `hk validate --deny-warnings`; the `release` skill has the commands.
6. **Update consumers.** Renovate proposes the new version in each consuming
   repository without a cooldown: the npm version in `package.json`, the Pkl
   package in the import of `hk.pkl`. Apply wrapper or `hk.pkl` changes the
   release notes name in the same pull request.

### The first pkl release

No `pkl-v` tag exists yet, so git-cliff would start at 0.1.0. The first
release is 1.0.0: `devkit release prepare --unit pkl --version 1.0.0`. It
creates the changelog in `pkl/`, which the Release Commit adds.

## Recovery

| Failure | Action |
| --- | --- |
| `verify` fails on the code or the package check (npm tarballs, or the Pkl package) | Nothing is tagged. Fix it on `main` and push the fix, run `release prepare` again with the same unit (it re-prepares `X.Y.Z` and keeps the curated notes), add notes for the new commits, commit the same Release Commit subject again, and push. The newest Release Commit for `X.Y.Z` is the one CI releases. |
| `verify` fails because npm lacks the `@mrclrchtr/devkit` version the Hook Baseline needs (pkl) | Nothing is tagged. Release that npm version, then `gh workflow run ci.yml --ref main -f release_sha=<full SHA of the pkl Release Commit>`. |
| `verify` fails on the plan (a broken Release Commit, such as `chore: release 1.2.0 (#7)` or `chore(pkl): release 1.0.0 (#7)`) | Nothing is tagged. Prepare again and push a correct Release Commit. |
| A transient failure (runner, network, GitHub) before or in `release` | Re-run the failed jobs, or `gh workflow run ci.yml --ref main -f release_sha=$(git rev-parse <commit>)`; it takes the full 40-digit SHA. A rerun creates only the missing tag or release. |
| A pkl release stays a draft or lacks package files | Re-run the `release` job, or dispatch `release_sha` with the pkl Release Commit. It attaches only the missing files and publishes the release. `publish_tag` is npm only and refuses a `pkl-v` tag. |
| `publish` fails after the tag (npm) | `gh workflow run ci.yml --ref main -f publish_tag=vX.Y.Z`. Versions already on npm are skipped. |
| A publish job was cancelled while queued (npm) | Same as above: dispatch `publish_tag`. |
| The tag exists at another commit | `X.Y.Z` of that unit is consumed. Prepare a newer version. |

Never move or delete a tag; the rulesets refuse it anyway.

## Setup outside the repository

- npm: the trusted publisher of `@mrclrchtr/devkit` is `mrclrchtr/devkit`,
  workflow `ci.yml`, with direct `npm publish` allowed.
- GitHub: the `mrclrchtr-bot` app is installed on the repository; OpenTofu
  manages its client ID and key as Actions variable and secret, and the
  rulesets of the `v*` and `pkl-v*` tags (`infra/README.md`).
