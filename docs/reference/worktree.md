# `devkit worktree` and `devkit status`

Inspect the current checkout and manage Numbered Worktrees: a linked worktree in the sibling
directory `<repository>-wtN` on a branch of the same name, its Worktree
Branch. After a landing from another branch,
[`devkit land`](land.md) switches the worktree back to it.

```sh
devkit status [--json]
devkit worktree list [--json]
devkit worktree add [--base <ref>] [--json | --jsonl] [--compact]
devkit worktree setup [--compact]
devkit worktree remove <N> [--force]
devkit worktree behind [--fail] [--json]
```

- **`worktree list`** reports all local worktrees, main worktree first.
  `--json` returns an array of `{ path, branch, ahead, behind, dirty }`.
  A detached HEAD has a null branch. A missing checkout has null counts and dirty state. Counts compare commits with local
  `main`; both are zero without it or before the first commit. Dirty
  includes staged, unstaged and untracked changes.
- **`status`** reports the current worktree and compares it with other local checkouts. `clean` means there are no
  uncommitted changes. Before reusing a worktree, check for commits that
  local `main` lacks. If there are any, the text output shows their count,
  the short hashes and subjects of the ten most recent commits, and how many
  more remain. Run `git log --oneline main..HEAD` for the full list.
  `--json` returns one
  object with the same fields plus `main` (full local SHA or null),
  `changes` (Git porcelain v1 entries with renames split into deletion and
  addition), `overlap` (as in `behind` below) and `landLock` (the recorded
  Land Lock holder, null when absent, or `{ error }` when unreadable). It does not check whether the holder still
  runs. Neither command fetches, installs dependencies or runs checks.
  The additional `siblings` field is described below.
- **`add`** takes the next free number and branches from `main` or `--base`. It
  creates the worktree without Git hooks, trusts its mise configuration,
  installs the dependencies its lockfile names (`pnpm-lock.yaml`, `bun.lock`,
  `package-lock.json`) without rewriting it, and runs the `setup` commands of
  `devkit.toml`. `--json` returns `{ number, path, branch, base }` with the
  selected base ref. Progress and setup output go to stderr unless compact.
- **`setup`** repeats mise trust, installation and the configured setup
  commands in the current Numbered Worktree, for example after fixing
  a failed install. It does not create a worktree or switch branches.
- **`remove`** stops before it changes anything when it runs inside the
  worktree, when a process has its working directory there, when the worktree
  has uncommitted changes, or when its branch has commits that `main` lacks.
  `--force` overrides the last two. It then runs the `teardown` commands and
  deletes the worktree and its branch. Even with `--force`, it requires
  the exact sibling path, its matching Worktree Branch (not detached HEAD)
  and a successful `lsof` check for processes working there.
- **`behind`** warns when local `main` has commits that the current branch
  lacks. Check for conflicts before `devkit land` rebases the branch.
  The command names the overlap: the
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
  read-only and uses only local refs. A failed Git query exits nonzero
  instead of reporting a clean comparison. The Hook Baseline's
  [`pre-commit`](hook-baseline.md) hook prints the count and subjects,
  without the overlap; from the Hook Baseline 2.3.0 on, it points here for
  it.
- **Commands.** `setup` and `teardown` run through the shell in the worktree,
  with its mise environment, `DEVKIT_MAIN_WORKTREE` (the path of the main
  worktree), and `DEVKIT_WORKTREE_NUMBER`. A failing command stops `add`, `setup`
  or `remove`. `add` sets `HK=0` for Git worktree creation. Read-only
  status and diff queries set `GIT_OPTIONAL_LOCKS=0` to avoid taking the
  index lock.

## Creation progress and recovery

Use `devkit worktree add --jsonl --compact` for live progress without child output.
Choose either `--json` or `--jsonl`. Check the exit status as well as the result.
With `--json`, failure now prints a failure object on stdout instead of leaving
it empty. The success object has not changed.

As with [Land](land.md#machine-output), JSON Lines writes one UTF-8 object
per LF on stdout, without prose on either stream. Buffer partial lines,
ignore unknown v1 fields and events, and require a final successful result
and exit 0. An interruption can leave an incomplete stream.

```jsonl
{"v":1,"type":"phase","phase":"preflight"}
{"v":1,"type":"phase","phase":"create"}
{"v":1,"type":"created","number":3,"path":"/repo-wt3","branch":"repo-wt3","base":"main"}
{"v":1,"type":"phase","phase":"setup","step":1,"total":1}
{"v":1,"type":"result","outcome":"created","number":3,"path":"/repo-wt3","branch":"repo-wt3","base":"main"}
```

- `created` identifies the checkout **before** initialization. It does not
  confirm success. After creation, applicable phases are `trust`, `install`
  and `setup` (one-based step and total).
- `log` carries untrusted child output, never events. Concatenate `text`
  chunks (up to 4096 UTF-16 code units) by `stream` (`stdout` or `stderr`).
  Compact mode omits these records.
- Failure results have `outcome: "failed"`, `phase`, `code`, `message`, `path`
  and `recovery`. Preflight codes are `invalid-options`, `unknown-base` or
  `preflight-failed`. On `create-failed`, inspect Git: a branch or checkout
  may remain and could belong to another run. Do not infer ownership from
  the observed path or branch. A null path means no confirmed checkout. Recovery is null
  until creation succeeds. Failure results can also include the failed setup
  `step` and `total`, a child `exitCode` or `signal`, and a compact `log` path.
- After `trust-failed`, `install-failed` or `setup-failed`, the checkout
  remains. Run `recovery.retry.command` in `recovery.retry.cwd` after fixing
  the cause. Alternatively, `recovery.remove` supplies the command and
  working directory for forced removal, which **discards local changes**.

### Compact logs

For `add` and `setup`, `--compact` writes child output to a private
`devkit-worktree-*/setup.log` under the Git common directory. Success removes
the directory. On failure, resolve `log` against
`git rev-parse --path-format=absolute --git-common-dir` or follow the text
path. Logs may contain secrets. Delete the directory after diagnosis.
An interrupted run may leave an unreported `devkit-worktree-*` directory.
Check for leftover logs after an interruption.
Logging failures do not change the result. Text falls back to streaming;
machine modes warn without enabling raw logs (a JSONL `warning` event or a
JSON warning on stderr).

With `--compact` or `--jsonl`, child processes inherit stdin but run without
a controlling terminal. Use default text for interactive setup. Devkit forwards
SIGINT, SIGTERM and SIGHUP to the active process group and kills remaining
group members after at most ten seconds.

## Sibling worktrees in status

`status` compares the current checkout with each other local worktree, including
the main checkout and detached heads. Each side contributes its net changes
since its own merge base with local `main`, counting both the index and the
working tree even when they differ: commits, staged and unstaged edits,
deletions, both names of a rename and non-ignored untracked files. Falling
behind alone is not a change. Unlike `overlap`, this comparison runs even when
both branches are up to date. It neither predicts conflicts nor blocks landing.

- **HIGH**: both sides change the same repository-relative path.
- **LOW**: remaining paths differ but belong to the same declared workspace
  directory on both sides. Status uses the deepest package found by
  `@manypkg/get-packages`, including private packages but never the repository
  root. Discovery needs a root manifest and workspace metadata, including a
  lockfile for Bun, npm or Yarn. Without it only paths are compared.

Text shows findings and gaps only. In JSON, `siblings` contains:

- `compared`: number of siblings successfully compared by path.
- `warnings`: entries with `worktree` (absolute path), `branch` (null if detached)
  and `severity`. A `high` entry includes `path`; a `low` entry names the
  `package` directory and one example path per side (`ours`, `theirs`).
  Exact matches come first, then package matches, ordered by checkout and path.
- `skipped`: siblings with `worktree` and `reason` (`missing-checkout`,
  `no-merge-base` or `git-failed`).
- `limitations`: entries with `worktree` and `reason` when the comparison
  cannot start (`missing-main`, `no-merge-base`, `git-failed`) or workspace
  discovery fails (`packages-unavailable`). A package error does not hide path matches.

Each list shows at most ten entries. `omittedWarnings`, `omittedSkipped` and
`omittedLimitations` count the remaining entries in each list.
