# Commit checks

## `devkit commit-msg`

Check one commit message file against the shared commit-message rules with
commitlint. The [Hook Baseline](hook-baseline.md)'s `commit-msg` hook runs it on
every commit, and [`devkit commits check`](#devkit-commits-check) and
[`devkit land`](land.md) through that hook on every message of their
range.

```sh
devkit commit-msg <file>
```

### Commit messages

The rules are devkit's commitlint configuration
(`src/commits/commitlint.config.mjs`); a repository needs no commitlint
configuration or `@commitlint/*` dependency of its own:

- **config-conventional.** The rules of
  [`@commitlint/config-conventional`](https://github.com/conventional-changelog/commitlint/tree/master/%40commitlint/config-conventional):
  a Conventional Commits title of at most 100 characters whose description
  starts in lower case and ends without `.`, and body and footer lines of at
  most 100 characters, except lines with a URL and trailers with an email
  address such as `Co-authored-by:`. Put a name that starts in upper case in
  backticks: ``feat: `Owner` list``.
- **Blank line after the title.** An error, not a warning: without it Git
  joins the second line into the title.
- **Breaking marker.** `!` or a `BREAKING CHANGE:` footer only on `feat`,
  `fix`, `perf`, `refactor`, and `revert`, because git-cliff turns the marker
  into a major release. Only a line that starts with the token counts; a bullet
  such as `* BREAKING CHANGE:` does not.

commitlint skips comment lines, everything below the scissors line of
`git commit --verbose`, and the titles Git writes, such as `fixup!`, merges,
and reverts.

## `devkit commits check`

Check the commits of a range against the repository's hooks: every message
against the `commit-msg` hook, and the range against the hk `pre-push` hook,
where the [Hook Baseline](hook-baseline.md) scans every commit for secrets. The
hooks are the single source of the rules: the standard rules are the steps of
the Hook Baseline, and a repository adds its own rules as further steps of the
hooks.

```sh
devkit commits check --from <commit> [--to <commit>] [--strict] [--json]
```

- **Range.** Every non-merge commit in `<from>..<to>`; `--to` defaults to
  `HEAD`. When `--from` is not a commit in the checkout, as the all-zero
  previous tip of a new branch's push, only the `--to` commit is checked
  (`<to>^..<to>` for the `pre-push` hook, none for a root commit).
- **Strict range.** With `--strict`, an unavailable `--from` stops the check
  before either hook runs. Only a new branch's all-zero previous tip (40 or
  64 zeros) still checks just the tip.
- **commit-msg.** In a repository with `hk.pkl` each message runs through
  `hk run commit-msg` with mise, which needs no installed Git hooks; otherwise
  through `git hook run --ignore-missing commit-msg`.
- **pre-push.** In a repository with `hk.pkl` the range runs through
  `hk run pre-push --from-ref <from> --to-ref <to>` with mise, as a push of
  these commits would. Without `hk.pkl`, or when `hk.pkl` has no `pre-push`
  hook, it warns and runs none.
- **Release Units.** With more than one Release Unit (`release.pkl` in
  `devkit.toml`), it warns about a breaking commit that counts for several of
  them, because each unit gets a major release; usually one commit should
  carry the breaking change of one unit. git-cliff decides with each unit's
  path filter, as `devkit release prepare` does. When git-cliff fails or
  `devkit.toml` is invalid, it warns and checks none.
- **Errors.** It reports the rejections of both hooks, each with the end of
  the hook's output.
- **JSON.** `--json` prints one object with `ok`, the requested `from` and
  `to`, `tipOnly` (whether the fallback applied), the message `count`, an
  array of `rejected` message diagnostics, `prePush` (`{}` on success, else
  a `failure` or `skipped` reason), and `unitWarning` (text or `null`).
  Hook rejections still exit 1. Errors before a result, such as a missing
  commit with `--strict`, go to stderr without a JSON object.
- **CI.** The local hooks only cover commits made and pushed with the hooks
  installed; see [CI](ci.md) for the workflow step.
