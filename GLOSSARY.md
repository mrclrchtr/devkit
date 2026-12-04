# devkit

The shared tooling and standards of our repositories: workflow commands, referenced configuration, and templates for trunk-based development on the **Standard Stack**.

## Language

**Standard Stack**:
The tools every consuming repository uses and devkit may call directly: mise, hk, GitHub Actions, and Conventional Commits. Package manager and runtime stay the repository's choice.

**Hook Baseline**:
The hk hook settings and steps that every consuming repository shares, published as devkit's Pkl package; each repository adds its own steps to it.
_Avoid_: Shared hk config, hk preset

**Land**:
Moving the commits of a branch other than `main` onto local `main` after they passed the checks in their final, rebased form.
_Avoid_: Merge, integrate

**Numbered Worktree**:
A linked Git worktree in the sibling directory `<repository>-wtN`, on a branch of the same name, where `N` is the next free number. It is the standard place to work, but not a condition to **Land**.
_Avoid_: Feature branch, checkout

**Release Commit**:
A commit on `main` whose subject is exactly `chore: release X.Y.Z`, whose root `package.json` and the public packages of `release.packages` in `devkit.toml` carry version `X.Y.Z`, and whose `CHANGELOG.md` starts with a section for `X.Y.Z` with notes. Pushing it releases `X.Y.Z`; its `vX.Y.Z` tag consumes the version.
_Avoid_: Release PR, version bump

**Release Unit**:
What devkit versions and releases on its own: the npm packages, which share one version and the `v*` tags, or the Pkl package with the `pkl-v*` tags.
_Avoid_: Release train, component

**Run Failures**:
The failure excerpts of the failed jobs of one GitHub Actions workflow run.
_Avoid_: CI log, failed log
