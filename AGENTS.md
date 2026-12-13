## Workflow

- Work in a numbered worktree (`node bin/devkit.mjs worktree add`). In an existing one, run `git merge --ff-only main` before reading code, so analysis sees the current `main`.
- Before changing `src/`, `test/`, or `hk.pkl`, read `CODING_STANDARDS.md`; the review checks against it.
- Before landing a branch that changes those paths, `bin/`, `pkl/`, `skills/`, or `package.json`, run the [code-review skill](.agents/skills/code-review/SKILL.md) on the branch against `main`; it reads `CODING_STANDARDS.md`.
- Land finished work yourself: `node bin/devkit.mjs land`. For multiple intended commits, add `--expect <n>`. Use `--no-rebase` if a rebase would invalidate prior verification or review. Start it once the commit has returned, not as a sibling tool call, which runs concurrently and sees a half-made commit. Its check is the full check, so before it run only the affected tests (`node --test test/<file>.test.mjs`). When it fails, take the next step its error names, such as resolving a rebase conflict; stop and report a failed check or an error that names no next step.
- Pushing `main` and releasing stay with the maintainer, who may delegate a release by invoking the `release` skill; see "Releasing" in `CONTRIBUTING.md`.

## Consumers

The repositories that use devkit: `mrclrchtr/supi` and `mrclrchtr/octalog-next`. Check them before changing a shared standard.

## Agent skills

### Issue tracker

Before claiming, filing, or closing an issue, read `docs/agents/issue-tracker.md` (`gh` on `mrclrchtr/devkit`).

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
