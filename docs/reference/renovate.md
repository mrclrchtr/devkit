# Renovate preset

`default.json` is the Renovate standard of our repositories:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>mrclrchtr/devkit"]
}
```

It sets the base presets, the time zone, labels, the commit body of grouped
updates, a seven-day minimum release age (not for `@mrclrchtr/devkit`, also as
the mise tool `npm:@mrclrchtr/devkit`, the Hook Baseline, and security
updates), one group for routine non-major updates,
and groups that keep GitHub Actions, hk with its `hk.pkl` imports, Biome, and
Terraform together. A rule for a tool the repository does not use matches
nothing.

The preset updates the [Hook Baseline](hook-baseline.md) import in the root
`hk.pkl` to the latest `pkl-vX.Y.Z` release as the dependency
`devkit-hook-baseline`; the npm releases `vX.Y.Z` do not count. Each update
gets its own pull request, outside the routine group and without automerge,
because it changes the repository's hooks and a new check can fail on existing
files. It
does not move with hk: the module evaluates against the hk version the
repository pins.

Renovate reads the preset from devkit's `main` branch, so a change reaches
every repository without a release. The repository's own `packageRules` come
after the preset's and override them.
