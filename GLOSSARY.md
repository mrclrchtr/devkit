# devkit

The shared tooling and standards of our repositories: workflow commands, referenced configuration, and templates for trunk-based development on the **Standard Stack**.

## Language

**Standard Stack**:
The tools every consuming repository uses and devkit may call directly: mise, hk, GitHub Actions, and Conventional Commits. Package manager and runtime stay the repository's choice.

**Land**:
Moving the commits of a branch other than `main` onto local `main` after they passed the checks in their final, rebased form.
_Avoid_: Merge, integrate

**Numbered Worktree**:
A linked Git worktree in the sibling directory `<repository>-wtN`, on a branch of the same name, where `N` is the next free number. It is the standard place to work, but not a condition to **Land**.
_Avoid_: Feature branch, checkout

**Run Failures**:
The failure excerpts of the failed jobs of one GitHub Actions workflow run.
_Avoid_: CI log, failed log
