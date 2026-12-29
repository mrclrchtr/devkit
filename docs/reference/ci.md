# CI

CI runs the full shared checks on every pull request and push to `main`
([ADR 0003](https://github.com/mrclrchtr/devkit/blob/main/docs/adr/0003-ci-runs-the-land-checks.md)).
[ADR 0006](https://github.com/mrclrchtr/devkit/blob/main/docs/adr/0006-land-check-coverage.md)
allows a separately reviewed subset for Land only. The [shadow comparison](land.md#shadow-comparison)
reports candidates without skipping checks.

One job is the simplest setup. Separate jobs are equivalent if the commit
check has the full event range, hk checks the intended tree with caching
disabled, and CI requires both to succeed. Check the final gate as well as
each job's conditions: a skipped job can appear green.

An identical tree can have different commits. A green pull request run
does not replace the push's commit scan or its independent `hk check --all`.
Assess reuse of other jobs separately.

```yaml
- uses: actions/checkout@<sha> # v7
  with:
    # devkit commits check reads the commits of the range.
    fetch-depth: 0
    persist-credentials: false
- uses: jdx/mise-action@<sha> # v5
- run: pnpm install --frozen-lockfile
- name: Check the commits
  env:
    FROM_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}
    TO_SHA: ${{ github.event.pull_request.head.sha || github.sha }}
  run: mise exec -- pnpm exec devkit commits check --from "$FROM_SHA" --to "$TO_SHA"
- name: Run hk checks
  env:
    HK_CACHE: "0"
  run: mise exec -- hk check --all
```

- **`devkit commits check`** runs the `commit-msg` hook on every message and
  the `pre-push` hook over the commits, which scans them for secrets (see
  [`devkit commits check`](commits.md#devkit-commits-check)). The
  [Hook Baseline](hook-baseline.md)'s `commit-msg` hook runs devkit from
  `node_modules`, or, without it, from `PATH`, so a repository with
  `package.json` installs its dependencies first, as above, and runs the
  installed devkit.
- **`HK_CACHE=0`** disables hk result reuse for this step so CI checks the tree independently of local cache keys.
- **`hk check --all`** runs the checks that need only the files: the top-level
  `steps` and the repository's `check` hook. It is also the standard full Land check
  (`land.check = "mise exec -- hk check --all --quiet"`); a further check
  goes into the `check` hook, so CI runs it only through `hk check --all`, not
  in a job of its own.
- **Without package.json.** A repository that pins devkit in mise
  ([Hook Baseline](hook-baseline.md#without-packagejson)) has no install
  step for devkit: `jdx/mise-action` installs it, and the step runs
  `mise exec -- devkit commits check --from "$FROM_SHA" --to "$TO_SHA"`.
- **Other jobs.** A check that needs its own environment, such as an
  operating-system matrix, a database, or end-to-end tests, stays a job of its
  own.
