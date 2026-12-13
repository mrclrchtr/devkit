# `devkit worktree`

Create and remove numbered worktrees: a linked worktree in the sibling
directory `<repository>-wtN` on a branch of the same name, its Worktree
Branch. After a landing from another branch,
[`devkit land`](land.md) switches the worktree back to it.

```sh
devkit worktree add [--base <ref>]
devkit worktree remove <N> [--force]
devkit worktree behind [--fail] [--json]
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
  `devkit land` finds out only when it rebases. It names the overlap: the
  files that `main`'s new commits change and that the branch also changes,
  in its commits since it forked from `main` or in the working tree (staged,
  unstaged, and untracked). A rename counts with its old and new path. It
  lists the overlapping commits first, each with those files, and asks to
  rebase now (`git rebase main`); without overlap it says `no overlap` and
  asks to rebase before you verify further or land. It shows ten commits, or
  every overlapping one when more overlap, and counts the rest. Overlap is a file-level
  hint, not a conflict prediction: the same file can rebase cleanly.
  `--json` prints `{ "behind": <n>, "overlap": [{ "commit", "subject",
  "files" }] }`, with full commit hashes, newest first, so a tool can run it
  before each prompt and report only a change.
  By default, a warning exits 0. With `--fail`, any missing commit causes
  exit 1, even without overlap. Text and JSON output stay the same. Put
  `devkit worktree behind --fail && …` first in a long verification script.
  Without a local `main` (as in CI) or a commit on HEAD, both modes exit 0
  and print nothing, or `{ "behind": 0, "overlap": [] }` with `--json`. It is
  read-only and uses only local refs. The Hook Baseline's
  [`pre-commit`](hook-baseline.md) hook prints the count and subjects,
  without the overlap; from the Hook Baseline 2.3.0 on, it points here for
  it.
- **Commands.** `setup` and `teardown` run through the shell in the worktree,
  with its mise environment, `DEVKIT_MAIN_WORKTREE` (the path of the main
  worktree), and `DEVKIT_WORKTREE_NUMBER`. A failing command stops `add` or
  `remove`.
