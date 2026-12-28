# Changelog

## [5.4.0](https://github.com/mrclrchtr/devkit/compare/v5.3.0...v5.4.0) (2026-12-28)

Land can now select checks using reviewed rules, Doctor reports setup findings as JSON, and buffered checks can show live capacity notices.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### `devkit land`

- Opt in with `[land.selection]` to run checks based on changes since the verified base. Without it, Land still runs the full configured check or your override. Upgrade all callers before opting in, remove command overrides after `--` from wrappers, and keep full checks in CI. [#111](https://github.com/mrclrchtr/devkit/issues/111)
- Use `--plan` to see which checks Land would run and why. With selection enabled, add named checks with `--also` or include the full check with `--full`.

### `devkit doctor` and setup

- `doctor --standard --json` returns versioned findings by ID, including current and target values and reasons for missing evidence. The setup skill reuses this report when available. [#194](https://github.com/mrclrchtr/devkit/issues/194)
- Doctor recognizes hk’s `--format jsonl` as a logging option for Land. A matching command does not certify which checks its scripts run. [#193](https://github.com/mrclrchtr/devkit/issues/193)
- The setup skill allows one retry for a clear mechanical error introduced by its own edits, unless the repository has stricter rules. [#192](https://github.com/mrclrchtr/devkit/issues/192)

### Local capacity

- Land shows live capacity notices even when check output is buffered. Node and Bun runners can do the same with `withCapacityProgress` from `@mrclrchtr/devkit/capacity`. [#191](https://github.com/mrclrchtr/devkit/issues/191)
- Pitchfork lists reservations as `project/checkout/phase` so you can tell which worktree is using capacity.

### CLI help

- Command help now describes previously undocumented options.

## [5.3.0](https://github.com/mrclrchtr/devkit/compare/v5.2.0...v5.3.0) (2026-12-26)

You can now compare full check times for shadow matches and non-matches, and CI watches stop early when GitHub cannot find the commit.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### devkit land

- With shadow comparison enabled, `devkit land stats` reports the match rate, how often matching checks passed or failed, and how long full checks took for matches and non-matches. Each retry counts separately. No checks are skipped. [#113](https://github.com/mrclrchtr/devkit/issues/113)
- When Git cannot compare revisions, the `shadow-unavailable` warning in machine output explains how to recover from each failed comparison.

### GitHub

- `devkit github run watch` tells you to push the commit or select a pushed commit with `--commit` when GitHub cannot find it. If the commit exists but Actions has not created a run yet, the watch keeps waiting.
- The [GitHub guide](https://github.com/mrclrchtr/devkit/blob/main/docs/reference/github.md#inspect-a-blocker-chain) shows how to inspect two levels of cross-repository issue blockers in one query and distinguish open blockers from work in progress. [#130](https://github.com/mrclrchtr/devkit/issues/130)

### Local capacity

- For optional foreground reservations, use Pitchfork 2.40.0 or later instead of a custom build. The setup guide recommends one global mise pin so projects and worktrees share the same CPU budget.

## [5.2.0](https://github.com/mrclrchtr/devkit/compare/v5.1.0...v5.2.0) (2026-12-26)

Land makes it easier to diagnose check timeouts, locate Vitest failures, and compare landing attempts.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### devkit land

- Check timeouts now show the time limit and elapsed time. With hk JSONL enabled, Land also lists observed steps still running and their elapsed times. Compact timeout output omits failure excerpts and replay commands but keeps the log path. ([#182](https://github.com/mrclrchtr/devkit/issues/182))
- Add `--reporter=@mrclrchtr/devkit/vitest` alongside your existing Vitest reporters to locate failures by file and test position without exposing test titles or exception messages. ([#175](https://github.com/mrclrchtr/devkit/issues/175))
- Use `devkit land stats --json` to compare filtered attempts in scripts without parsing terminal output or reading private history files. ([#157](https://github.com/mrclrchtr/devkit/issues/157))

### setup-devkit

- The setup skill now recommends running worktree startup checks in sequence, with automatic stashing and overwriting ignored files disabled during the merge. ([#180](https://github.com/mrclrchtr/devkit/issues/180))

## [5.1.0](https://github.com/mrclrchtr/devkit/compare/v5.0.0...v5.1.0) (2026-12-22)

Preview reversals before landing, follow worktree and CI progress live, and keep benchmarks out of verification statistics.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### devkit land

- Use `--dry-run` to preview reversals, then repeat `--allow-undo-commit <sha>` to approve only the intended commits on `main`. Land checks again after rebasing. [#152](https://github.com/mrclrchtr/devkit/issues/152)
- JSON and JSONL results show which commits, files and line counts triggered a refusal. Successful landings list referenced issues and follow-up actions without changing GitHub. [#151](https://github.com/mrclrchtr/devkit/issues/151)
- Machine output identifies rejected commits, conflicting files and failed per-commit checks. Land now distinguishes recognized signing failures from conflicts and catches pre-push rejections even when the hook prints nothing.
- `--compact` names failed hk steps and, when available, shows test counts or explains that a capacity timeout prevented the tests from starting. [#150](https://github.com/mrclrchtr/devkit/issues/150)

### GitHub Actions and issues

- Use `devkit ci inspect <job-url>` to compare step timings with an earlier attempt or a previous success. Add `--step <number>` to find hk checks that started without a recorded finish. [#134](https://github.com/mrclrchtr/devkit/issues/134)
- `devkit github run watch --jsonl` streams status changes, retry warnings and the final outcome without raw logs. Workflow names such as `timeout.yml` no longer cause retries on a 404. [#138](https://github.com/mrclrchtr/devkit/issues/138)
- `devkit github issues publish` accepts native single-select issue fields in batches. It validates selections before creating issues and restores missing or changed selections on `--resume`. [#158](https://github.com/mrclrchtr/devkit/issues/158)

### devkit worktree

- Follow creation and setup with `add --jsonl`. On failure, `add --json` now returns a failure object instead of empty stdout, with recovery instructions if the checkout exists. The success object is unchanged. [#137](https://github.com/mrclrchtr/devkit/issues/137)
- Use `--compact` with `add` or `setup` to keep setup output in a private log that devkit removes on success.

### Capacity and Land statistics

- Set `DEVKIT_CAPACITY_PURPOSE` to `diagnostic` or `benchmark` to exclude experiments from default statistics and Land estimates. Use `--purpose` with `devkit capacity stats` or `devkit land stats` to view them separately. [#118](https://github.com/mrclrchtr/devkit/issues/118)
- `devkit capacity stats` warns that sampling can miss CPU and memory use by short-lived processes.

## [5.0.0](https://github.com/mrclrchtr/devkit/compare/v4.0.0...v5.0.0) (2026-12-20)

This release raises the Node.js minimum, queues concurrent landings in order, and helps you spot overlapping work and slow checks.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### ⚠ BREAKING CHANGES

- devkit now requires Node.js 26.15.0 or newer, or Bun. Update Node.js pins in local toolchains, wrappers and CI jobs that run devkit before upgrading. Bun users need no changes.

### `devkit land`

- Waiting worktrees now take turns in registration order and show their queue position. Upgrade all local worktrees to prevent older clients from jumping the queue. [#127](https://github.com/mrclrchtr/devkit/issues/127)
- Use `--json` for the final result or `--jsonl --compact` for live progress without raw check logs. Wrappers can distinguish a successful preview from an actual landing. [#133](https://github.com/mrclrchtr/devkit/issues/133)
- `land stats --attempts` separates lock waits from capacity waits for each attempt. When checks report reuse decisions, stats shows why steps ran or were reused and estimates how much check time reuse avoided. [#129](https://github.com/mrclrchtr/devkit/issues/129)

### Worktrees

- `devkit status` warns when another local worktree changes the same path or a different file in the same workspace package. Warnings include uncommitted changes and never block landing. [#126](https://github.com/mrclrchtr/devkit/issues/126)
- Worktree commands now handle checkout paths containing line breaks.

### `devkit capacity`

- When a CPU budget appears to be missing, diagnostics now suggest comparing the supervisor used by the failing check with the one in your shell before configuring another budget. [#122](https://github.com/mrclrchtr/devkit/issues/122)
- CPU estimates now explain when the configured weight already matches usage and when sampling may have missed short-lived processes.

### `devkit release`

- `release prepare` now calculates the version from the latest tag for the selected unit even when that tag points to an empty Release Commit.
- Broken-link diagnostics for npm tarballs now suggest checking the relative link as well as the package contents.

### `devkit ci stats`

- Compare GitHub Actions job and step timings with `devkit ci stats --workflow <file>`. Add `--run <id>` to see which jobs and steps slowed down most compared with earlier runs. [#132](https://github.com/mrclrchtr/devkit/issues/132)

### Setup and automation

- The setup skill now checks existing work before proposing changes and points agents to the installed CLI help and bundled reference. [#117](https://github.com/mrclrchtr/devkit/issues/117)
- The new [CLI output reference](https://github.com/mrclrchtr/devkit/blob/v5.0.0/docs/reference/output.md) explains which formats wrappers can rely on and where live progress can pause. [#135](https://github.com/mrclrchtr/devkit/issues/135)

## [4.0.0](https://github.com/mrclrchtr/devkit/compare/v3.1.0...v4.0.0) (2026-12-17)

Land now summarizes failed checks automatically, and local capacity statistics show CPU usage by worker limit.

**Hook Baseline:** `pkl-v2.3.3` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### ⚠ BREAKING CHANGES

* Remove `--failure-pattern` and its argument from `devkit land` invocations in wrappers and CI. Remove `failure-pattern` from `[land]` in `devkit.toml`. No replacement setting is needed.

### devkit land

* Failed hk steps appear beside the replay command, even after a long diff. Checks can add test names and reasons by writing JSON to the path in `DEVKIT_LAND_FAILURE_REPORT`. [#121](https://github.com/mrclrchtr/devkit/issues/121)
* Use `--compact` to see progress without streaming check output. On failure or timeout, Land points to the full private log. It may contain secrets; delete it after inspection.
* To avoid false revert warnings for generated files, set `land.revert-exclude` to repository-relative Git globs. The guard also ignores real rollbacks and deletions of matching files. By default, all files remain protected. [#109](https://github.com/mrclrchtr/devkit/issues/109)
* Overlap checks and rebase conflict reports now cover the whole repository even from a subdirectory with `diff.relative` enabled. [#114](https://github.com/mrclrchtr/devkit/issues/114)
* After landing, Land reminds you to comment on the outcome and its impact before closing linked issues.

### devkit capacity stats

* Set `DEVKIT_CAPACITY_WORKERS` on the reservation command to compare runs by worker limit without changing runner settings. Unreported limits appear as `unknown` in text and `null` in the new JSON profile field `workers`.
* Compare sampled CPU usage with your reservation. Stats show average, p90 and peak core usage, plus the percentage of reserved capacity used.
* After at least 20 valid measurements without contention, `suggestedCpu` can suggest a weight to test. It never recommends a reduction: sampling can miss short-lived processes.

## [3.1.0](https://github.com/mrclrchtr/devkit/compare/v3.0.0...v3.1.0) (2026-12-16)

This release makes Land easier to troubleshoot, coordinates local checks across projects, and adds tools for repository audits and GitHub sub-issues.

**Hook Baseline:** `pkl-v2.3.2` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### `devkit land`

- See who holds the lock, which worktrees are waiting, and how long each phase took. Repeated wait messages are shorter. ([#92](https://github.com/mrclrchtr/devkit/issues/92), [#93](https://github.com/mrclrchtr/devkit/issues/93))
- After a failed or timed-out check, see the checked revisions, a guarded diagnostic command, and available host metrics including starting and peak load. ([#96](https://github.com/mrclrchtr/devkit/issues/96), [#99](https://github.com/mrclrchtr/devkit/issues/99))
- After a rewrite of `main`, `--expect` can discount verified copies of commits already on `main`. If a rebase fails, Land reports the actual Git state and how to recover. ([#101](https://github.com/mrclrchtr/devkit/issues/101), [#104](https://github.com/mrclrchtr/devkit/issues/104))
- When Land refuses a change that would undo recent work on `main`, it shows the affected files and reversed line counts. ([#88](https://github.com/mrclrchtr/devkit/issues/88))
- Set `land.shadow-path` and `land.shadow-steps` to see which steps a single-file rule would omit. Land still runs the full check. ([#107](https://github.com/mrclrchtr/devkit/issues/107))

### `devkit capacity`

- Use `run` to queue selected local check phases across worktrees and projects with Pitchfork, `status` to inspect the live budget, and `stats` to compare timings and resource use. Upgrade devkit before adding capacity settings to `devkit.toml`. ([#94](https://github.com/mrclrchtr/devkit/issues/94))

### `devkit github issues publish`

- Preview a batch of sub-issues with `--dry-run`, publish and verify their links and dependencies, or resume an interrupted batch with `--resume`. ([#106](https://github.com/mrclrchtr/devkit/issues/106))

### `devkit doctor` and setup

- Use `devkit doctor --standard` to compare repository versions and settings with the standard. The setup skill uses the same report. A completed survey exits successfully even when settings differ or a source is unavailable. ([#89](https://github.com/mrclrchtr/devkit/issues/89), [#90](https://github.com/mrclrchtr/devkit/issues/90))

### `devkit status`

- Before reusing a worktree, see up to ten commits not yet on `main` and the command to list them all. ([#95](https://github.com/mrclrchtr/devkit/issues/95))

## [3.0.0](https://github.com/mrclrchtr/devkit/compare/v2.0.0...v3.0.0) (2026-12-14)

`devkit land` now rebases automatically, expects one commit by default, and reports landing times and outcomes across local worktrees.

**Hook Baseline:** `pkl-v2.3.2` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### ⚠ BREAKING CHANGES

- Remove `--allow-rebase` from wrappers and CI. `devkit land` now rebases onto local `main` and retries if new commits prevent a fast-forward. Even `--plan` can rewrite your branch. Use `--dry-run` for a read-only preview.
- Run checks that a rebase could invalidate inside `devkit land`. If a prior check or review depends on the exact base, pass `--no-rebase`. This requires an up-to-date branch, stops if `main` moves, and cannot be combined with `--each` or `land.each`.
- For multiple commits, pass `--expect <n>` to `devkit land`, including with `--plan`. Both now expect one commit unless you specify a count. `--dry-run` still previews any number by default.

### `devkit land stats`

- See where landing takes time and why attempts fail across local worktrees. The report covers the last 14 days by default, including lock wait times and final check durations. Use `--days <n>` to change the window.
- To see timings and reuse counts for individual checks, have your final check command append one JSON object per check to `DEVKIT_LAND_METRICS_FILE`. [Reporting format](https://github.com/mrclrchtr/devkit/blob/v3.0.0/docs/reference/land.md#reporting-individual-checks).

## [2.0.0](https://github.com/mrclrchtr/devkit/compare/v1.7.0...v2.0.0) (2026-12-13)

Devkit now protects checks run before landing, previews landings and releases, and reports worktree and CI results as JSON.

**Hook Baseline:** `pkl-v2.3.2` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### ⚠ BREAKING CHANGES

* `devkit land` now stops if the branch lacks local `main` or if `main` moves during landing. Run `git rebase main`, repeat verification and try again. To keep automatic rebases and retries, add `--allow-rebase` to wrappers or CI and run every check a rebase could invalidate inside `land`. This flag is required for `merge.verifySignatures` and for `--each` on branches with merge commits. [#82](https://github.com/mrclrchtr/devkit/issues/82)
* `devkit worktree behind` now exits nonzero when a Git comparison fails. Check the exit status before parsing JSON or assuming the branch is current. Before `worktree remove`, ensure the numbered sibling has its matching branch checked out and `lsof` works, even with `--force`.

### devkit land

* Preview commits, file overlaps and the check command with `--dry-run`. Unlike `--plan`, it never runs hooks or rebases.
* Set `land.check` in `devkit.toml` to share a default check. A command after `--` overrides it.
* The [landing guide](https://github.com/mrclrchtr/devkit/blob/v2.0.0/docs/reference/land.md#reusing-service-checks-after-a-rebase) explains when a retry can safely reuse service checks. [#83](https://github.com/mrclrchtr/devkit/issues/83)

### Worktrees

* Use `devkit status` to see local changes, overlapping files and the recorded land lock holder, or `devkit worktree list` to compare all checkouts with local `main`. Both commands and `worktree add` support `--json`.
* Retry a failed installation in place with `devkit worktree setup`.

### Setup

* `devkit doctor` checks configuration, tools and hook registrations without running hooks.
* The `setup-devkit` skill checks for updates to devkit, the Hook Baseline, hk and gitleaks, then proposes migrations from the intervening release notes.

### CI and releases

* Use `devkit commits check --strict` to reject a missing base instead of checking only the tip. An all-zero base for a new branch still checks the tip.
* Read commit diagnostics and CI results with `devkit commits check --json` and `devkit github run watch --json`.
* Preview the version, draft notes and planned file changes with `devkit release prepare --dry-run` without fetching tags or writing files.

## [1.7.0](https://github.com/mrclrchtr/devkit/compare/v1.6.1...v1.7.0) (2026-12-13)

You can now reproduce land hook failures without moving `main` and stop verification early when a branch falls behind.

**Hook Baseline:** `pkl-v2.3.1` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).

### devkit land

- `--plan` runs the hooks and lists the commits, then prints the final check command without running it or moving `main`. **The rebase is real:** it can rewrite your branch and runs any configured `--each` command. [#60](https://github.com/mrclrchtr/devkit/issues/60)

### devkit worktree behind

- `--fail` exits 1 if your branch is missing any commit from local `main`, even when the changed files don’t overlap. Without the flag, warnings still exit 0. [#73](https://github.com/mrclrchtr/devkit/issues/73)

### setup-devkit

- The setup skill checks that your branch includes local `main` before surveying the repository and keeps Renovate settings that local tests or scripts read. [#64](https://github.com/mrclrchtr/devkit/issues/64)
- Setup guidance now limits gitleaks exceptions to the affected rules and files and shows how to keep unsupported files out of formatter runs. [#62](https://github.com/mrclrchtr/devkit/issues/62)

## [1.6.1](https://github.com/mrclrchtr/devkit/compare/v1.6.0...v1.6.1) (2026-12-08)

`devkit docs links` checks code-span paths that start with `./` correctly, and `devkit land` reliably stops its step when it is interrupted.

### devkit docs links

* A code-span path that starts with `./` is checked like the same path without it. A tracked `./README.md` is no longer reported as untracked, a project path such as `./CLAUDE.md` in a skill no longer as missing, and a skill's own `./references/x.md` no longer as untracked. A span that still starts with `.`, `..`, or an empty segment, such as `./../x`, is skipped, also in a skill. Reports keep the span as written. An `absent-paths` entry such as `./CLAUDE.md`, added as a workaround, keeps working. ([#58](https://github.com/mrclrchtr/devkit/issues/58))

### devkit land

* A Ctrl-C, SIGTERM, or SIGHUP that reached `land` right after it started a step (the rebase, the pre-commit steps, or the check) could kill `land` and leave the step running. `land` now forwards it to the step in every case, exits with 1, and releases the land lock.

## [1.6.0](https://github.com/mrclrchtr/devkit/compare/v1.5.0...v1.6.0) (2026-12-08)

`devkit worktree behind` names the files that `main`'s new commits share with the branch, `devkit docs links` can check a repository's own skills and installed dependencies, and `devkit --help` prints help.

### devkit worktree behind

* `behind` now names the overlap: the commits on local `main` that change files the branch also changes, in its commits since the merge base or in the working tree (staged, unstaged, untracked; a rename counts with both paths). It lists those commits first, each with the shared files, and asks to rebase now; without overlap it says `no overlap` and asks to rebase before you verify further or land. An agent that has not committed yet learns about the overlap too. ([#56](https://github.com/mrclrchtr/devkit/issues/56))
* The text output changes in every case: overlapping commits come before the newest subjects, and all of them are shown, also beyond ten.
* New `--json` prints `{ "behind": <n>, "overlap": [{ "commit", "subject", "files" }] }` with full hashes, newest first, and `{ "behind": 0, "overlap": [] }` without a local `main`, so a harness can run it before each prompt and report only a change.

### devkit docs links

* New `[docs] include` in `devkit.toml` names prefixes under `.agents/`, `.pi/`, and `.claude/` to check, such as a skill the repository maintains itself (`.agents/skills/release/`); `ignore` still wins. Without it, the agent directories stay skipped. ([#55](https://github.com/mrclrchtr/devkit/issues/55))
* In a skill, a directory with a `SKILL.md`, a code-span path is resolved from the skill directory first and then from the repository root, as the Agent Skills specification defines bundled file references. A span such as `references/guide.md` is checked even when the repository root has no `references/`. This applies to every skill, also outside the agent directories. ([#55](https://github.com/mrclrchtr/devkit/issues/55))
* A file in a symbolically linked directory, such as a linked skill, is checked once, at its target; named files are resolved through symbolic links too. ([#55](https://github.com/mrclrchtr/devkit/issues/55))
* New `[docs] installed-roots` in `devkit.toml` names installed directories, such as `node_modules/@earendil-works/pi-coding-agent`. A code-span path under one of them must exist in the file system; a missing root is reported once, with the hint to install the dependencies first. ([#54](https://github.com/mrclrchtr/devkit/issues/54))

### devkit

* `devkit`, `devkit --help`, and `devkit -h` print the command list, and `devkit <command> --help` or `-h` prints that command's usage, on stdout with exit 0. An unknown command still fails with the usage on stderr; arguments after `--`, such as the check command of `land`, never ask for help. ([#53](https://github.com/mrclrchtr/devkit/issues/53))

### Documentation

* The README recommends `HK_QUIET=1` in the environment of coding agents (hk 2.16.0 or newer): a passing hook then prints nothing instead of putting every step into the agent's context. ([#40](https://github.com/mrclrchtr/devkit/issues/40))
* The Hook Baseline's documentation in `docs/reference/` describes the `main-behind` step's new pointer to `devkit worktree behind`; it ships in the next pkl release.

## [1.5.0](https://github.com/mrclrchtr/devkit/compare/v1.4.0...v1.5.0) (2026-12-07)

devkit now also sets up repositories without `package.json`, such as Gradle or Maven projects, by pinning devkit in mise, and the setup skill starts a new repository from scratch.

### Setup skill

* A repository without `package.json` can get one, with a package manager, or stay without it. Without it, the skill pins Node.js and `npm:@mrclrchtr/devkit` in mise instead of a devDependency, passes `devkit.hooks(null)` in `hk.pkl` to leave out the install hooks, and runs `mise exec -- devkit` in CI. This needs the Hook Baseline 2.2.0 or newer; the skill stops while that is not released.
* The skill sets up a new repository from scratch: it runs `git init -b main` in a directory without Git, renames a trunk not named `main` or stops, pins Node.js and the package manager in mise for a new `package.json`, and creates `mise.toml` when the repository has no mise configuration. Without an origin on GitHub, the CI check is reported as open instead of blocking the setup.

### Renovate preset

* Updates of devkit pinned in mise, the dependency `npm:@mrclrchtr/devkit`, are proposed without the cooldown, like `@mrclrchtr/devkit` in `package.json`.

### Documentation

* The README opens with the problems devkit solves and a diagram of the workflow; one Quick start section, the setup skill first and then six steps by hand, replaces the separate Setup, CI, and Renovate sections.
* `docs/reference/` describes a repository without `package.json`: the Hook Baseline's `commit-msg` hook takes devkit from `node_modules` or, without it, from `PATH` (devkit 1.4.0 or newer), and its CI job runs `mise exec -- devkit commits check`. This ships in the Hook Baseline 2.2.0.

## [1.4.0](https://github.com/mrclrchtr/devkit/compare/v1.3.0...v1.4.0) (2026-12-07)

`devkit land` cleans up after landing another branch from a Numbered Worktree and points to the issues a closed issue unblocks; `devkit worktree behind` and `devkit --version` are new, and `devkit release publish` and `devkit docs links` check links that leave the package.

### devkit land

* In a Numbered Worktree that landed another branch, land now moves the Worktree Branch `<repository>-wtN` to the landed commit, switches to it, and deletes the landed branch, also a Renovate branch. It creates a missing Worktree Branch; it leaves one with commits that `main` lacks, or one checked out elsewhere, and says so. These steps only warn on failure, because `main` is landed by then. ([#46](https://github.com/mrclrchtr/devkit/issues/46))
* After the close commands, land prints for each closed issue a `gh` command that lists the open issues it blocks through GitHub's issue dependencies, and asks to comment on them with what shipped once the user agrees. land itself still runs neither `gh` nor the network. ([#41](https://github.com/mrclrchtr/devkit/issues/41))

### devkit release

* `devkit release publish` refuses a packed Markdown file whose relative link names a file the tarball does not ship, a link that is dead under `node_modules/<name>/`. Link such files with an absolute URL instead. ([#48](https://github.com/mrclrchtr/devkit/issues/48))
* The changelog draft of `devkit release prepare` now links issues from `Refs` footers, not only from `Closes` and `Fixes`.

### devkit docs links

* `devkit docs links` now checks links to `blob/main` and `tree/main` of the repository's GitHub `origin` like relative links, file and heading, so a renamed file no longer breaks them unnoticed. It reads the remote offline; without a GitHub `origin` it skips them.
* A link with a malformed `%` escape is reported as "malformed % escape" instead of a bare `URIError`.

### devkit worktree behind

* New `devkit worktree behind` prints how many commits local `main` has that the branch lacks, with the newest ten subjects, and always exits 0, so a verify script can run it first. ([#49](https://github.com/mrclrchtr/devkit/issues/49))

### devkit

* New `devkit --version` prints the installed version. ([#45](https://github.com/mrclrchtr/devkit/issues/45))
* The npm package ships `CHANGELOG.md`, so an agent updating a repository finds the release notes and migration steps under `node_modules/@mrclrchtr/devkit/`. ([#44](https://github.com/mrclrchtr/devkit/issues/44))
* devkit now requires Node.js 22.12 or newer (`engines`), the oldest version its tests run on; it was `>=22`. A repository that runs devkit on Node.js 22.0 to 22.11 must update Node.js.
* The Hook Baseline's documentation in `docs/reference/` describes the new `main-behind` step and the devkit version check of the `commit-msg` hook; both ship in the next pkl release. ([#42](https://github.com/mrclrchtr/devkit/issues/42), [#43](https://github.com/mrclrchtr/devkit/issues/43))

## [1.3.0](https://github.com/mrclrchtr/devkit/compare/v1.2.0...v1.3.0) (2026-12-06)

devkit gets two new commands, `devkit commit-msg` to check commit messages with the shared commitlint configuration and `devkit github run watch` to wait for a CI run, and `devkit land` explains more of the cases where it stops or warns.

### devkit land

* `allow-dirty` in the `[land]` table of `devkit.toml` lists local-only files as Git glob pathspecs, such as personal settings in a tracked `.pi/settings.json`. An untracked file or an unstaged change that matches no longer blocks a landing; land names the files it keeps out of the landed commits and refuses a landing whose rebase would change one of them. Staged changes and every other file still block. ([#26](https://github.com/mrclrchtr/devkit/issues/26))
* A landing refused for a dirty worktree lists up to 20 paths with their status, untracked ones with the age of their last change. With `status.showUntrackedFiles = no` land used to miss untracked files and land anyway; it now sees them. ([#16](https://github.com/mrclrchtr/devkit/issues/16))
* On an `--expect` mismatch, land lists the branch commits that `main` already has under other hashes, for example after a `git pull --rebase`, and suggests `git rebase main` to drop them. ([#38](https://github.com/mrclrchtr/devkit/issues/38))
* A branch that completely reverses a small recent commit on `main` (below the revert guard's 10 lines) now gets a notice before the checks naming the commit and its files. The exit code is unchanged; `--allow-undo` silences it. ([#28](https://github.com/mrclrchtr/devkit/issues/28))

### devkit commit-msg

* New `devkit commit-msg <file>` checks one commit message with commitlint and the shared configuration that devkit ships: config-conventional, a blank line after the title as an error, and a breaking marker only on `feat`, `fix`, `perf`, `refactor`, and `revert`. A repository needs no commitlint dependency or configuration of its own. The Hook Baseline's `commit-msg` hook will run it; ADR 0004 records commitlint as the commit-message tool of every repository. ([#32](https://github.com/mrclrchtr/devkit/issues/32))

### devkit commits check

* `devkit commits check` and `devkit land` warn about a breaking commit that changes files of several Release Units, because it makes each of them a major release. The warning never fails the check.

### devkit github run watch

* New `devkit github run watch [<run-id> | --commit <sha>]` waits for the newest CI run of a commit through transient GitHub errors and prints one line `<conclusion> <url>`: exit 0 on success, 1 with the Run Failures for any other conclusion, 2 when the run is still going at `--timeout`. ([#12](https://github.com/mrclrchtr/devkit/issues/12))

### Documentation and setup

* The README is now a user guide with a command table; the full reference moves to `docs/reference/`, which the npm package now ships, so agents read the reference of the installed version.
* The README explains that land keeps no check results and points to checks that reuse their own, such as hk steps with `cache = true`. ([#15](https://github.com/mrclrchtr/devkit/issues/15))
* The `setup-devkit` skill pins the hk version the Hook Baseline needs even inside the release cooldown, releases gitleaks false positives with `targetRules`, handles steps that read only the Git index, and names the commitlint step and what it replaces. ([#29](https://github.com/mrclrchtr/devkit/issues/29), [#30](https://github.com/mrclrchtr/devkit/issues/30), [#31](https://github.com/mrclrchtr/devkit/issues/31))

## [1.2.0](https://github.com/mrclrchtr/devkit/compare/v1.1.0...v1.2.0) (2026-12-05)

`devkit land` gets safe for parallel and unattended use: lands queue behind a lock, recheck when `main` moves, and stop hung steps; `devkit commits check` and `devkit land` now scan every commit for secrets through the `pre-push` hook.

### devkit land

* Lands of one repository queue: a land holds the Land Lock from the rebase to the fast-forward, and another land waits, printing which branch, worktree, and process holds it. ([#3](https://github.com/mrclrchtr/devkit/issues/3))
* When `main` moves during the check, for example by a `git pull` in its checkout, land prints the commits that arrived, rebases, and checks again. `--retries <n>` (default 1) limits this; `--retries 0` stops at the first move. ([#3](https://github.com/mrclrchtr/devkit/issues/3))
* Each step under the lock (the rebase with `--each`, the pre-commit steps, and the check) now stops after `--timeout <min>` minutes, default 15, also `[land] timeout` in `devkit.toml`. A check that runs longer now fails: set a higher timeout for it. A stopped step gets SIGTERM and 10 seconds later SIGKILL, so a hung test no longer blocks every later land; Ctrl-C still stops it.
* The steps run without a terminal and the pre-commit steps without stdin, so a step that prompts fails instead of waiting.
* A land takes over the lock of a crashed holder, also when its process ID was reused by a newer process.
* Uncommitted or untracked files in `main`'s checkout that overlap the branch now stop the land before the rebase, naming the paths, instead of failing the fast-forward after the full check. Changes to other paths do not block. A failed fast-forward names its cause. ([#23](https://github.com/mrclrchtr/devkit/issues/23))
* land refuses a shared Git config that a `git init` with a hook's `GIT_DIR` damaged (`core.bare = true`, or a `core.worktree` pointing elsewhere), which could fast-forward `main` on another folder's files, and prints the `git config` command that repairs it. ([#25](https://github.com/mrclrchtr/devkit/issues/25))
* A failed check keeps more of its output for the summary (the last 200,000 instead of 20,000 characters).

### devkit commits check

* `devkit commits check` and `devkit land` run the repository's hk `pre-push` hook over their range next to the `commit-msg` hook, so the Hook Baseline's secret scan covers every commit, also in CI and commits made with `--no-verify`. `commits check` reports the rejections of both hooks together. Without `hk.pkl` or a `pre-push` hook, both warn and skip it. ([#22](https://github.com/mrclrchtr/devkit/issues/22))

### Documentation and setup

* The README has a new CI section: the standard CI is `devkit commits check` plus `hk check --all`, the same checks as a landing.
* The `setup-devkit` skill now also aligns a repository's CI and checks the `pre-push` hook of the Hook Baseline.

### Renovate preset

* The description of the Hook Baseline rule no longer claims that CI does not run the hooks; the rule itself is unchanged.

## [1.1.0](https://github.com/mrclrchtr/devkit/compare/v1.0.0...v1.1.0) (2026-12-05)

devkit can release a Pkl package as a second Release Unit next to the npm packages, and the Renovate preset updates the Hook Baseline import.

### devkit release

* With `pkl = "<dir>"` in the `[release]` table of `devkit.toml`, the PklProject in that directory becomes the Release Unit `pkl`, with `pkl-vX.Y.Z` tags, the Release Commit `chore(pkl): release X.Y.Z`, and the changelog `<dir>/CHANGELOG.md`. Without the key, releases work as before.
* `devkit release prepare --unit pkl` drafts the version and notes from the commits that change the unit's directory only. With `pkl` set, the npm unit skips commits that change only that directory; a commit that changes both counts for both.
* `devkit release plan` writes the additional output `unit` (`npm` or `pkl`).
* `devkit release create` tags a pkl Release Commit and attaches the four files of `pkl project package` to its GitHub release, which stays a draft until all files are uploaded and never becomes "Latest". A rerun uploads only what is missing.
* `devkit release publish --check` builds and checks the Pkl package of a pkl Release Commit before the tag consumes the version; without `--check` it publishes nothing for the pkl unit.
* The first changelog section of a unit without an earlier tag links its release instead of a broken compare link. A repository that enables the pkl unit drops the `pkl-` prefix in its `cliff.toml` heading as it drops `v` (see the README).

### Renovate preset

* The preset updates the Hook Baseline import (`package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/…`) in a repository's `hk.pkl` from the `pkl-v*` releases, without the cooldown, in its own pull request without automerge, because a new Hook Baseline can change what a repository's hooks reject. ([#20](https://github.com/mrclrchtr/devkit/issues/20))

## [1.0.0](https://github.com/mrclrchtr/devkit/compare/v0.1.0...v1.0.0) (2026-12-04)

devkit grows from `devkit land` into the shared toolkit of our repositories: new commands for releases, worktrees, commit messages, Markdown links, and CI failures, an optional `devkit.toml`, a shared Renovate preset, and a stricter `devkit land`.

### ⚠ BREAKING CHANGES

* **land:** In a repository with `hk.pkl`, `devkit land` now runs the read-only steps of the hk pre-commit hook on every file the branch changes and fails when one fails. Such a repository needs `mise` and `hk` wherever it lands, including CI. Migration: fix what `hk run pre-commit --check --from-ref main --to-ref HEAD` reports on open branches, and drop steps from your check command that only repeat the pre-commit hook.

### devkit release

* `devkit release prepare` picks the next version from the commits since the last tag (or `--version`), sets it in `package.json` and in the packages that `release.packages` names, and drafts the first `CHANGELOG.md` section with git-cliff. Preparing an untagged version again keeps the curated notes and drafts only the new commits.
* `devkit release plan` turns a GitHub Actions event into a plan (checks, release, or publish) and refuses a malformed Release Commit or a version whose tag sits at another commit.
* `devkit release create` tags a verified Release Commit and creates the GitHub release from the first `CHANGELOG.md` section. A rerun creates only what is missing and never moves a tag.
* `devkit release publish` packs and checks every package before the first publish, then publishes exactly the checked tarballs to npm, dependencies first. `--check` stops after the checks, so CI can run it before the tag consumes the version. Versions already on npm are skipped, so a rerun finishes a partial publish.
* New `[release]` keys in `devkit.toml`: `packages`, `package-changelogs`, `pack`, and `verify`.

### devkit land

* After the fast-forward, `land` prints the `gh issue close` commands for the issues that the landed commits close, because GitHub closes them only on push. With `[land] remove-labels` in `devkit.toml`, it also prints the `gh issue edit --remove-label` commands. It runs none of them. ([#8](https://github.com/mrclrchtr/devkit/issues/8))
* The revert guard no longer mistakes moved code for a revert. It now also refuses a branch that adds back lines that a recent commit deleted or that reverses a rename, and the user's diff settings no longer hide a revert. ([#5](https://github.com/mrclrchtr/devkit/issues/5))
* `--each` runs without the Git variables that `git rebase --exec` exports in a linked worktree, so a test that runs `git` in a fixture repository no longer reaches the real one. ([#11](https://github.com/mrclrchtr/devkit/issues/11))
* `--each` and `--failure-pattern` default to the `[land]` table of `devkit.toml`.
* With `hk.pkl`, commit messages are checked through `hk run commit-msg` via mise, so the check no longer depends on installed Git hooks.

### devkit worktree

* `devkit worktree add` creates the next numbered worktree (`<repository>-wtN`), trusts its mise configuration, installs dependencies from the lockfile, and runs the `[worktree] setup` commands.
* `devkit worktree remove <N>` refuses to remove a worktree that has uncommitted changes, unmerged commits, or a process working in it (`--force` overrides the first two), runs the `[worktree] teardown` commands, and deletes the worktree and its branch.

### More commands

* `devkit commits check` checks every commit message of a range against the repository's `commit-msg` hook. CI can replace its shell loop with one call.
* `devkit docs links` checks relative links, heading anchors, and repository paths in inline code of Markdown files. `[docs] ignore` and `absent-paths` in `devkit.toml` tune it.
* `devkit github run failures [<run-id>]` prints the failure excerpts of a workflow run's failed jobs. Without an ID it takes the newest failed run of `HEAD`.

### Configuration

* An optional `devkit.toml` at the repository root sets the defaults of the commands. A command-line option overrides it, and an unknown table or key is an error. Parsing it adds devkit's first runtime dependency, `smol-toml`.
* Every command now says when it runs outside a Git repository instead of failing with a bare `fatal: not a git repository`.

### Renovate preset

* `default.json` is a shared Renovate preset. Extend it with `"extends": ["github>mrclrchtr/devkit"]`. It sets labels, the time zone, a seven-day minimum release age (except for `@mrclrchtr/devkit` and security updates), and groups for routine updates, GitHub Actions, hk, Biome, and Terraform. It is read from `main`, so changes reach repositories without a release.

### Releases of devkit

* devkit is now released by CI: a pushed Release Commit is verified, tagged, and published to npm through trusted publishing. `v*` tags are protected and never move.
