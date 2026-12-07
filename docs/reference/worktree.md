# `devkit worktree`

Create and remove numbered worktrees: a linked worktree in the sibling
directory `<repository>-wtN` on a branch of the same name, its Worktree
Branch. After a landing from another branch,
[`devkit land`](land.md) switches the worktree back to it.

```sh
devkit worktree add [--base <ref>]
devkit worktree remove <N> [--force]
devkit worktree behind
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
- **`behind`** warns when local `main` has commits that the current branch
  lacks: other worktrees land on `main` while you work, and otherwise
  `devkit land` finds out only when it rebases. It prints the count and the
  subjects of the newest ten, and asks to rebase with `git rebase main`.
  It exits 0 and prints nothing without a local `main` (as in CI), so a
  repository's verify script can run it first. The Hook Baseline's
  [`pre-commit`](hook-baseline.md) hook prints the same warning.
- **Commands.** `setup` and `teardown` run through the shell in the worktree,
  with its mise environment, `DEVKIT_MAIN_WORKTREE` (the path of the main
  worktree), and `DEVKIT_WORKTREE_NUMBER`. A failing command stops `add` or
  `remove`.
