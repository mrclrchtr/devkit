# `devkit github run`

## `devkit github run failures`

Print the failure excerpts of the failed jobs of a GitHub Actions workflow run.

```sh
devkit github run failures [<run-id>] [--attempt <n>]
```

- **Run.** Without `<run-id>` it takes the newest failed run of the current
  `HEAD` commit; `--attempt <n>` reads an earlier attempt.
- **Excerpt.** For every failed job it names the failed steps and prints the
  Vitest failure section, or the lines around each error marker, at most 150
  lines per job.
- **Access.** It reads one job log at a time through `gh api` and retries
  transient GitHub errors, where `gh run view --log-failed` often aborts on
  large logs. It needs an authenticated `gh`.

## `devkit github run watch`

Wait for a GitHub Actions workflow run to finish and print its result in one
line.

```sh
devkit github run watch [<run-id> | --commit <sha>] [--workflow <file>] [--interval <seconds>] [--timeout <minutes>] [--json]
```

- **Run.** Without `<run-id>` it waits for the newest run of the workflow
  `--workflow` (default `ci.yml`) for the commit `--commit` (default `HEAD`),
  until one appears after a push; the newest, because a retry by
  `workflow_dispatch` runs the same commit again.
- **Waiting.** It reads the run's status every `--interval` seconds (default
  30) and prints nothing meanwhile. It waits through transient GitHub errors
  such as HTTP 502, where `gh run watch --exit-status` exits 1 while the run
  goes on; any other GitHub error ends it at once.
- **Result.** It prints `<conclusion> <url>` and exits 0 for `success` and 1
  for any other conclusion, followed on 1 by the Run Failures as
  `devkit github run failures` prints them. When the run is still going after
  `--timeout` minutes (default 30), it prints `running <url>` and exits 2: the
  result is unknown, so watch it again with `devkit github run watch <run-id>`.
  Without a run by then it fails and asks whether the commit is pushed, or
  names the last GitHub error when GitHub did not answer.
- **JSON.** `--json` prints one object with the run's `id`, GitHub `status`,
  `conclusion` (`null` while pending), `url`, and `attempt`. Exit codes stay
  the same. It does not fetch or print Run Failures. Errors before a result
  go to stderr without a JSON object.
- **Access.** The repository is `GITHUB_REPOSITORY`, else the checkout's
  GitHub repository. It needs an authenticated `gh`.
