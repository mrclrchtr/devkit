---
name: release
description: "Prepare, curate, and ship a devkit release from main."
disable-model-invocation: true
compatibility: Requires Git, mise, and an authenticated gh CLI.
---

# Release

Pushing a Release Commit (`chore: release X.Y.Z` on `main`) is the release: CI tags it, creates the GitHub release from the first `CHANGELOG.md` section, and publishes to npm. Read the Rules of `docs/release.md` before curating, and its Recovery table when a step fails. The user's invocation of this skill and their yes in step 3 authorize the push of `main`.

You are the editor: git-cliff writes a commit list, you turn it into notes a user of devkit wants to read.

## 1. Prepare

1. Work in the worktree that has `main` checked out (`git worktree list`). Run `git pull --ff-only`; stop and report when the tree is dirty.
2. Confirm CI passed for the tip: `gh run list --workflow ci.yml --commit $(git rev-parse HEAD) --limit 1 --json databaseId,status,conclusion,url`. Wait for a running one with [Watching a run](#watching-a-run). Stop on a failed one and report its excerpts (`node bin/devkit.mjs github run failures <id>`), or on none (the tip is not pushed).
3. Run `node bin/devkit.mjs release prepare`, with `--version X.Y.Z` only when the user named a version. Keep its output: the draft and the commit range are your input.
4. On an error, report it verbatim and stop.

Done when `package.json` carries the new version and `CHANGELOG.md` starts with its section.

## 2. Curate

Rewrite the body of the first `CHANGELOG.md` section; keep its heading line exactly. When the output says **Re-prepared**, keep the curated notes and work in the newly listed commits.

- Open with one sentence naming the release's themes.
- Group bullets under `###` headings by command (`devkit land`, `devkit release`, …) or area (Renovate preset, infra), largest first.
- Each bullet states the user-visible effect, not the implementation. Merge commits that deliver one change.
- Put `### ⚠ BREAKING CHANGES` first when present, each with its migration step, including wrapper or CI changes a consuming repository needs.
- Keep issue links; drop commit hashes.

Done when every commit in `git log --oneline v<previous>..HEAD` is covered by a bullet or deliberately dropped as internal. The draft lists only `feat`, `fix`, `perf`, `revert`, and breaking commits; read every other commit in the range too, because a `chore` or `docs` commit can change what a user sees.

## 3. Review with the user

Show the version, the commit range, the curated section in full, `git status --short`, and `git diff --stat` (the first release creates `CHANGELOG.md` untracked). Pushing publishes to npm: apply requested edits and show the result again.

Done when the user answered an explicit yes to the shown state.

## 4. Commit and push

1. `git add -A && git commit -m "chore: release X.Y.Z"` with hooks enabled (the first release creates `CHANGELOG.md`); add `--allow-empty` when a re-prepare left nothing to commit.
2. `git push origin main`.

Done when `git rev-parse origin/main` prints the Release Commit.

## 5. Watch CI

1. Wait for the run of the Release Commit with [Watching a run](#watching-a-run); right after the push it can take a minute to appear.
2. Success: confirm `gh release view vX.Y.Z --json url`, then wait for npm, which can lag a few minutes:

   ```sh
   until [ "$(npm view @mrclrchtr/devkit version --prefer-online)" = X.Y.Z ]; do sleep 30; done
   ```

   Report the release URL.
3. Failure: print the excerpts with `node bin/devkit.mjs github run failures <id>`, classify the failure as code or transient, and propose the matching row of the recovery table in `docs/release.md`.

Done when the run is green, `gh release view vX.Y.Z` succeeds, and `npm view @mrclrchtr/devkit version` prints X.Y.Z, or when a recovery row is proposed to the user.

## Watching a run

Wait for the CI run of `HEAD` and print only its result; `gh run watch` without a terminal reprints every job on each refresh:

```sh
sha=$(git rev-parse HEAD)
until id=$(gh run list --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq '.[0].databaseId // empty') && [ -n "$id" ]; do sleep 15; done
gh run watch "$id" --exit-status --compact -i 30 > /dev/null; echo "run=$id exit=$?"
```

Give the shell call a timeout of 30 minutes. Exit 0 is a green run; otherwise read `gh run view "$id" --json conclusion,jobs --jq '.conclusion, (.jobs[] | "\(.name) \(.conclusion)")'`.
