# devkit assumes a Standard Stack

devkit started as tool-neutral commands without dependencies: `land` knew only Git and ran the repository's hooks through `git hook run`. It is now the shared tooling and standards repository for our projects, which all use mise, hk, GitHub Actions, and Conventional Commits. devkit therefore assumes this Standard Stack and calls its tools directly (for example `hk run pre-commit --check --from-ref main` when landing, and `gh` for workflow runs), so that a standard is defined once and an improvement reaches every repository with a version update. Package manager and runtime (Node.js ≥ 22, Bun) stay the repository's choice.

## Considered Options

- **Stay tool-neutral**: commands know only Git, and each repository names its tool commands in its configuration. Rejected: every repository would repeat the same hk and GitHub wiring, which is the duplication devkit exists to remove.

## Consequences

- A repository without hk or outside GitHub can use devkit only in part.
- devkit may take runtime dependencies where the stack needs them; the first is a TOML parser for the optional `devkit.toml`.
