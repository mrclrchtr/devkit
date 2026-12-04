# Releasing devkit

A release is a **Release Commit** on `main` (`GLOSSARY.md`). Pushing it is the
release: CI verifies it, tags it `vX.Y.Z`, creates the GitHub release from the
first `CHANGELOG.md` section, and publishes `@mrclrchtr/devkit` to npm. Nobody
runs `npm publish` locally. The `release` skill (`.agents/skills/release/`)
walks an agent through the steps below.

```mermaid
flowchart TD
  A["devkit release prepare"] --> B["Curate CHANGELOG.md; the maintainer reviews the diff"]
  B --> C["Commit 'chore: release X.Y.Z', push main"]
  C --> D["verify: plan, checks, tarball check"]
  D -->|"green"| E["release: tag vX.Y.Z, GitHub release"]
  E --> F["publish: npm through trusted publishing"]
  D -->|"code failure"| G["Fix on main, prepare X.Y.Z again, push a new Release Commit"]
  D -->|"transient failure"| H["Re-run the failed jobs, or dispatch release_sha"]
```

## Rules

- A version is consumed only by its tag `vX.Y.Z`. An untagged version can be
  prepared again; a tag is never moved or deleted. Two rulesets enforce this:
  only the `mrclrchtr-bot` GitHub App creates `v*` tags, and nobody moves or
  deletes them (`infra/README.md`).
- The version follows the commits since the last tag (`cliff.toml`): a
  breaking change bumps the major version, also below 1.0.0, because Renovate
  types `0.x` → `0.y` as a minor update, which the shared preset automerges.
  `--version` overrides the bump.
- A breaking change to a command's options, output, or `devkit.toml` keys is
  breaking. Its release note names the migration step, including any change
  a consuming repository's wrapper scripts or CI need.
- `CHANGELOG.md` keeps one section per version, newest first. The first
  section of the Release Commit becomes the GitHub release body unchanged.

## Steps

The `release` skill holds the commands and the curation rules of each step.

1. **Prepare** with `devkit release prepare` on `main`, equal to `origin/main`.
2. **Curate** the draft into notes for a user of devkit.
3. **Review** the notes and the diff; the maintainer approves.
4. **Commit and push** the Release Commit; its subject is exactly
   `chore: release X.Y.Z`.
5. **Watch CI** until the tag, the GitHub release, and the npm version exist.
6. **Update consumers.** Renovate proposes the new version in each consuming
   repository without a cooldown. Apply wrapper changes the release notes name
   in the same pull request.

## Recovery

| Failure | Action |
| --- | --- |
| `verify` fails on the code or the tarball check | Nothing is tagged. Fix it on `main` and push the fix, run `release prepare` again (it re-prepares `X.Y.Z` and keeps the curated notes), add notes for the new commits, commit `chore: release X.Y.Z` again, and push. The newest Release Commit for `X.Y.Z` is the one CI releases. |
| `verify` fails on the plan (a broken Release Commit, such as `chore: release 1.2.0 (#7)`) | Nothing is tagged. Prepare again and push a correct Release Commit. |
| A transient failure (runner, network, GitHub) before or in `release` | Re-run the failed jobs, or `gh workflow run ci.yml --ref main -f release_sha=$(git rev-parse <commit>)`; it takes the full 40-digit SHA. A rerun creates only the missing tag or release. |
| `publish` fails after the tag | `gh workflow run ci.yml --ref main -f publish_tag=vX.Y.Z`. Versions already on npm are skipped. |
| A publish job was cancelled while queued | Same as above: dispatch `publish_tag`. |
| The tag exists at another commit | `X.Y.Z` is consumed. Prepare a newer version. |

Never move or delete a tag; the rulesets refuse it anyway.

## Setup outside the repository

- npm: the trusted publisher of `@mrclrchtr/devkit` is `mrclrchtr/devkit`,
  workflow `ci.yml`, with direct `npm publish` allowed.
- GitHub: the `mrclrchtr-bot` app is installed on the repository; Terraform
  manages its client ID and key as Actions variable and secret
  (`infra/README.md`).
