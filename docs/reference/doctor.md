# `devkit doctor`

Run `devkit doctor` in a Git worktree to diagnose a local installation. It
does not install tools, run hooks, or change the repository.

- Checks for a checkout of `main`, validates the optional `devkit.toml`, and
  uses `git hook list` to check for active pre-commit, commit-msg and pre-push
  hooks, including hk's Git configuration entries. Older Git versions check
  executable files in the effective hooks directory instead. Registration
  does not prove that the hooks run successfully.
- Checks for devkit's commitlint dependency, mise, hk and gitleaks in mise,
  and the package manager on the search path when a lockfile selects one.
- Warns about missing lsof (needed to remove worktrees) and checks GitHub
  authentication with `gh auth status --hostname github.com`. This last
  check can contact GitHub; devkit does not print credentials.
- Each tool probe has a ten-second timeout. Required checks that fail give
  exit 1; warnings alone give exit 0.
