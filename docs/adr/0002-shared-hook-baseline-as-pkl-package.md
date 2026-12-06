# The Hook Baseline is a Pkl package that devkit releases on its own

devkit, supi, and octalog-next each kept a copy of the same hk configuration
(hook settings, basic checks, the commit-message check, and `install` after
pulls, rebases, and branch switches), and the copies drifted. devkit now
publishes this **Hook Baseline** as the Pkl package `devkit` (module `hk.pkl`)
with its own **Release Unit** `pkl`: git-cliff derives its version from the
commits under `pkl/`, CI tags it `pkl-vX.Y.Z` through the Release Commit
process and attaches the `pkl project package` artifacts to the GitHub release.
The module is a library: a consuming repository's `hk.pkl` stays a normal hk
configuration that amends `hk:/Config.pkl`, imports
`package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl`,
and builds `steps` and `hooks` from the module's `steps` and
`hooks(installCommand)`, adding its own; devkit imports `pkl/hk.pkl` by
relative path, so its own hooks run every change before it is released. The
`setup-devkit` skill sets up a repository on the standard and aligns an
existing one.

The Hook Baseline contains:

- the read-only pre-commit hook (`fix = false`, `stash = "none"`,
  `stage = false`); fixes run explicitly through `hk fix`, so a commit never
  rewrites a file, including unrelated unstaged work;
- merge-conflict, large-file, and trailing-whitespace checks, and gitleaks on
  the staged files instead of `detect-private-key`, which finds private keys
  but no tokens;
- the pre-push hook: gitleaks on every commit of the pushed range;
- the commit-msg hook: hk's `check_conventional_commit` plus the breaking-type
  rule, which allows `!` or a `BREAKING CHANGE` footer only on `feat`, `fix`,
  `perf`, `refactor`, and `revert`, because git-cliff turns the marker into a
  major release and a change such as `ci!:` does not affect users
  (superseded by [ADR 0004](0004-commitlint-shipped-with-devkit.md): commitlint
  with the configuration devkit ships);
- `post-checkout` (branch switches), `post-merge`, and `post-rewrite` (rebases)
  hooks that run the repository's install command with a frozen lockfile.

Linters, formatters, tests, and the `check` hook stay in the repository, because
their toolchains differ.

## Considered Options

- **Import the module from `node_modules`** (`@mrclrchtr/devkit`), versioned
  by the lockfile. Rejected: when `node_modules` is missing or older than the
  checked-out `hk.pkl`, Pkl cannot evaluate the configuration, so every hook
  fails, including the install hook that would repair it.
- **Release the package with the npm version** (`vX.Y.Z`). Rejected: a change
  to one would release the other without a change.
- **Import a raw file pinned to a commit SHA.** Needs no release, but gives no
  semantic version, changelog, or checksum.
- **Generate the configuration with a `devkit` command.** Generated copies
  drift again unless a second check compares them.
- **The repository amends the module** (built first). Rejected: hk's embedded
  evaluator (pklr) evaluates the baseline wrongly when the module amends hk's
  `Config.pkl`, so the module had to repeat hk's top-level settings and follow
  `Config.pkl` on every hk upgrade; `hk validate` warned about the
  `installCommand` parameter on every run; and the repository's file no longer
  read as an hk configuration.
- **Let each repository pick its own fix mode, secret scanner, or commit-message
  tool.** Rejected: these were the divergences the standard removes. devkit and
  supi lose fixing on commit. supi was to drop commitlint; ADR 0004 makes
  commitlint the tool of every repository instead.

## Consequences

- The Hook Baseline evaluates against the hk version each repository pins,
  at least 2.15.0, the first with `hk:` URIs. The module and the repository
  must import hk's modules by the same URI, so no hk version appears in either
  file. The module uses a newer builtin only when the repositories have the hk
  version that provides it.
- The Renovate preset is to update the devkit import without a cooldown, like
  `@mrclrchtr/devkit` (#20).
- Every consuming repository pins hk and gitleaks in mise. hk evaluates
  `hk.pkl` itself; the `pkl` CLI and editors need `hk read` as an external
  module reader for `hk:`, and pkl-lsp does not resolve `hk:` yet.
- The baseline applies only where a repository assigns `steps` and `hooks` from
  the module; an override of a baseline step needs the amend expression
  `(devkit.steps) { ... }`.
- gitleaks with `scan = "staged"` scans only the index; the commits of a push
  are scanned by the `pre-push` hook, which CI runs through
  `devkit commits check` ([ADR 0003](0003-ci-runs-the-land-checks.md)).
