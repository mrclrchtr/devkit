# `devkit doctor`

Run `devkit doctor` in a Git worktree to diagnose a local installation. It
does not install tools, run hooks, or change the repository.

- Checks for a checkout of `main`, validates the optional `devkit.toml`, and
  uses `git hook list` to check for active pre-commit, commit-msg and pre-push
  hooks, including hk's Git configuration entries. Older Git versions check
  executable files in the effective hooks directory instead. Registration
  does not prove that the hooks run successfully.
- Checks for devkit's commitlint dependency, mise, hk and gitleaks in mise,
  and the package manager on the search path when a lockfile selects one.
- Warns about missing lsof (needed to remove worktrees) and checks GitHub
  authentication with `gh auth status --hostname github.com`. This last
  check can contact GitHub; devkit does not print credentials.
- Each tool probe has a ten-second timeout. Required checks that fail give
  exit 1; warnings alone give exit 0.

## `devkit doctor --standard`

Survey the repository instead of checking the local installation. Each row
names its source: ✓ matches (including a newer pin to keep), ! deviates,
– does not apply, ? needs manual verification. A completed survey exits 0
even with deviations or unavailable sources. Failure to start the survey
(for example, outside a Git worktree) exits 1.

- Compare hk and gitleaks with `mise latest <tool> --minimum-release-age 7d`
  (hk floor 2.15.0), devkit with npm's public `latest` tag, and the Hook
  Baseline with the highest stable GitHub `pkl-vX.Y.Z` tag. The four lookups
  have independent ten-second timeouts. mise may refresh its own cache.
- Check the mise cooldown, exact devkit devDependency, pnpm or Bun cooldown
  and devkit exception. For ranges, check the root resolution in pnpm, Bun
  (text) or npm lockfiles. Without `package.json`, look for devkit in mise
  and skip the package cooldown and install hooks.
- Check the literal Hook Baseline import in `hk.pkl`, hook registrations
  (including post-checkout, post-merge and post-rewrite with a manifest),
  the Renovate preset in `.github/renovate.json` or `.jsonc`, and `land.check`.
  This checks declarations, not the effects of Pkl code or preset overrides.

For `land.check`, Doctor accepts exactly `mise exec -- hk check --all --quiet`
or the same command with ` --format jsonl` appended for [timeout diagnostics](land.md#land-flow).
A match identifies the command, not which checks its scripts actually run.
The `setup-devkit` skill inspects those scripts for coverage gaps.

The survey does not install tools, execute hooks or edit the repository.
Review release notes and local customizations before changing a pin.

### JSON survey

Use `devkit doctor --standard --json` for one indented JSON document on stdout.
The same exit codes apply. A startup error goes to stderr without a report.
`doctor --json` alone is not supported. **Treat the report as sensitive:**
original settings such as a custom command may contain secrets. Select fields
before sharing. Tool output and parser diagnostics are not included.

The document has `schemaVersion: 1` and a `findings` array. Use the explicit
schema version for this standalone survey, not the stream event field `v`.
Read by unique `id`, not position. Ignore additional fields and unknown IDs.
For example, one finding could be:

```json
{
  "id": "version.hk",
  "status": "unavailable",
  "current": "latest",
  "target": null,
  "source": { "current": "mise.toml", "target": "mise latest --minimum-release-age 7d" },
  "reason": { "current": "invalid_version", "target": "lookup_failed" }
}
```

- `status`: `match` (including newer pins to keep), `deviation`,
  `unavailable` (verify manually) or `not_applicable`.
- `current` and `target` are the observed and expected values, or `null` if absent
  or unknown. Use `status` rather than equality: targets can be requirements
  or list members. `source.current` and `source.target` describe their origins.
- Optional `reason.current` and `reason.target` explain either or both sides:
  `missing` (confirmed absence), `read_failed`, `invalid_config`, `invalid_version`,
  `unresolved_version` (no reliable lockfile resolution), `ambiguous_import`,
  `probe_failed`, `lookup_failed`, `invalid_response`, `unknown_package_manager`,
  `no_manifest` or `no_standard`. A missing requirement is a deviation when
  its target is known. A failed lookup does not erase local evidence.

| IDs | Values |
| --- | --- |
| `version.hk`, `version.gitleaks`, `version.devkit`, `version.hook_baseline` | Versions. For a devkit range use the resolved version here and the declaration below. |
| `mise.minimum_release_age` | Duration string. |
| `devkit.exact_dev_dependency` | Original declaration vs. an exact version requirement. |
| `package.minimum_release_age`, `package.devkit_exception` | Numeric cooldown with `unit` (`minutes` for pnpm, `seconds` for Bun) and exclusion list vs. required package. Without a supported manager both findings report the manager or null and no target. |
| `hook_baseline.import` | Import declaration vs. a versioned package requirement. |
| `hook.pre-commit`, `hook.commit-msg`, `hook.pre-push`, `hook.post-checkout`, `hook.post-merge`, `hook.post-rewrite` | Boolean registration. Without a manifest the three install hooks and the devDependency check are not applicable. |
| `renovate.extends` | Preset string or array vs. required preset. |
| `land.check` | Command string. |
