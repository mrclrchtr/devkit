# Hook Baseline

The Hook Baseline is the hk configuration that every repository using devkit
shares ([ADR 0002](https://github.com/mrclrchtr/devkit/blob/main/docs/adr/0002-shared-hook-baseline-as-pkl-package.md)):
the Pkl module `pkl/hk.pkl`, released as the Pkl package `devkit` with the
`pkl-vX.Y.Z` tags. It contains:

- **pre-commit.** Read-only (`fix = false`, `stash = "none"`, `stage = false`):
  a commit never rewrites a file. Fixes run explicitly through `hk fix`.
  Its `main-behind` step warns when local `main` has commits that the branch
  lacks, with their subjects, as
  [`devkit worktree behind`](worktree.md) does; from the Hook Baseline 2.3.0
  on, it ends by pointing to that command for the files those commits share
  with the branch. It never blocks the commit:
  it fails with `allow_failure = true`, because hk shows a failed step's
  output even with `--quiet`, so the step shows as `✗ main-behind – ERROR`
  even when the hook passes. From Hook Baseline 2.3.3 on, the warning says
  explicitly that it does not block the commit. If the commit fails, diagnose
  the failing check separately. Sync with `main` on the branch that integrates
  the change.
  Without a local `main`, as in CI, the step stays silent.
- **Steps.** `check-merge-conflict`, `check-added-large-files`,
  `trailing-whitespace`, and gitleaks on the staged files. hk runs the
  top-level `steps` in the `pre-commit`, `fix`, and `check` hooks.
  From Hook Baseline 2.3.2 on, `check-added-large-files` checks only files
  added to the index on commit or added in the ref range for `devkit land`
  and `hk check --from-ref`. It skips `hk check --all`, even with staged
  changes. Already committed large files need no exclusions, even when
  edited. Keep exclusions only for paths where new large files are allowed.
  hk's `check-merge-conflict` builtin passes `--assume-in-merge`, so it
  checks for conflict markers even outside a merge. After a rebase,
  `devkit land` runs `pre-commit` on the files that differ from `main`.
  The `check` hook (`hk check --all`) usually runs only as the check of
  `devkit land`, after its rebase, and in CI; agents verify their work with
  the repository's own commands. A step meant to reach an agent while it
  works belongs in `pre-commit`.
- **pre-push.** gitleaks on every commit of the pushed range
  (`scan = "commits"`), so a secret that a later commit removes still fails.
  The scan needs one range: a `git push` that updates several refs at once
  fails; push them one at a time. `devkit commits check` and `devkit land` run
  this hook over their range.
- **commit-msg.** The `commitlint` step runs `devkit commit-msg` (see
  [Commit messages](commits.md#commit-messages)); `devkit commits check` and
  `devkit land` run it too, in CI as well. It takes `@mrclrchtr/devkit` 1.3.0
  or newer from `node_modules`, so a repository with `package.json` has it
  among its dependencies, installed. Without devkit in `node_modules`, it
  takes the `devkit` on `PATH`, 1.4.0 or newer, which a repository without
  `package.json` pins in mise (see
  [Without package.json](#without-packagejson)); a mise shim of a devkit
  that another repository installed serves there too. Before it runs
  devkit, the step checks its version: with an older devkit, it fails and
  names the version it needs and the one it found; without devkit, it names
  the missing install. Renovate proposes the devkit update and the Hook
  Baseline update in separate pull requests, so merge the devkit update
  first.
- **Install hooks.** `post-checkout` (branch switches), `post-merge`
  (including `git pull`), and `post-rewrite` (rebases) run the repository's
  install command. `devkit.hooks(null)` leaves them out.

The module requires hk 2.15.0 or newer. A repository's `hk.pkl` stays a normal
hk configuration: it amends hk's `Config.pkl`, imports the module as a library,
and assigns `steps` and `hooks` from it. `hooks` takes the command that
installs the dependencies with a frozen lockfile, or `null` without
dependencies to install. The baseline applies only
where the repository assigns both; a repository that writes its own `steps` or
`hooks` instead drops the baseline's.

```pkl
amends "hk:/Config.pkl"

import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

steps = devkit.steps
hooks = devkit.hooks("pnpm install --frozen-lockfile")
```

The repository adds its own steps and hooks, overrides a baseline step's
parameters, and sets hk's top-level settings such as `exclude`. An override
needs the amend expression `(devkit.steps) { ... }`: a spread
(`...devkit.steps`) followed by the same key fails with a duplicate
definition.

```pkl
amends "hk:/Config.pkl"

import "hk:/Builtins.pkl"
import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

exclude = List("node_modules")

// Added to the baseline steps of pre-commit, fix, and check.
steps = (devkit.steps) {
  // Skip only the marker check for a fixture that contains a conflict on purpose.
  ["check-merge-conflict"] {
    exclude = List("fixtures/conflict.txt")
  }
  ["check-added-large-files"] {
    exclude = List("fixtures/large/**")
  }
  ["biome"] = Builtins.biome
}

hooks = (devkit.hooks("bun install --frozen-lockfile --no-progress")) {
  ["commit-msg"] {
    steps {
      ["no-wip"] {
        check = "! grep -q '^WIP' {{commit_msg_file}}"
      }
    }
  }
  ["check"] {
    steps {
      ["test"] {
        check = "bun test"
      }
    }
  }
}
```

The repository pins hk and gitleaks in mise; hk evaluates `hk.pkl` itself, so
the `pkl` CLI is not needed. hk downloads the package on the first run; later
runs use its cache. The Git hooks run only after `hk install --mise`, as
devkit's mise task does:

```toml
[tasks.hooks]
description = "Install git hooks (via hk, using mise)"
run = "hk install --mise"
```

hk serves the `hk:` modules itself. The `pkl` CLI and editors need it as an
external module reader (`pkl eval --external-module-reader 'hk=hk read'
hk.pkl`), and pkl-lsp does not resolve `hk:` yet.

In an existing repository, the baseline replaces:

- the repository's commitlint configuration and `@commitlint/*` dependencies,
  by the `commitlint` step with devkit's configuration;
- `detect-private-key`, by gitleaks on the staged content and on the commits
  of a push;
- fixing on commit (`fix = true` in `pre-commit`), by the read-only pre-commit
  hook and an explicit `hk fix`;
- the repository's own install steps in `post-checkout`, `post-merge`, and
  `post-rewrite`, by `devkit.hooks(...)` with its install command.

hk installs one Git hook per hook of `hk.pkl`, so a clone runs a hook that a
new Hook Baseline adds, such as `pre-push`, only after `mise run hooks` again.

## Without package.json

A repository without `package.json`, such as a Gradle or Maven project, needs
the Hook Baseline 2.2.0 or newer and devkit 1.4.0 or newer. It pins
Node.js and devkit in mise; mise's npm backend puts `devkit` on `PATH`, where
the `commitlint` step finds it:

```toml
[tools]
node = "24.12.0"
"npm:@mrclrchtr/devkit" = "1.4.0"
```

With no dependencies to install after a checkout, `devkit.hooks(null)` leaves
out the install hooks:

```pkl
amends "hk:/Config.pkl"

import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit

steps = devkit.steps
hooks = (devkit.hooks(null)) {
  ["check"] {
    steps {
      ["gradle"] {
        check = "./gradlew check"
      }
    }
  }
}
```
