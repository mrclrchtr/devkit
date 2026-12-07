# commitlint checks commit messages, with the configuration devkit ships

Every repository on the Standard Stack checks its commit messages with
commitlint and the configuration in devkit's npm package
(`src/commits/commitlint.config.mjs`): `@commitlint/config-conventional`, a
blank line after the title as an error, and the breaking-type rule, which
allows `!` or a `BREAKING CHANGE` footer only on `feat`, `fix`, `perf`,
`refactor`, and `revert`. `@mrclrchtr/devkit` depends on commitlint, and
`devkit commit-msg <file>` runs commitlint's CLI with that configuration. The
Hook Baseline's `commit-msg` hook has one step, `commitlint`, that runs
`node_modules/.bin/devkit commit-msg`.

This replaces the commit-message part of
[ADR 0002](0002-shared-hook-baseline-as-pkl-package.md): hk's
`check_conventional_commit` and devkit's awk breaking-type step. hk's check
covers only the title's type, scope form, and description, so supi would have
lost commitlint's limits of title and line length, the case and full stop of
the description, and the blank line after the title. One commit-message tool
for every repository stays the goal; only the tool changes.

devkit starts commitlint's CLI itself because pnpm links the bins of direct
dependencies only: a repository that has devkit as its dependency has no
`commitlint` bin. The CLI, unlike commitlint's library, skips comment lines,
the scissors line, and the titles Git writes.

## Considered Options

- **Rebuild the missing rules in awk in the Hook Baseline**, like the
  breaking-type step. Keeps the baseline free of `node_modules`, but devkit
  maintains its own parser for rules that commitlint ships, including its
  exceptions (URLs, email trailers, names in backticks) and counting
  characters instead of bytes, which macOS awk does not do.
- **commitlint as a mise tool** (`npm:@commitlint/cli`). commitlint resolves a
  shareable configuration from the configuration file, the working directory,
  and the global npm and yarn directories, not from mise's install directory,
  so a shared configuration needs `node_modules` anyway, or a copy in every
  repository.
- **A commitlint configuration file in every repository** that extends
  devkit's. The files drift as the hk copies did before ADR 0002, and each
  repository needs `@commitlint/cli` among its own dependencies.
- **Rules as parameters of the baseline step.** None of the repositories
  needs a different rule now; a repository overrides the step's `check` when
  it does.

## Consequences

- The Hook Baseline needs `@mrclrchtr/devkit` 1.3.0 or newer in the
  repository's `node_modules`, or, in a repository without `package.json`,
  on `PATH` through mise ([ADR 0005](0005-devkit-through-mise-without-package-json.md));
  its `commit-msg` hook fails without it, while the other hooks run. The two Release Units thus depend
  on each other: a Hook Baseline that calls a new devkit command needs a
  devkit release with it first.
- devkit's own `hk.pkl` runs the step as `node bin/devkit.mjs commit-msg`,
  because devkit is not in its own `node_modules`.
- A rule change reaches a repository with the devkit npm version, through
  Renovate, not with a `pkl-v*` release.
- The rules are stricter than before for octalog-next, which never had
  commitlint: its titles and lines get a length limit, and a description that
  starts with a name in upper case needs the name in backticks.
