# `devkit land`

Land the current worktree branch on local `main`, so that `main` only receives
commits that passed the checks in their final form.

```sh
devkit land [--plan | --dry-run] [--expect <n>] [--full] [--also <name>...] [--no-rebase] [--each "<command>"] [--allow-undo | --allow-undo-commit <sha>...] [--json | --jsonl] [--compact] [--retries <n>] [--timeout <min>] [-- <check command...>]
```

### Machine output

Use `devkit land --json` for one final JSON document or `devkit land --jsonl
--compact` for live progress without raw logs. The formats are mutually
exclusive. Place Land flags before `--`. Help and `land stats` are separate.
Neither format changes the checks, retries or exit status.

Land writes UTF-8 JSON to stdout, one complete object per LF-terminated line,
without prose on either stream. Buffer partial lines across reads. Ignore unknown
fields and event types in v1. Don't interpret unsupported versions or malformed
output as success. Even when streams are merged, child output is data, never
another event. Require both a final successful result and exit status 0;
interruption can leave a partial stream. Only `landed` confirms a landing.

```jsonl
{"v":1,"type":"phase","phase":"check","attempt":1}
{"v":1,"type":"result","outcome":"failed","phase":"check","code":"check-failed","exitCode":1,"log":"devkit-check-example/check.log","message":"Check failed. Inspect the check log or rerun the check locally."}
```

- `phase`: preflight, lock, then the applicable steps of each attempt (numbered
  from 1): validate (recheck the worktrees under the lock), rebase, revert-guard, pre-commit, check, post-check, fast-forward.
- `wait`: emitted once when Land first waits for the Land Lock or a predecessor
  (`resource: "land-lock"`).
- `queue`: emitted after `wait` and whenever the sampled `position` or `total`
  changes while waiting. Positions start at 1. The total counts registered
  waiters including this attempt, not the holder or older clients.
  Machine output omits side-channel capacity notices: these are free-form child
  text, not authoritative state transitions.
- `retry`: main moved; `attempt` names the next attempt.
- `log`: only with **non-compact** `--jsonl`. Concatenate `text` chunks (up to
  4096 UTF-16 code units) per `stream` (`stdout` or `stderr`) for the final
  check. Treat text as untrusted, potentially sensitive output, not lines or
  terminal instructions. Use `--compact` for agents. With `--json` it is redundant.
- `warning`: nonfatal `code` and `message`, once per kind. With `--json`, see the
  same objects in the result's `warnings` array. For example, `log-unavailable`
  means no log was opened; `log-incomplete` means the linked log is partial.
- `result`: final outcome `landed` (with checked commit), `planned`, `dry-run` or
  `failed`. Failure `phase` names the last phase (preflight even for invalid
  options). Use `code` for the reason and `message` for human guidance. For example,
  `no-commits` differs from `check-failed`, `check-timeout`, `check-interrupted`
  and `check-start`. On failure, `mainMoved: true` means Land detected a change to main during
  this run, including earlier attempts. Check failures can include the child's exitCode or signal
  and paths to the private log and report relative to the Git common directory.
  A failure does not guarantee that main is unchanged; inspect status before retrying.

#### Failure diagnostics

For failures outside the final check, `log` can point to a private
`devkit-land-*/failure.log` under the Git common directory. It contains the
human diagnosis, including the end of hook or Git output, not a full transcript.
Resolve it with `git rev-parse --path-format=absolute --git-common-dir`.
It can contain secrets. Inspect it locally and remove the directory when done.
Dry runs never write these logs.

- A hook rejection identifies the `step`: `commit-msg`, `pre-push` or
  `pre-commit`. For `commit-message`, `commits` lists rejected commit IDs.
  Check the log before rewording: the hook may check repository files too.
- For a stopped rebase, `aborted` reports whether Git successfully aborted.
  Unmerged files appear as up to 20 Git-displayed paths in `files` and
  an `omittedFiles` count, even if a command caused the conflicts. Land uses
  Git's `--reschedule-failed-exec` to distinguish a failed `each` command
  from a failed pick (`conflict`) or a later Git error. If abort fails,
  inspect the pending rebase before continuing: Git can rerun that command.
  When available, `commit` is the original conflicting
  commit, or the replayed HEAD for a failed `each` step. Other steps are
  `timeout`, `interrupted` and `rebase`. The exit status is Git's, not that
  of the shell command. Commands and commit subjects stay out of the result.

#### Revert guard output

The `revert-preview` warning lists dry-run matches in `reverts`, using the
refusal format below with an extra `kind` (`refused` or `noticed`) per match.
When `behind` is true, the warning appears even with no matches because
rebasing can change the result.

Other warnings are `revert-preview-unavailable` when Land cannot compute
the preview, `unused-undo-approval` (with `commits` unused in any attempt) and
`possible-revert` for a nonblocking reversal outside dry runs. An invalid
commit approval fails with `invalid-undo-approval` and the rejected `approval`;
mixing the two approval
flags fails with `invalid-options`.

#### Revert refusals

When the guard refuses a reversal, the final `failed` result has
`code: "revert-guard"` and a `reverts` array for the last attempt only.
Each entry names the full commit ID (not the subject), up to 20 contributing
paths and the number of additional paths omitted. The guard examines at most
30 recent non-merge commits. For example, one entry might be:

```json
{
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "files": ["src/example.mjs"],
  "omittedFiles": 0,
  "total": { "undone": 12, "lines": 16 },
  "side": { "name": "deleted", "undone": 12, "lines": 12 }
}
```

`total` counts reversed and countable lines across both sides. Only when
the total alone would not block landing does `side` identify the decisive
`added` or `deleted` lines of the commit. Shared moves can give fractional
`undone` counts. Land rounds them to two decimal places after deciding.

#### Issue follow-up

Only a final `landed` result includes `issueFollowUp`, in both formats
including compact mode. A preview, plan or failure omits it, even if
finalization failed after main moved. Example field value:

```json
{
  "issues": [{ "repo": null, "number": 8 }, { "repo": "other/lib", "number": 9 }],
  "removeLabels": ["claimed"],
  "openDependents": {
    "command": ["gh", "issue", "view"],
    "json": "blocking",
    "jq": ".blocking.nodes[] | select(.state == \"OPEN\") | .url"
  }
}
```

`issues` lists closing references from the landed range in order, once per
repository and number (case-insensitive). A null repository means an unqualified
local reference. With no references, `issues` is empty; both other fields
remain present. `removeLabels` lists configured labels to remove (default: none).
Land neither contacts GitHub nor closes issues or removes labels.

To list open dependents, append the issue number to `command`, add `-R` and
the repository when non-null, then pass `--json` and `--jq` with the supplied
values. For example:

```sh
gh issue view 8 --json blocking --jq '.blocking.nodes[] | select(.state == "OPEN") | .url'
gh issue view 9 -R other/lib --json blocking --jq '.blocking.nodes[] | select(.state == "OPEN") | .url'
```

[GitHub CLI 2.108.0](https://github.com/cli/cli/blob/v2.108.0/api/query_builder.go)
requests only the first 50 dependencies before filtering for open issues.

### Reviewed check selection

By default Land runs the configured check or your replacement after `--`.
To opt in, review the [configuration example](configuration.md) against
your own runners. Upgrade all callers first. Keep a working full
`land.check` and hk commit, pre-push secret scan and pre-commit hooks on
`main` before adding `[land.selection]`. Keep CI independent: run the full
checks without local result reuse on pull requests and pushes to `main`.
Standalone verification does not use this policy.

In the example, changing only the report runs links. Changing the
JavaScript file runs links and tests. Add `--also services` to run the
extra check as well. Repeat `--also` to add more names. `--full` adds
`land.check` without dropping extras it does not cover. Full does not
disable runner caches. Neither the branch nor the caller may replace
the minimum with a command after `--`.

- Review every omitted check's direct and indirect reads. Use literal
  repository-relative file names in `paths`, not globs. A check without
  paths is extra-only. List additional data dependencies in `inputs`
  and runner code, configuration, imports, lockfiles and tool pins in
  `implementations`. These two lists also accept directory prefixes
  ending in `/`. Update them with each new reader. A missed dependency
  can leave local `main` broken until CI detects it.
- In `selection.covers`, name the checks that the full command includes.
  Each path-selected check must be covered. A named check may itself
  declare `covers`. Verify every relationship on identical inputs with
  deliberate failures before relying on it. Coverage is transitive;
  cycles and unknown names are errors. Land runs full first if required,
  then the remaining names alphabetically, once each, sequentially,
  stopping on failure with one shared check deadline.
- Under the Land Lock each attempt uses the policy on the verified
  `main` commit. It unions matches for the final tree diff, including
  deletions and both sides of moves. Empty diffs, unknown paths,
  non-regular or executable files, changed inputs and policy edits
  require the previous full command. New rules cannot reduce coverage
  until a later landing. Implementation paths declared on either side
  apply immediately: change the runner separately from its declaration.
  Non-UTF-8 paths stop Land because it cannot verify runner changes.
  Changes to implementations (including `hk.pkl`, `package.json`,
  `mise.toml`, `.mise.toml`, `mise.lock`, `hk-baseline.json` and `.gitattributes`) stop Land:
  review and remove selection in a separate full landing before migrating
  the runner. Do not rely on the same command string to prove coverage.
- Run from a clean repository root, including local-only files. Do not opt
  in with `merge.verifySignatures`: the guarded update cannot enforce it.
  Remove coverage overrides before running Land: `HK_SKIP_*`, `HK_PROFILE`,
  `HK_PROFILES`, `HK_EXCLUDE`, `HK_FILE`, `HK_CONFIG_DIR`, `HK_BASELINE`
  and Git keys starting with `hk.skip`, `hk.profile`, `hk.exclude`,
  `hk.file` or `hk.baseline`.
- Land repeats commit checks and the mandatory range
  scan after rebase. If the base moves before the selected checks start,
  Land stops: rerun it to verify the new range. Moves during a successful
  check use the normal retry budget for forward progress only. A rewrite
  of the selected base or main enabling selection during an unselected
  run requires a restart. Shadow comparison is disabled for
  selected attempts. `--plan` reports the base, tip, paths, coverage,
  fallback reasons and commands without running the selected checks.
  `--dry-run` defers selection. Machine output includes `selection`
  (base, tip, names and reasons); JSONL also emits a selection per attempt.

### Shadow comparison

Set both `land.shadow-path` and a non-empty `land.shadow-steps` list in
[configuration](configuration.md) to measure a possible shortcut. After
pre-commit on each attempt, including a retry or `--plan`, Land reports
the base and tip and names the steps that a path-only rule would omit.
Only a content edit to that one regular, non-executable file qualifies.
Mixed changes, renames, additions, deletions, edits to `devkit.toml` and
uncertain comparisons do not qualify. Like the configured check, the pilot
settings come from the start of the invocation, even on a retry. The names are labels, not commands or verified coverage.
A new reader on the base can invalidate the shortcut even on a match.

If Git cannot compare the revisions, the `shadow-unavailable` warning in
machine output includes a `comparisons` array with recovery guidance for each
failed comparison and its original revisions when available. They are not saved to local history.

The check and its failure behavior never change. An override after `--`
and `--dry-run` do not participate. Remove the settings to stop reporting.

### Land flow

```mermaid
flowchart TD
  A["Undamaged shared Git config; clean worktree on a branch other than main"] --> B["List commits; require current main with --no-rebase; check --expect"]
  B -->|"--dry-run"| R["Check local file overlaps, preview reversals and stop without changing either worktree"]
  B -->|"otherwise"| C["Run the repository's commit-msg hook on every message and its pre-push hook over the commits"]
  C --> T["Refuse local changes in main's checkout that overlap the branch"]
  T --> L["Take the Land Lock (wait while another land holds it)"]
  L --> D["Rebase onto main or verify the pinned base with --no-rebase"]
  D --> E["Refuse unapproved reversals of recent main commits and report smaller ones"]
  E --> V["With selection, repeat commit checks and the secret scan on the final range"]
  V --> P["Run the hk pre-commit steps on the changed files"]
  P -->|"--plan"| S["Stop without running the check or moving main"]
  P -->|"otherwise"| F["Run the check on the final tip"]
  F --> G["HEAD and worktree unchanged?"]
  G --> H["Fast-forward main to the checked commit in its worktree"]
  H -->|"Automatic rebase enabled, new commits prevent fast-forward, retries left"| D
  H --> W["In a Numbered Worktree, switch to its Worktree Branch at main and delete the landed branch"]
  W --> I["Print the commands that close the issues the landed commits close and list the issues they block"]
```

All checks must pass before land updates `main`.

- **Automatic rebase.** By default land rebases onto local `main` under the
  Land Lock and retries if new commits prevent a fast-forward. Run every
  check a rebase can invalidate inside land.
- **`--no-rebase`** protects a prior check or review that depends on the base.
  The branch must contain local `main` at startup. If `main` moves while land
  waits or checks, land stops without retrying. Run `git rebase main`, repeat
  verification and try again. This does not protect against edits to your own
  branch before land starts. The same base policy applies to `--plan` and
  `--dry-run`.
- **`--dry-run`** previews the commits, rebase, check command and target
  checkout. It checks the local preconditions, including `--expect` and file
  overlaps, without taking the Land Lock, changing either worktree, running
  hooks, rebasing or executing `--each` or the check. It cannot predict rebase
  conflicts. Choose either `--dry-run` or `--plan`, not both.

  The advisory revert preview uses the unique merge base of `main` and
  `HEAD` for both the diff to `HEAD` and the last 30 non-merge commits
  ending at that base. It applies the same guard rules and file exclusions
  and reports all matches even with approval flags. The preview grants no
  approval. Rebasing can change the diff or shift the 30-commit window.
- **`--plan`** reproduces the hooks without landing. It lists the commits and
  prints the required check command without running it. **The default rebase is real:**
  it can rewrite the current branch and runs `--each`, including a command
  from `devkit.toml`. All the usual safeguards and hooks through the pre-commit
  steps apply. Then land releases the Land Lock and stops without moving
  `main`, switching branches, deleting a branch, or printing issue commands.
  To reproduce a failure in a repository wrapper, use the same runtime and
  environment as the wrapper.
- **Shared Git config.** A `git init` that inherits a hook's `GIT_DIR` writes
  into the config every worktree shares
  ([jdx/hk#1888](https://github.com/jdx/hk/issues/1888)): `core.bare = true`
  hides the main checkout, and a `core.worktree` other than the main checkout
  makes the fast-forward work on another folder's files. land refuses both
  before it looks for `main`'s worktree and prints the `git config` command
  that repairs each.
- **Clean worktree.** Uncommitted and untracked files block landing, so a check
  cannot pass on files that are not part of the landed commits. The refusal
  names up to 20 of them, untracked ones with the age of their modification
  time, so files that another session put there stand out. An untracked
  directory is one entry; its time changes only when entries are added to it or
  removed from it.
- **Local-only files.** `allow-dirty` in the `[land]` table of `devkit.toml`
  lists files that users keep in the worktree on purpose and never commit,
  such as personal tool settings, as Git glob pathspecs relative to the
  repository root (`*` stays within a directory, `**` crosses directories).
  An untracked file or an unstaged change to a tracked file that matches does
  not block landing; a staged change to it still does, and so does every other
  file. land names the files it keeps out of the landed commits, rebases with
  `git rebase --autostash`, which applies their changes again after the rebase
  and also after an abort, without the stash stack that all worktrees share,
  and leaves them in place whatever the outcome. The pre-commit steps and the
  check run with them in the worktree, and `--each` with the untracked ones
  only, so list only files that no check reads.
  land refuses a landing whose rebase would change one of them, that is when
  the branch or `main` changes the same path, and names it.
- **`--expect <n>`** defaults to one, except that `--dry-run` previews any
  number unless given an explicit count. If more commits than expected are
  ahead of `main`, land can discount copies left by a rewrite of `main`.
  It lists predicted skips separately from the `n` intended commits. This
  requires automatic rebase, a linear branch and a unique match on `main`
  for each skip marked by `git log --cherry-mark`. Land compares paths,
  modes and full before-and-after blob IDs, so even whitespace matters.
  After each such rebase, including retries, land verifies the count and
  ordered changes against the original selection before pre-commit and the
  check. If they differ, inspect the rebased branch and original tip before
  retrying. For ambiguous matches, rebase and verify manually instead of
  increasing the count.
- **Commits.** Each message runs through the repository's `commit-msg` hook,
  and the commits of `main..HEAD` through its hk `pre-push` hook, as in
  [`devkit commits check`](commits.md#devkit-commits-check), so commits made with
  `--no-verify` meet the repository's own rules, and the Hook Baseline scans
  every commit for secrets. It warns, as `devkit commits check` does, about a
  breaking commit that counts for several Release Units.
- **Main's checkout.** Uncommitted and untracked files in the worktree that
  has `main` checked out stop the landing before the rebase when the branch
  changes the same paths, because the fast-forward could overwrite them after
  the checks; the error names the paths. Changes to other paths stay and do
  not block.
- **Land Lock.** Land holds `devkit-land.lock` in the Git common directory
  (`git rev-parse --git-common-dir`) from rebase through fast-forward and
  releases it even on failure. Only the first live attempt in registration
  order may acquire the lock or take over a dead holder's lock. Land checks
  process IDs and start times (`ps -o lstart`) to detect crashes and PID reuse.
  A paused predecessor still blocks the queue, even with a free lock. Resume
  or cancel it to proceed. FIFO prevents overtaking, not long waits: a handoff
  can cost another poll rather than going to whoever polls next.
  - Land reports the holder, phase and queue position, or the next worktree
    if the lock is free. It samples every half second, reports changes and
    reminds you each minute. Position 1 is next; the holder does not count.
    Optional reports in `devkit-land.lock.status/` supply the phase and can
    identify older waiters as unqueued.
  - FIFO applies only to queue-aware clients on the same host and local
    filesystem. In a group-shared checkout, use a common group and a umask
    that allows group writes (for example, `0002`) when creating the queue.
    Older clients still compete for the lock and can overtake
    or race a stale takeover. Upgrade all worktrees for ordered admission.
    The lock does not coordinate direct Git commands.
  - Land publishes a live entry in `devkit-land.lock.queue/` before appending
    its ticket to `order`. The append determines registration order. Dead
    entries are removed; the journal keeps 38 bytes per attempt without
    rotation so concurrent appends cannot be lost. Queue errors stop Land
    (result code `queue`) rather than bypassing FIFO. If the queue is corrupt,
    stop all lands before moving the queue directory aside and retrying.
- **`--timeout <min>`** (default 15) limits each step that runs while land
  holds the Land Lock: the rebase (with `--each`, the limit applies once per
  commit), the repeated range verification with selection, the pre-commit
  steps, and the final check (one shared deadline for all selected commands).
  A step that runs longer gets
  SIGTERM and, 10 seconds later, SIGKILL; land stops with `main` unchanged and
  releases the lock, so a hung test does not block every later land. Each step
  runs as its own process group and session, so the signals reach every
  process it started, and the step has no terminal to prompt on. Land forwards
  SIGINT, SIGTERM, and SIGHUP to the group, so Ctrl-C still stops it. Decimals
  are allowed (`--timeout 0.5`). Use `--timeout 30` for a single unusually
  expensive run. If normal checks regularly need more time, set `timeout = 30`
  under `[land]` in `devkit.toml`. Investigate repeated stalls before raising either limit.

  On a final check timeout, Land reports the budget and elapsed check time
  before cleanup (`budgetMs` and `elapsedMs` in the `check-timeout` result).
  To see concurrent steps, opt into [hk JSONL](https://hk.jdx.dev/cli/check.html#flags)
  in the project, for example `check = "mise exec -- hk check --all --quiet --format jsonl"`.
  This changes the check log to events, so the usual human failure headers
  may be absent. Land does not rewrite commands. It tracks a single hk v1
  event stream on stdout from a simple `hk check` or `mise exec -- hk check`
  command. Use public identifiers for step names, never secrets.
  `activeSteps` lists each observed `name` and `elapsedMs` since Land received
  its start, not CPU time or proof that it is stuck. An empty array means no
  observed step was active; `null` means unavailable (for example quiet text,
  wrappers, incomplete events, more than 256 steps, events over 1,048,576
  UTF-16 code units or unsupported names). Compact timeout output
  omits the replay command and failure excerpts.
- **Rebase.** A rebase can flatten merge commits. Use `--no-rebase` to
  preserve them. It is incompatible with `--each` (including `land.each`),
  which needs a rebase. A conflict or a failing `--each` aborts the rebase and
  leaves the branch as it was; the error names the conflicting files or the
  failing commit. When a commit write fails with a recognized signing
  diagnostic (GPG, 1Password or common SSH key and agent errors), Land reports
  `signing-failed` in the `rebase` phase after a successful abort. An unknown
  signer diagnostic can still appear as a generic rebase failure.
  Check your signing key and agent, then retry Land and approve any
  signing request. Land neither disables signing nor retries it automatically.
- **`--each "<command>"`** runs a fast check after every rebased commit
  (`git rebase --exec`), so every landed commit passes it, not only the tip.
  It runs without the repository-local Git variables
  (`git rev-parse --local-env-vars`, except the config overrides `GIT_CONFIG_PARAMETERS` and
  `GIT_CONFIG_COUNT`) that `git rebase --exec`
  exports in a linked worktree, so a test that runs `git` in a fixture
  repository does not reach this one. If the check reads installed packages,
  see [Dependency-sensitive per-commit checks](#dependency-sensitive-per-commit-checks).
- **Revert guard.** A branch built on a `main` that moved (for example squashed
  with `git reset --soft main` or amended onto it) carries the reverse of
  `main`'s new commits. If the branch reverses at least 80 % of the lines (at
  least 10) that one of the last 30 non-merge commits on `main` added, deleted, or changed
  in total, land stops: it deletes the lines the commit added or adds back the
  lines it deleted, in the same file. A reversed line does not count when the branch adds (or deletes)
  the same text at another place that reverses no recent commit, so moving
  recent code passes and moving it back does not. Lines with fewer than three
  letters or digits, such as `}`, do not count, and neither does a line deleted
  and added in the same file. The comparison ignores rename detection and the
  user's diff settings. Below the threshold land does not stop: when the
  branch reverses every countable line of a recent `main` commit, it prints a
  notice with the commit and its files before the checks run, because a
  deliberate one-line fix is what a later branch undoes without knowing.

  To approve only specific reversals, repeat `--allow-undo-commit <sha>`
  once per commit. Use at least four hexadecimal digits, unique among all
  Git objects. The ID must identify a commit directly, not a tag, and the
  commit must be reachable from local `main`. Land pins each full ID across
  retries. After each rebase, including retries, Land computes all matches
  before filtering out approved commits. An unused approval warns.
  Alternatively, `--allow-undo` permits all reversals and silences notices.

  If successive updates to generated files look like reverts, set
  [`land.revert-exclude`](configuration.md) to Git glob patterns relative to
  the repository root, for example `["**/.terraform.lock.hcl"]`. By default
  nothing is excluded. The guard ignores matching files in both the branch
  and recent commits, even for real rollbacks and deletions. Other checks
  still run and the files still land.

- **Pre-commit steps.** In a repository with `hk.pkl`, land runs
  `hk run pre-commit --check --from-ref main --to-ref HEAD` through mise: the
  read-only steps of the pre-commit hook on every file the branch changes, so
  commits made with `--no-verify` meet them too. The Hook Baseline's gitleaks
  step scans only the staged content there; the `pre-push` hook above scans the
  commits. The check command need not repeat these steps.
- **Check.** Every mode requires a check. Set `check` in the `[land]` table of
  `devkit.toml` to a non-empty shell command, or supply a command after `--` to
  override it only without reviewed selection. A bare `--` or a blank command is an error even with a default.
  A single argument runs through the shell (`-- "a && b"`); several
  arguments run as one program without a shell. Its output streams unless you use
  `--compact`, which keeps Land progress visible but sends check output only
  to the log. On failure, see the [failure summary](#failure-summary).
  Land names the checked HEAD and its main base. Except on compact timeouts, it gives
  a command to rerun just the check in its original directory. The command
  requires the same HEAD but does not restore local files or the environment.
  After a failure or timeout, land also reports available
  parallelism and recent load where supported. It samples the one-minute load
  average at check start, every five seconds and at failure, reporting the
  start, highest sampled and final values. Short spikes can go unobserved.
  Only on failure or timeout, on macOS and Linux, it uses `ps`
  to list up to five process names ranked by combined CPU usage and up to five
  recognizable test runner names, with counts, without command arguments.
  This snapshot is context, not proof of what caused the failure. A runner
  listed only as `node`, for example, cannot be identified as a test runner.
  Land runs the check on every landing and reuses no
  results, because only the check knows what it reads besides the tree (env
  files, local services, tool versions). To skip work that already passed on
  the same files, name a check that reuses its own results: hk steps with
  [`cache = true`](https://hk.jdx.dev/configuration.html) (and `cache_inputs`
  for what they read beyond their files), or a script that reruns only what
  did not pass on an unchanged tree. See [Reusing service checks after a rebase](#reusing-service-checks-after-a-rebase).
- **Defaults.** `--each` and `--timeout` default to the `[land]` table
  of `devkit.toml`.
- **Fast-forward.** `main` moves to the exact commit that was checked, in the
  worktree that has `main` checked out. Immediately before merging, land stops
  if that checkout switched branches or detached HEAD. If local changes in
  its checkout appear during the check and block the merge, the error
  names the paths. With reviewed selection, `--no-rebase` or predicted skips, land uses
  `git update-ref --stdin` to lock
  `main` at its recorded commit before `git read-tree -u -m` updates the index
  and checkout. If Git cannot confirm the update, inspect the checkout and
  ref before retrying: files may already have changed. A failed `post-merge`
  only warns; the commit landed, so repeat the hook, not the landing.
  By default land uses `git merge --ff-only`. Repositories
  requiring `merge.verifySignatures` must use that mode without selection and with all checks inside
  land, since the guarded update cannot enforce Git's signature policy.
  In those repositories, rebase manually to remove copies before landing.
- **`--retries <n>`** (default 1, ignored with `--no-rebase`): when a move of `main` prevents a fast-forward, for
  example by a `git pull` in its checkout, land prints the commits that arrived
  and starts again at the rebase, so the checks pass on the new `main` before it
  moves; it stops as usual on a conflict, a revert, or a failed check. After `n`
  retries it stops with the commits that arrived; `--retries 0` stops at the
  first move.
- **Worktree Branch.** In a Numbered Worktree (`<repository>-wtN`) that landed
  another branch, for example a Renovate branch, land moves the Worktree
  Branch `<repository>-wtN` to the landed commit, switches to it, and deletes
  the landed branch, which `main` now contains, so the next change does not
  start on a branch named after the landed one. Branches of the remote stay.
  The switch changes no file, because the Worktree Branch moves first. land
  creates a missing Worktree Branch and leaves one with commits that `main`
  lacks, or one that another worktree has checked out, and says why. `main` is
  landed at this point, so a failure here only warns. Other worktrees keep
  their branch.
- **Closed issues.** GitHub closes an issue that a closing keyword names
  (`Closes #8`, `fixes: owner/repo#8`, `Resolves https://github.com/owner/repo/issues/8`)
  only when the commit is pushed. After the fast-forward, land asks you to
  comment on each issue with the outcome and its impact before closing it.
  It prints a `gh issue close` command for each issue; with
  `remove-labels` in `devkit.toml`, each is followed by
  `gh issue edit --remove-label` for those labels. Then it prints, for each
  issue, a `gh issue view --json blocking` command that lists the open issues
  it blocks through GitHub's issue dependencies, also in other repositories:
  each of them gets a comment on what shipped, because that can differ from
  the plan it waited for.
  It does not run them, so it needs neither `gh` nor the network. Without
  closing keywords it prints nothing more.

Examples:

```sh
devkit land --dry-run --expect 2 -- pnpm verify
devkit land --plan --expect 2 -- pnpm verify
devkit land --expect 2 --each "pnpm typecheck" -- pnpm verify
devkit land -- "bun run lint && bun run test"
```

## Failure summary

Land saves the check's stdout and stderr together in a private, unique
`devkit-check-*` directory under the Git common directory. Success removes
the directory. On failure or timeout, follow `Full log:` to inspect the output
and remove the directory when done. For long paths, resolve
`<git-common-dir>` with `git rev-parse --path-format=absolute --git-common-dir`. Logs may contain secrets. If logging
fails, text mode streams instead. Machine modes warn without enabling raw logs. Neither diagnostics nor reports affect whether
Land accepts the check. The replay command reruns the original check, not
Land's diagnostic collection.

Land recognizes failed hk step headers in either stream, even before a long
diff. For compact text output, Land also sets `HK_OUTPUT_DIR` to a private
directory for this check unless the variable is already set (even to an
empty value). Land never reads a user-supplied directory. Nested hk runs
should clear the variable so they do not replace the outer hook's step logs.

After a normal nonzero exit, Land reads explicit failed headers from those
[hk step logs](https://hk.jdx.dev/configuration.html#output-dir). A plain
stderr header is not evidence of failure. Where unambiguous, Land shows
a capacity timeout before execution or Node or Bun test counts. Missing, hidden or inconclusive output leaves the existing
diagnostics available. Land skips step logs on interruption or timeout.
On compact text timeouts it flags failure headers or report entries without
printing their contents or attributing the timeout to them.

For test names and reasons,
the check can write one UTF-8 JSON file (at most 256 KiB) to the fresh
absolute path in `DEVKIT_LAND_FAILURE_REPORT` before exiting:

```json
{
  "version": 1,
  "totals": { "failed": 1, "passed": 42, "skipped": 0, "errors": 0 },
  "failures": [
    {
      "step": "test",
      "file": "src/jobs.test.ts",
      "name": "jobs > rejects overflow",
      "reason": "unexpected-resolution"
    }
  ]
}
```

The check owns conversion from its runner. Supply one entry per failure
with a required step or suite name. Other fields and totals are optional.
Use safe, single-line identifiers and a short reason code (lowercase ASCII
letters and hyphens, starting with a letter, up to 48 characters). Never
copy raw assertions, environment values or parameter payloads into these
fields. Use a relative file name and suite-qualified test name to distinguish
repeated names. Land groups entries by step, limits the summary to 1,500
characters and counts omitted entries. `Report:` points to the complete
accepted report. Missing or unreadable reports leave the hk steps and log
path available.

### Optional Vitest reporter

Use the Vitest version pinned in devkit's `package.json` (initially 5.1.2).
Install Vitest in your project and append
`--reporter=@mrclrchtr/devkit/vitest` to the **same** `vitest run` command.
Keep your existing reporters. For example, to keep agent output and a JSON
timing file while including test line numbers in Land:

```sh
vitest run --includeTaskLocation --reporter=agent \
  --reporter=json --outputFile.json=timings.json \
  --reporter=@mrclrchtr/devkit/vitest
```

Vitest is not a runtime dependency of devkit. The reporter is silent and
inactive without `DEVKIT_LAND_FAILURE_REPORT` or when replaying blobs with
`--merge-reports` (replays contain runtime metadata). It uses the hk step `test`.
For another step, configure the reporter in Vitest instead, for example
`reporters: ['agent', ['@mrclrchtr/devkit/vitest', { step: 'integration' }]]`.
Use a fixed step name of up to 64 ASCII letters, digits or `_.:-`, starting
with a letter or digit. Invalid values fall back to `test`.

Vitest titles can contain parameters or secrets. Instead, Land shows positions
such as `src/jobs.test.ts — Suite 2 > Test 3 (line 42)`. Suites and tests are
numbered separately from 1 within each parent. Paths are relative to the Vitest project root.
Unsafe or outside paths are replaced by a module number.
A project number distinguishes
matching paths across projects. The line appears only when Vitest supplies it.

To publish a label, set `meta.devkitName` on that suite or test:

```ts
describe('jobs', { meta: { devkitName: 'Jobs' } }, () => {
  test('rejects overflow', { meta: { devkitName: 'Rejects overflow' } }, checkOverflow)
})
```

**Use only fixed, public literals.** The reporter cannot tell whether a value
already present at collection came from the environment. It ignores later
changes and labels identical to the parent's. Labels start with a letter or
number and allow letters, numbers, spaces, dots, underscores and hyphens
(up to 64 characters). Repeated and parameterized labels include positions.

Only final test outcomes count, so retries count once and pending tests do not
count. Module, suite and unhandled errors count separately from failed tests.
Errors ignored by Vitest's `dangerouslyIgnoreUnhandledErrors` do not count.
The report contains fixed reason codes, not exception text. A run without
failures writes nothing. Invalid results, write failures and reports over
256 KiB leave Land's usual diagnostics available without changing the test
exit status. Use one run per path: reports are not merged, and the last
successfully published failure report wins.

## Dependency-sensitive per-commit checks

If a check reads installed packages, run the repository's frozen install
command before the check **on every commit, including the first**. The Hook
Baseline's checkout, merge and rewrite hooks do not install before each
`--each` check. Even if the first commit leaves its parent's lockfile
unchanged, `node_modules` may still contain a later commit's dependencies.

For example, to check a tracked copy of files from a patched dependency:

```sh
devkit land --expect 2 --each 'pnpm install --frozen-lockfile && pnpm skills:check'
```

To make this the default, set `each` in the existing `[land]` table of
`devkit.toml`:

```toml
[land]
each = "pnpm install --frozen-lockfile && pnpm skills:check"
```

Use `&&` so a failed install skips the check. If either command fails, land
reports the failing commit and aborts the rebase. Git restores the branch,
but `node_modules` may still reflect an intermediate commit or a partial
install. After an abort, rerun the frozen install in the restored worktree
(`pnpm install --frozen-lockfile` in this example).

For checks that do not need installed packages, pass just the check command.
Land adds no install step to `--each`.

## Test a land wrapper

Run the real wrapper against the installed devkit in your tooling contract
suite, including on dependency-only updates. For example, run
`sh test/land-wrapper.sh` from the project root and fail the suite on a
nonzero exit. Adapt the runtime, script path and fixture files to your
wrapper. The absolute path lets it resolve the project's dependencies
while running Git in the fixture.

Here `--check probe` is a wrapper option that selects a harmless package
script. The wrapper must pass its usual devkit options and `--dry-run`
**before** the check separator `--` and propagate the CLI's output and exit
status. Use only `--dry-run`: `--plan` can rebase and run hooks.

```sh
set -eu
wrapper="$PWD/scripts/land.mjs"
vars=$(git rev-parse --local-env-vars)
unset $vars
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
root=$(mktemp -d "${TMPDIR:-/tmp}/land.XXXXXXXX")
root=$(cd "$root" && pwd)
trap 'rm -rf "$root"' EXIT
cd "$root"
git init -q -b main repo
git -C repo config user.name "Wrapper test"
git -C repo config user.email test@example.invalid
printf '%s\n' '{"scripts":{"probe":"touch checked"}}' >repo/package.json
git -C repo add package.json
git -C repo commit -qm "chore: initialize fixture"
git -C repo worktree add -q -b repo-wt1 ../repo-wt1
cd repo-wt1
echo change >README.md
git add README.md
git commit -qm "docs: update readme"

node "$wrapper" --dry-run --check probe >../preview || { cat ../preview; exit 1; }
cat ../preview
grep -qF 'Dry run complete' ../preview
test ! -e checked
```

The completion line distinguishes a real preview from a wrapper that exits
early. To verify the test once on v3, temporarily add `--allow-rebase` to
the wrapper's devkit arguments **before** `--`. Expect a nonzero exit naming
that option, then remove it and rerun. After `--` it belongs to the check.

## Waiting and execution time

At the end of a real attempt, including a failure, land reports total time,
time acquiring the Land Lock and execution (total minus wait). Check time
includes all attempts at the final check and is part of execution, not extra.
Preflight and cleanup also count as execution, not time holding the lock.

Capacity wait is separate: the time with at least one reported request
waiting across rebase, pre-commit and the final check, including retries.
Two waits covering seconds 0–30 and 10–40 count as 40 seconds. Other checks
may run during that time, so it is **not** subtracted from execution.
No reports or an unfinished wait give `n/a`, not a measured zero. Lost
reports and older wrappers can leave gaps. Host-load guards are not queues.

Land checks commit messages and runs pre-push before waiting. It does not
run a preparation hook while waiting ([#124](https://github.com/mrclrchtr/devkit/issues/124)).
The final check remains mandatory under the lock. Only the consumer can
[reuse results after verifying inputs on the final tree](#reusing-service-checks-after-a-rebase).
A clean rebase alone proves nothing about those inputs.

In one Octalog run ([#92](https://github.com/mrclrchtr/devkit/issues/92)),
545.5 of 646.1 seconds were spent waiting. The entire final check took 88.3
seconds, a ceiling on possible savings under the lock, not time a cache
could recover from the preceding wait. Both later attempts in #124 failed
in `terraform:lock:check`. Warming the [OpenTofu plugin cache](https://opentofu.org/docs/cli/config/config-file/#provider-plugin-cache)
for `init` does not fix those [connection resets](https://github.com/mrclrchtr/octalog-next/issues/1325):
[`providers lock`](https://opentofu.org/docs/cli/commands/providers/lock/)
queries upstream registries by default and updates the lock file.

Two isolated trials with OpenTofu 1.13.11 timed `init -backend=false -lockfile=readonly`
across Octalog's bootstrap and production roots. A cold start took 9.1–11.8 s,
installed providers took 0.6–2.4 s and a plugin cache hit took about 0.3 s.
These are samples, not bounds. One trial also timed filling an empty cache:

| State while waiting | Time saved under the lock | Work while waiting |
| --- | --- | --- |
| Cache already warm | 0 s from further warming | Redundant lookup |
| Cache miss, fill completed and usable | 8.8–11.5 s versus cold; 0.3–2.1 s versus installed | 5.9 s to fill |
| New base invalidates all prepared inputs | 0 s | Entire fill wasted (5.9 s if completed) |

All four sampled Octalog worktrees already had provider directories. We did
not measure holder slowdown. With providers installed, delaying the holder
by just 0.3–2.1 s would offset the observed savings. Reconsider preparation
only if contention tests show a net gain with isolated resources, capacity
available without waiting and inputs the consumer can verify after rebase.

## `devkit land stats`

`devkit land stats [--days <n>] [--purpose <verification|diagnostic|benchmark>] [--attempts] [--json]`
summarizes attempts that finished in the
last `n` × 24 hours (positive integer, default 14) across all local worktrees.
The report shows elapsed time overall, by worktree and by outcome, Land Lock acquisition
time for attempts that reached it, and final check duration by selection
(`configured` for `land.check`, `override` for a command after `--`,
`selected` for reviewed selection including full fallbacks).
Text reports show times in seconds, with sample count, mean, median and nearest-rank p90.
Use `--attempts` for one line per invocation with its completion time,
outcome, elapsed time, Land Lock wait and capacity wait. Distributions
omit missing measurements. Failures name the stage or reason. A branch already behind at startup is
distinct from a detected move of `main` during an attempt. A retry inside
one land counts as another check run, not another attempt. Separate
invocations are never linked. Only the check knows which steps it reused;
devkit does not infer that from timings or output.

To measure a whole landing, set `DEVKIT_CAPACITY_PURPOSE` on Land itself.
For example, `DEVKIT_CAPACITY_PURPOSE=benchmark devkit land` **really lands**
and marks the attempt and inherited [capacity requests](capacity.md#devkit-capacity-stats).
Preserve the variable through wrappers. Setting it only inside a check
cannot mark its parent. Empty or unknown values fail before preflight and
the Land Lock, even for `--plan` and `--dry-run`.

Stats defaults to `verification` regardless of the environment. Use
`devkit land stats --purpose benchmark --attempts` or `--purpose diagnostic`
to inspect other attempts. The report counts excluded attempts by purpose
but omits them from every statistic, estimate and attempt listing.
Older entries without a purpose count as verification; unknown markers
are invalid. No history is rewritten.

After argument parsing, each real land records one line on completion in
`devkit-land.jsonl` in the Git common directory, including the worktree
directory name when available, not commands, output or full paths.
Plans and dry runs never write history. A killed process or failed write
can leave missing data; recording failures only warn. Stats skips malformed
records with a warning. History stays local until you remove the file;
it never decides whether a check runs.

### Shadow statistics

With the [shadow comparison](#shadow-comparison) enabled, each real configured
check records its comparison and actual check outcome (`passed` or `failed`).
The optional `shadow` array in local history follows `checksMs` in run order,
including retries. Each entry contains `candidate`, `reason`, `outcome` and,
for matches, the first 32 distinct proposed step labels matching
`^[A-Za-z0-9:._-]{1,80}$`. These are labels only. The comparison stores no
paths, commands, Git output, raw errors or environment values.

A single qualifying edit is a match (`candidate: true`). A different path,
a configuration change, a change other than one regular edit or a negative
ancestry test is a non-match (`false`). Git errors are inconclusive (`null`).
Only matches and non-matches enter the match rate. Missing or invalid entries
contribute nothing, not even a non-match. If array lengths differ, stats
ignores the whole comparison array without dropping the attempt.

A retry counts as another run. Only a match on the final run of a successful
landing counts as a landed candidate. For example, a match followed by a
non-match and a successful landing counts as one match in two runs and zero
landed candidates. Times measure **full check attempts**, including setup, failures to start
the command and failed runs, not potential savings. A match proves neither safe omission nor actual reuse.

### Land stats JSON

Use `devkit land stats --json --purpose benchmark --days 7 --attempts` to
compare individual attempts and aggregate results. On success stdout contains
one JSON document. Warnings go to stderr. The report never includes raw
history rows or commands.

All durations are in milliseconds. Each distribution contains `n` (sample
count), `mean`, `median` and nearest-rank `p90` without display rounding.
Missing measurements do not count as zero. With no samples, `n` is zero
and the other three values are null.

- `days`, `purpose`, `records` (matching attempts), `excluded` (counts for
  both other purposes) and `purposeFlag` (`--purpose`) follow
  [capacity stats](capacity.md#devkit-capacity-stats). Even with no matches
  the report includes these fields, empty distributions and empty group arrays.
- `mainMoved` counts attempts during which main moved. `timingMs` contains
  the `elapsed`, `lockWait` and `capacityWait` distributions.
- Each entry in `outcomes` has an `outcome` and an `elapsedMs` distribution.
  Each entry in `worktrees` has a `name` and an `elapsedMs` distribution.
  Attempts without a worktree name still count in `records`, so worktree
  counts can sum to less than that total.
- `checks` groups the `durationMs` distribution by `selection` (`configured`,
  `override` or `selected`). Each retry contributes another check run.
- `shadow` appears only with valid shadow records. It reports `compared`,
  `candidates`, `matchRate` (fraction or null without comparisons),
  `inconclusive`, `landedCandidates`, and `reasons` (counts across all recorded
  comparisons). `passed` and `failed` count candidate checks only.
  `candidateMs` and `nonCandidateMs` are full check attempt duration distributions.
- Each entry in `metrics` has a `name`, an `elapsedMs` distribution counting
  each matching attempt once across retries and kinds, and a `kinds` array.
  Each kind reports `kind` (`step`, `total` or `legacy`), a `reused` count,
  an `executedMs` distribution excluding reused and unstarted checks, and
  `outcomes` and `reasons` mapping labels to counts across all reports of that
  kind. Both maps are null for legacy metrics.
- `estimates` reports the number of reused steps (`reused`), the number with
  sufficient data (`covered`) and their summed `avoidedMs`. This is a partial
  sum when coverage is incomplete and null when nothing is covered, including
  when nothing was reused. Parallel checks can overlap. Its `groups` array
  includes only groups with reuse. Each has `name`, `selection`, `context`
  (null if absent), `reused`, `samples` (eligible execution count),
  `baselineMs` (median) and `avoidedMs` (baseline times reuse count).
  Both durations are null with fewer than three samples.
- Only `--attempts` adds the `attempts` array. Each entry contains `finished`
  (ISO 8601 UTC), `outcome`, `elapsedMs`, `lockMs` and `capacityWaitMs`.
  Unknown waits are null. Measured zero waits are 0.

### Reporting individual checks

Only the final check command receives `DEVKIT_LAND_METRICS_FILE`, the absolute
path of a private temporary file shared across retries of that land. Reporting
is optional: if the variable is set, append one JSON object per line before
the check exits. Ignore write errors; metrics must never decide the check result.

```json
{"name":"tests:unit","durationMs":1250,"reused":false}
{"name":"lint","durationMs":0,"reused":true}
```

Use non-sensitive labels, never commands or secrets. Names must match
`^[A-Za-z0-9:._-]{1,80}$`, durations are nonnegative safe integers in
milliseconds, and `reused` is a boolean. Devkit ignores invalid lines and
extra fields. Keep reports below 256 KiB per land. Devkit discards larger
reports and removes the temporary file on completion, including failure.

Stats shows reuse counts and timings of executed checks per name. It also
shows the elapsed time of whole land attempts reporting that name, once
per attempt even for repeated names. Report a summary label such as
`verify:full` to compare modes. Groups can overlap; do not sum them.

### Decisions and estimated check time

Existing three-field reports appear as Legacy. To report decisions, add
`kind` (step or total) and `outcome` (passed, failed, interrupted or not-started).
Emit one row per step per check run, even on a fully reused early exit,
then a separate total. Set `reused` only for confirmed passed results,
never for shadow candidates. Emit zero duration for reuse and unstarted
steps. A failed or interrupted execution counts as executed; a step that
never started does not. A reused total identifies a fully reused run.

```json
{"name":"test:app","kind":"step","context":"full","stepId":"app","durationMs":42000,"reused":false,"outcome":"passed","reason":"previous-failure"}
{"name":"lint","kind":"step","context":"full","durationMs":0,"reused":true,"outcome":"passed","reason":"validated-reuse"}
{"name":"verify:full","kind":"total","durationMs":43000,"reused":false,"outcome":"passed","reason":"prerequisite"}
```

Optional `reason` is one of validated-reuse, tree-changed, inputs-changed,
environment-changed, context-changed, cache-disabled, mode-mismatch,
missing-evidence, previous-failure, not-run (no prior execution),
prerequisite or unknown. Only report causes you can establish. An execution
alone proves no cause. For local diagnosis in devkit, run
`hk check --all -S test -S test-bun -v` to see hashed files
and explicit hits, not a diff against the previous key. A different working
directory can change the key even with identical inputs.

Use a stable non-sensitive `context` for comparable work (for example
`full` or `local`). For a step wrapping a reservation, set a unique
`stepId` within the check run and pass the same value as
`DEVKIT_LAND_STEP_ID` only to reservations timed inside that step.
Both labels allow 1–48 ASCII letters, digits, underscores or hyphens.
Never use paths, commands, errors or environment values as labels or reasons.

Within the selected window, stats estimates each reused step at the median
of at least three successful executions with the same name, context and
selection. It subtracts the union of that step's identified queue waits,
not those of parallel steps. Ambiguous waits, missing context, nonpositive
samples, legacy reports, totals and reuse are not baselines. Do not report
warm cache hits as executions. Stats shows the sample count, reports
insufficient data below the minimum and sums only covered reuses, with
coverage over explicitly reused steps. This estimates aggregate check time,
not CPU savings or elapsed time saved: parallel steps can overlap.

## Reusing service checks after a rebase

Pass the repository's full retry command to `devkit land` with
`--no-rebase`. Let that command decide what to rerun on the final commit
under the Land Lock. Do not select a smaller command before taking the lock
or rely on a manual assertion that services passed. Devkit still runs the
hooks and refuses to land if `main` moves while waiting or checking.

For example, a repository can limit reuse to an upstream change to `hk.pkl`:

1. Record a full pass against a clean committed branch, including its base,
   tip, step results and inputs outside Git (such as environment settings,
   tool versions and service state).
2. In the retry command, check that `main` advanced from the recorded base
   and only changed `hk.pkl`. Verify that the branch replayed unchanged.
   For a linear branch that did not touch `hk.pkl`, compare the ordered
   per-commit changes before and after the rebase, including paths, file
   modes and full blob IDs (`git diff-tree -r --raw --no-abbrev --no-renames -z`
   with each parent and commit). `--expect` alone does not prove unchanged inputs.
3. Rerun the affected checks, including the checks defined by `hk.pkl`.
   Reuse a service result only if all its inputs and prerequisites are
   demonstrably unchanged. Report the changed paths and why each step ran
   or was reused. Run the full suite on an upstream migration, an edited
   replay, missing or stale evidence, a newer failure or any unknown input.

### Test with two numbered worktrees

Start A and B on the same `main`. Record a full pass in A. Land only an
`hk.pkl` change from B, then run `git rebase main` in A and land with the
retry command. Check that the output names `hk.pkl`, the affected checks
run and only proven service results are reused. Repeat with a migration in
B or an edit during replay in A: expect the full suite even at the same
commit count.

To test the lock, start A's landing while B holds the lock and let B land
first. A must stop without landing. In a separate run, advance `main` from
its checkout during A's check: A must again stop. Rebase and let the retry
command evaluate the new tip rather than carrying over its decision.
