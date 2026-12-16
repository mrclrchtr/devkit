# CI runs the full checks and scans the commits of a push for secrets

[ADR 0006](0006-land-check-coverage.md) replaces the requirement that Land
run the same full set as CI. The commit and secret scans below still apply.

A consuming repository's CI runs `devkit commits check` over the commits of
the pull request or push, then `hk check --all`. Before,
supi and octalog-next named their lint, typecheck, and commitlint commands in
their own CI jobs, and these drifted from their hooks. `hk check --all` runs the
checks that need only the files: the top-level `steps` and the repository's
`check` hook. A job that needs its own environment, such as an operating-system
matrix, a database, or end-to-end tests, stays a job of its own; a check that is
part of a landing's check runs in CI only through `hk check --all`.

The Hook Baseline's gitleaks step in `pre-commit` scans only the staged
content, so it misses commits made with `--no-verify`, and `hk check --all`
scans nothing through it. The Hook Baseline therefore has a `pre-push` hook
with gitleaks `scan = "commits"`, which scans every commit of a ref range, also
a secret that a later commit removes. `devkit commits check` and `devkit land`
run this hook over their range (`hk run pre-push --from-ref <from> --to-ref
<to>`), next to the `commit-msg` hook on every message. `git push` runs it as
well.

## Considered Options

- **A gitleaks step with `scan = "commits"` in the `check` hook**, run in CI as
  `hk check --all --from-ref <from> --to-ref <to>`. Rejected: the step fails
  without a ref range, so a plain `hk check --all` and the check of a landing
  would fail; and a `--from-ref` that is not a commit, as the all-zero previous
  tip of a new branch's push, makes gitleaks scan no commit and pass.
  `devkit commits check` already resolves such a range.
- **Scan the whole history on every run.** Needs no range, but a repository
  whose history never ran gitleaks first needs a baseline of its findings:
  octalog-next had 39, mostly test fixtures.
- **gitleaks-action.** Organizations need a license key, and the scanner does
  not come from the repository's mise pins.
- **GitHub push protection.** Free only for public repositories; a private
  repository needs GitHub Secret Protection, paid per active committer.
- **A reusable workflow.** Runners, pinned actions, and the job name that a
  ruleset requires differ between the repositories; the README shows the steps
  instead.

## Consequences

- The repositories need hk 2.15.0 or newer, as for the Hook Baseline: before
  it, `hk run pre-push --from-ref --to-ref` waits on an open stdin.
- A clone runs the `pre-push` hook only after `mise run hooks` again, because
  hk installs one Git hook per hook of `hk.pkl`.
- A `git push` that updates several refs at once fails in the `pre-push` hook,
  because the scan needs one range; push the refs one at a time.
- A repository whose `hk.pkl` has no `pre-push` hook gets a warning from
  `devkit commits check` and `devkit land`, and no scan.
