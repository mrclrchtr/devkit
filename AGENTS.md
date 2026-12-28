## Workflow

- Work in a numbered worktree. Find one with `node bin/devkit.mjs worktree list` or create one with `node bin/devkit.mjs worktree add`. If installation fails, fix the cause and run `node bin/devkit.mjs worktree setup` in the new worktree. If dependencies are missing, run the original checkout's `bin/devkit.mjs` by absolute path from there.
- In an existing numbered worktree, run this as one command before reading code. Wait for it to finish before running other Git commands in that worktree. On failure, stop and report the error.

  ```sh
  git status --short --branch &&
    git merge --ff-only --no-autostash --no-overwrite-ignore main &&
    node bin/devkit.mjs status
  ```
- For formatting and lint fixes, run `hk fix <changed files...>`.
- When writing tests, check [test/helpers.mjs](test/helpers.mjs) for reusable fixtures and assertions before adding helpers. See [Tests](CODING_STANDARDS.md#tests) for fixture and regression requirements.
- Before changing `pkl/`, see [Comments and documents](CODING_STANDARDS.md#comments-and-documents) for the Hook Baseline version rule.
- For documentation-only changes, validate the changed files directly (`node bin/devkit.mjs docs links <files...>` for Markdown). Run the validators' own tests only when changing the validators.
- For other changes, commit first and rebase onto local `main` if it has advanced. Then, before review (or landing if no review is required), run only the affected tests with `node --test test/<file>.test.mjs`. For changes involving runtime behavior, process spawning, or module loading, also run `bun test test/<file>.test.mjs`. For large integration suites, you can select the affected cases with `--test-name-pattern` before the file name in either command.
- Seek independent design review before implementing architecture decisions that are expensive to reverse.
- Before committing review fixes, follow [Git](CODING_STANDARDS.md#git).
- Before landing, assess the combined change from the edits and check results already in context. Fill gaps with a diff summary and selected hunks.
- Run the [code-review skill](.agents/skills/code-review/SKILL.md) against the merge base with local `main` on request or for substantial non-mechanical changes, architecture changes, complex interactions or costly failure modes (e.g. data loss, concurrent Git operations, process cleanup, hook enforcement, release safeguards). Let the skill select the review axes even without an originating issue.
- A clean rebase needs no second review. If the rebase conflicts, review the resolution before landing again.
- Land finished work yourself: `node bin/devkit.mjs land --compact`. Use `--dry-run` for a read-only preview; `--plan` can rebase. For multiple intended commits, add `--expect <n>`. Use the default automatic rebase. Land runs the full check after rebasing. Pass `--no-rebase` only if a review or a check outside Land depends on the exact `main` commit. Start it once the commit has returned, not as a sibling tool call, which runs concurrently and sees a half-made commit. If a check fails, inspect the log and reproduce the affected check at the checked revision when possible. Report the evidence and stop before retrying Land or changing unrelated code. For other landing errors, follow the named next step or stop and report if none is given.
- Pushing `main` and releasing stay with the maintainer, who may delegate a release by invoking the `release` skill; see "Releasing" in `CONTRIBUTING.md`.

## Consumers

Before changing a shared standard or adding a reusable workflow, check `mrclrchtr/supi`, `mrclrchtr/octalog-next` (`AGENTS.md` or `CLAUDE.md`) and [setup-devkit](skills/setup-devkit/SKILL.md). Keep shared procedures in `docs/reference/` and give consumers short, task-specific pointers.

## Agent skills

### Issue tracker

Before working on GitHub issues, read the relevant section: [Triage](docs/agents/issue-tracker.md#triage), [Claiming and blockers](docs/agents/issue-tracker.md#claiming-and-blockers), [Creating issues](docs/agents/issue-tracker.md#creating-issues), [Consumer adoption](docs/agents/issue-tracker.md#consumer-adoption), or [Closing issues](docs/agents/issue-tracker.md#closing-issues).

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
