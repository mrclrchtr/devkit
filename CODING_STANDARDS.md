# Coding standards

Rules for review that no automated check enforces. Bun's linter, formatter, and type checker, hk, and the tests cover the rest.

## Commands

- A command does one job of the standard stack that several repositories need. A value that differs between repositories is a key of `devkit.toml`, with a default that suits a repository without the file.
- Reuse established CLI conventions for equivalent behavior. Document intentional differences and their rationale.
- Every option, `devkit.toml` key, and environment variable a command reads or sets is described in `docs/reference/` in the same commit. A variable that an hk step of the Hook Baseline sets only for its own script, such as `DEVKIT_COMMIT_MSG`, is internal and needs no entry. `README.md` introduces devkit to its users and links there; it does not list every option. An option of `devkit` itself, such as `--version`, is a row of the README command table instead.
- A behavior that was not part of the task is named in the commit message, not only found in the diff.
- A command checks everything it can before its first change, and a destructive step comes last.

## Errors

- An error or warning states what failed, what is unchanged (`main unchanged`), and the next step for the reader. Human and machine-readable errors convey the same actionable reason and recovery guidance.
- An error that repeats tool output keeps its end, bounded to a fixed number of lines.
- A step that only warns reports its own failure as the warning; it never stops the command.

## Tests

- When a suite starts reading a repository file outside its existing inputs, add it to `testInputs` in `hk.pkl` in the same change. Review indirect reads too, including Git commands. If a dependency cannot be keyed reliably, leave the affected check uncached.

- A test of a command runs it through `bin/devkit.mjs` against a real Git repository in a temporary directory, with the user's Git configuration disabled. Logic that needs no repository, such as a parser, a matcher, or a formatter of tool output, is tested directly.
- In a test under `test/`, other tools (`mise`, `hk`, `gh`) are stand-in scripts first in `PATH`; such a test never needs the network or an installed tool. The `hk test` cases of the Hook Baseline (`pkl/hk.pkl`) test the steps against real tools and may run any tool that `mise.toml` pins, such as Bun.
- Every refusal of a command has a test that also asserts what stayed unchanged.
- A test added for a fix reproduces the reported failure: it fails against the code before the fix.
- Keep shared fixtures in `test/helpers.mjs` alongside `isolatedEnv`, `standIn`, `gitIn` and `devkit`. Use `temporaryDirectory` for per-test state and `suiteTemporaryDirectory` for a read-only template shared across tests. For identical pushed commits, register `pushedHistory()` once per suite; each call to the returned function gives the test its own repository and bare origin.

## Git

- A fix of a change that has not landed yet goes into that change's commit, so the changelog lists only behavior that a release shipped.
- A change of behavior in both Release Units (`docs/release.md`) is split into one commit per unit, unless one cannot ship without the other. The units release separately, so each commit documents only the behavior its own unit ships; the documents of the Hook Baseline go with the `pkl/` commit.
- A commit that breaks a Release Unit's contract, as the Rules of `docs/release.md` define it, is marked with `!` or a `BREAKING CHANGE:` footer that names the migration step, so the version bump and the release note follow from it.
- An hk step, a script, or a command that runs git on a repository other than the current one first removes the variables of `git rev-parse --local-env-vars`, such as `unset $(git rev-parse --local-env-vars)`. A Git hook sets `GIT_DIR`, so `git -C <other> init` there reinitializes the current repository and can set `core.bare = true` in the config that every worktree shares.

## Comments and documents

- A comment states why the code is as it is; the code states what it does.
- A change that makes a command run a tool updates every comment and document that says where the tool runs; search the repository for the tool's name, beyond the diff.
- Documents use the terms of `GLOSSARY.md`.
- A document that consumers read from `main` (a skill, `docs/reference/`, `README.md`) and that describes Hook Baseline behavior newer than the latest `pkl-v*` release names the first Hook Baseline version with it. To preview the bump since the last Hook Baseline release, run `mise exec -- git-cliff --bumped-version --use-branch-tags "$(git describe --tags --abbrev=0 --match 'pkl-v[0-9]*')..HEAD" --include-path 'pkl/**' --tag-pattern '^pkl-v[0-9]+\.[0-9]+\.[0-9]+$'`.
- Skills under `skills/` and `.agents/skills/` follow `.agents/skills/writing-for-agents/SKILL.md`.
