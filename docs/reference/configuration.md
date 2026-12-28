# Configuration

A repository may override devkit's defaults in an optional `devkit.toml` at its
root. A command-line option overrides the file. An unknown table or key is an
error. For local reservations, see [Local check capacity](capacity.md).

```toml
[land]
# Local-only files that do not block landing (Git glob pathspecs from the root).
allow-dirty = [".pi/settings.json", ".pi/supi/agents/*/profile.json"]
# Non-empty shell command for land when no check follows -- on the command line.
check = "pnpm verify"
# Default for --each.
each = "pnpm typecheck"
# Labels the printed commands remove from the issues the landed commits close.
remove-labels = ["claimed"]
# Files the revert guard ignores, even for real reverts (Git globs from the root).
# Default: [].
revert-exclude = ["**/.terraform.lock.hcl"]
# Optional Land pilot: one literal repository-relative file and the names of
# steps to report as possible omissions. Neither setting skips a check.
shadow-path = "docs/benchmarks/local-checks.md"
shadow-steps = ["test", "test-bun", "terraform"]
# Default for --timeout: minutes each step of a land may run (default 15).
timeout = 30

# Optional. Omit this whole section unless the repository has reviewed
# the inputs and coverage described in the Land reference.
[land.selection]
implementations = ["scripts/", "pnpm-lock.yaml", "pkl/"]
inputs = ["test/", "fixtures/"]
covers = ["links", "tests"]

[land.selection.checks.links]
paths = ["docs/report.md", "src/example.js"]
run = "pnpm check-links"

[land.selection.checks.tests]
paths = ["src/example.js"]
run = "pnpm test"

[land.selection.checks.services]
run = "pnpm test-services"

# Optional. See the capacity reference before enabling local reservations.
[capacity]
project = "octalog-next"

[capacity.phases.app-tests]
cpu = 10

[worktree]
# Shell commands that run in a new worktree after the dependency install.
setup = ["cp \"$DEVKIT_MAIN_WORKTREE/.env.local\" .env.local"]
# Shell commands that run in a worktree before its removal.
teardown = ["docker compose down --volumes"]

[docs]
# Path prefixes of Markdown files that `devkit docs links` skips.
ignore = ["docs/contracts/"]
# Prefixes under .agents/, .pi/, or .claude/ that `devkit docs links` checks; ignore wins.
include = [".pi/skills/", ".pi/prompts/"]
# Paths that documents name although they do not exist.
absent-paths = ["supabase/functions/.env"]
# Installed directories whose code-span paths are checked against the file system.
installed-roots = ["node_modules/@earendil-works/pi-coding-agent"]

[release]
# Package directories that share the root's release version; dir/* names each
# subdirectory with a package.json. Private packages keep their version.
packages = ["packages/*"]
# Check the CHANGELOG.md in each tarball of release.packages before publishing.
package-changelogs = true
# Shell command that packs one package instead of the package manager.
pack = "node scripts/pack-staged.mjs \"$DEVKIT_PACKAGE_DIR\" --out-dir \"$DEVKIT_PACK_DESTINATION\""
# Shell command that checks one packed tarball before anything is published.
verify = "node scripts/verify-tarball.mjs \"$DEVKIT_TARBALL\""
# Directory of a PklProject released as the pkl Release Unit (pkl-vX.Y.Z tags).
pkl = "pkl"
```
