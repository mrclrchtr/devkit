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

**Land Lock**:
The lock that lets one **Land** of a repository run at a time, from the rebase to the fast-forward of `main`, so that a second **Land** waits instead of moving `main` under the first one's checks.
_Avoid_: Merge queue, land mutex

**Capacity Phase**:
A named part of a local check that needs a **Capacity Reservation** when it actually runs. Several checks can share a phase, and one check can contain several phases.

**Capacity Reservation**:
A temporary share of the budget a user has for local checks across projects and worktrees on one machine. It determines when a **Capacity Phase** can start, not how much CPU or memory it can use.
_Avoid_: Land Lock, resource limit

**Numbered Worktree**:
A linked Git worktree in the sibling directory `<repository>-wtN`, on its **Worktree Branch**, where `N` is the next free number. It is the standard place to work, but not a condition to **Land**.
_Avoid_: Feature branch, checkout

**Worktree Branch**:
The branch `<repository>-wtN` of a **Numbered Worktree**, named like its directory. After a **Land** from another branch, the worktree returns to it at `main`.
_Avoid_: Default branch (GitHub's term for `main`), home branch

**Release Commit**:
A commit on `main` that releases version `X.Y.Z` of one **Release Unit**: its subject is exactly `chore: release X.Y.Z` for the npm packages or `chore(pkl): release X.Y.Z` for the Pkl package, the unit's changelog starts with a section for `X.Y.Z` with notes, and for the npm packages their manifests carry `X.Y.Z`. Pushing it releases `X.Y.Z`; the unit's tag, `vX.Y.Z` or `pkl-vX.Y.Z`, consumes the version.
_Avoid_: Release PR, version bump

**Release Unit**:
What devkit versions and releases on its own: the npm packages, which share one version and the `v*` tags, or the Pkl package with the `pkl-v*` tags. A commit counts for each unit whose files it changes.
_Avoid_: Release train, component

**Run Failures**:
The failure excerpts of the failed jobs of one GitHub Actions workflow run.
_Avoid_: CI log, failed log
