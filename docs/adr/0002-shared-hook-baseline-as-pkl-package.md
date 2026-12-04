# The Hook Baseline is a Pkl package that devkit releases on its own

devkit, supi, and octalog-next each kept a copy of the same hk configuration
(hook settings, basic checks, the commit-message check, and `install` after
pulls, rebases, and branch switches), and the copies drifted. devkit now
publishes this **Hook Baseline** as the Pkl package `devkit` (module `hk.pkl`)
with its own **Release Unit** `pkl`: git-cliff derives its version from the
commits under `pkl/`, CI tags it `pkl-vX.Y.Z` through the Release Commit
process and attaches the `pkl project package` artifacts to the GitHub release.
A consuming repository imports
`package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl`
and adds its own steps; devkit imports `pkl/hk.pkl` by relative path, so its own
hooks run every change before it is released. The `setup-devkit` skill sets up
a repository on the standard and aligns an existing one.

The Hook Baseline contains:

- the read-only pre-commit hook (`fix = false`, `stash = "none"`,
  `stage = false`); fixes run explicitly through `hk fix`, so a commit never
  rewrites a file, including unrelated unstaged work;
- merge-conflict, large-file, and trailing-whitespace checks, and gitleaks on
  the staged files instead of `detect-private-key`, which finds private keys
  but no tokens;
- the commit-msg hook: hk's `check_conventional_commit` plus the breaking-type
  rule, which allows `!` or a `BREAKING CHANGE` footer only on `feat`, `fix`,
  `perf`, `refactor`, and `revert`, because git-cliff turns the marker into a
  major release and a change such as `ci!:` does not affect users;
- `post-checkout` (branch switches), `post-merge`, and `post-rewrite` (rebases)
  hooks that run the repository's `installCommand` with a frozen lockfile.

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
- **Let each repository pick its own fix mode, secret scanner, or commit-message
  tool.** Rejected: these were the divergences the standard removes. supi drops
  commitlint, and devkit and supi lose fixing on commit.

## Consequences

- The Hook Baseline fixes the hk version of every consuming repository: a new
  hk version is released by devkit first, and Renovate then updates hk and the
  import together in the `hk` group of the preset, without a cooldown for the
  import.
- Every consuming repository pins hk, pkl, and gitleaks in mise.
- hk evaluates `hk.pkl` with its embedded Pkl evaluator (pklr), not the `pkl`
  CLI, and pklr evaluates the baseline wrongly when the module amends or
  extends hk's `Config.pkl`. The module is therefore an open module that a
  repository amends, not a library it imports, and it repeats hk's top-level
  settings, which must follow `Config.pkl` on every hk upgrade.
- `hk validate` warns that it ignores `installCommand`, because pklr renders a
  hidden property once the amending file sets it.
- gitleaks with `scan = "staged"` scans only the index, so `hk check --all`
  in CI scans no secrets through it.
- Running `hk check --all` in CI is not part of the standard yet.
