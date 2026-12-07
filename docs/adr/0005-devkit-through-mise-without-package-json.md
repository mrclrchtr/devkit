# A repository without package.json pins devkit in mise

A repository without `package.json`, such as a Gradle or Maven project, pins
Node.js and `"npm:@mrclrchtr/devkit"` in `mise.toml`. mise's npm backend
installs devkit with its commitlint dependency in a directory of its own and
puts `devkit` on `PATH`. The Hook Baseline's `commitlint` step takes devkit
from `node_modules` first and from `PATH` otherwise, and `devkit.hooks(null)`
leaves out the install hooks. Such a repository runs Node.js only for devkit,
through mise like hk and gitleaks, and keeps its own build tool.

This extends the Standard Stack of [ADR 0001](0001-standard-stack.md): the
runtime and package manager stay the repository's choice, and Node.js becomes
a tool that mise provides where the repository has no Node.js of its own.

## Considered Options

- **A standalone devkit binary without Node.js** (for example
  `bun build --compile` with commitlint bundled), released on GitHub and
  installed through mise's `github:` backend. Rejected for now: every release
  would build and test one binary per platform, while Node.js through mise
  costs a Java repository only one more pinned tool.
- **`npx @mrclrchtr/devkit` in the hooks.** Every commit would need the
  network and resolve an unpinned version, outside the release cooldown.

## Consequences

- Renovate's mise manager names the tool `npm:@mrclrchtr/devkit`, so the
  preset exempts that name from the cooldown too.
- The `devkit` on `PATH` must print its version (`devkit --version`, 1.4.0 and
  newer) for the step's version check; a devkit in `node_modules` needs only
  the minimum version of the Hook Baseline.
- A mise shim of devkit answers in every directory once one repository
  installed it, so a Node.js repository without its install can run the
  machine's devkit instead of failing with the missing install.
