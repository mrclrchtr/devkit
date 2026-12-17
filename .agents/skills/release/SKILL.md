---
name: release
description: "Prepare, curate, and ship a devkit release of the npm package or the Pkl package from main."
disable-model-invocation: true
compatibility: Requires Git, mise, and an authenticated gh CLI.
metadata:
  internal: true
---

# Release

devkit has two Release Units: **npm** (`@mrclrchtr/devkit`, tags `vX.Y.Z`, `CHANGELOG.md`) and **pkl** (the Hook Baseline's Pkl package `devkit`, tags `pkl-vX.Y.Z`, `pkl/CHANGELOG.md`). Pushing a Release Commit of one unit on `main` is the release: `chore: release X.Y.Z` makes CI tag it, create the GitHub release from the first changelog section, and publish to npm; `chore(pkl): release X.Y.Z` makes CI tag it and attach the package to the GitHub release. Read the Rules of `docs/release.md` before curating, and its Recovery table when a step fails. The user's invocation of this skill and their yes in step 3 authorize the push of `main`.

You are the editor: git-cliff writes a commit list, you turn it into notes the unit's user wants to read.

## 1. Prepare

1. Work in the worktree that has `main` checked out (`git worktree list`). Run `git pull --ff-only`; stop and report when the tree is dirty.
2. Confirm CI passed for the tip with [Watching a run](#watching-a-run); it returns at once for a finished run. Stop on a failed run and report its excerpts, or on an error that no run exists (the tip is not pushed).
3. Pick the unit. List each unit's commits since its latest tag:

   ```sh
   git log --format='%h %s%n%b' "$(git describe --tags --abbrev=0 --match 'v[0-9]*')..HEAD" -- . ':(exclude)pkl'
   tag=$(git describe --tags --abbrev=0 --match 'pkl-v[0-9]*' 2>/dev/null); git log --format='%h %s%n%b' ${tag:+"$tag"..}HEAD -- pkl
   ```

   A unit is releasable when its list has a `feat`, `fix`, `perf`, or `revert` commit, or a breaking one (`!` or a `BREAKING CHANGE:` footer). A commit that changes both `pkl/` and other files counts for both. Release the unit the user named. When the user named none and both are releasable, release npm and offer pkl once npm is complete, starting again at step 1.1 for it; one Release Commit releases one unit. When neither is releasable, report that and stop.

   npm goes first because `verify` refuses a pkl Release Commit while npm lacks the `@mrclrchtr/devkit` version that `minimumDevkitVersion` or `minimumPathDevkitVersion` in `pkl/hk.pkl` names, whichever is higher.
4. If the selected unit changes consumer configuration, setup requirements, migrations or agent workflows, compare those changes with `skills/setup-devkit/SKILL.md`. Keep optional features opt-in. If the skill needs an update, stop before preparing the release. Land the update separately through the numbered worktree workflow and restart at step 1.1 once the maintainer has pushed it.
5. Run `node bin/devkit.mjs release prepare` for npm or `node bin/devkit.mjs release prepare --unit pkl` for pkl, with `--version X.Y.Z` only when the user named a version. The first pkl release, when no `pkl-v` tag exists, is `--unit pkl --version 1.0.0`. Keep the output: the draft and the commit range are your input.
6. On an error, report it verbatim and stop.

Done when the unit's changelog starts with the new version's section and, for npm, `package.json` carries the version.

## 2. Curate

Rewrite the body of the first section of the unit's changelog; keep its heading line exactly. When the output says **Re-prepared**, keep the curated notes and work in the newly listed commits.

- Open with one sentence naming the release's themes.
- Each bullet states the user-visible effect, not the implementation. Merge commits that deliver one change.
- Put `### ⚠ BREAKING CHANGES` first when present, each with its migration step.
- A commit that breaks the unit's contract (Rules of `docs/release.md`) without a breaking marker is reported to the user in step 3, with the major version to pass as `--version`.
- Keep issue links; drop commit hashes.
- Drop a fix whose bug no released version had, such as one in a feature of the same range; the feature's bullet describes the fixed behavior.

**npm**, for a user of devkit's commands and presets:

- After the opening sentence, insert or refresh this line, replacing `pkl-vX.Y.Z` with the tag below. Stop if the lookup fails or returns no tag. State a minimum separately only if this npm release requires one.

  ```md
  **Hook Baseline:** `pkl-vX.Y.Z` at release time. [Check for newer releases](https://github.com/mrclrchtr/devkit/blob/main/pkl/CHANGELOG.md).
  ```

  ```sh
  set -o pipefail
  gh api --paginate repos/mrclrchtr/devkit/releases --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name | select(test("^pkl-v[0-9]+[.][0-9]+[.][0-9]+$"))' | sort -V | tail -1
  ```

- Group bullets under `###` headings by command (`devkit land`, `devkit release`, …) or area (Renovate preset, infra), largest first.
- A migration step names the wrapper or CI changes a consuming repository needs.

**pkl**, for a repository whose `hk.pkl` imports the Hook Baseline:

- Group bullets under `###` headings by hook (`pre-commit`, `commit-msg`, install hooks) or by `steps`, largest first.
- Each bullet says what changes in that repository's hooks: a step that is added or removed, a commit or message that is now rejected or accepted, a parameter it can now override.
- A change the repository must make in its `hk.pkl` is breaking; its migration step shows the Pkl lines to change, before and after.
- Take each migration step from the consumers' `hk.pkl` and `package.json` (AGENTS.md, Consumers): show the lines a consumer really changes, and say when none of them needs a change.
- When the minimum hk version rises, the first bullet names the new minimum and the `hk` pin to set in `mise.toml`; raising it is breaking.
- A bullet whose step names a devkit command says which `@mrclrchtr/devkit` version delivers the behavior the step promises, when that is newer than the version the Hook Baseline requires.

Done when every commit in the unit's list from step 1.3 is covered by a bullet or deliberately dropped as internal, and every statement about the consumers rests on their `hk.pkl` and `package.json` read in this run. The draft lists only `feat`, `fix`, `perf`, `revert`, and breaking commits; read every other commit in the range too, because a `chore`, `refactor`, or `docs` commit can change what a user sees.

## 3. Review with the user

Stage only the unit's files: `git add -- CHANGELOG.md package.json` for npm or `git add -- pkl/CHANGELOG.md` for pkl. Stop on unrelated changes, including staged or untracked files. Record `git rev-parse HEAD` and `git write-tree` as the review base and tree. Inspect `git diff <base> <tree>` and read the curated section from that snapshot (`git show <tree>:<changelog>`).

Show the unit, version, commit range, full curated section, `git status --short`, and `git diff --stat <base> <tree>`. Pushing publishes to npm or releases the Pkl package that importing repositories receive through Renovate. After requested edits, repeat this step.

Done when the user explicitly approves this base and tree.

## 4. Commit and push

1. In one shell call, substitute the recorded hashes (never recompute them for the assignments). Use `chore(pkl): release X.Y.Z` for pkl. Keep hooks enabled; add `--allow-empty` only for an empty re-prepare.

   ```sh
   base='<review base>'
   tree='<review tree>'
   test "$(git rev-parse HEAD)" = "$base" &&
     test "$(git write-tree)" = "$tree" &&
     git diff --quiet &&
     git commit -m "chore: release X.Y.Z" &&
     release=$(git rev-parse HEAD) &&
     test "$(git rev-parse "$release^")" = "$base" &&
     test "$(git rev-parse "$release^{tree}")" = "$tree" &&
     git push origin "$release:refs/heads/main"
   ```

   On a mismatch before commit, return to step 3. If the committed base or tree differs, show the actual commit and its diff as in step 3. Push that exact commit only after a fresh yes.
2. When the push is rejected because `origin/main` has new commits, `git fetch origin` and read them with `git log --format='%h %s%n%b' HEAD..origin/main`:
   - None is releasable for the unit (step 1.3): `git rebase origin/main`, wait for the CI of the new base with `node bin/devkit.mjs github run watch --commit "$(git rev-parse origin/main)"`, then show the rebased commit as in step 3. Push its exact SHA only after a fresh yes.
   - One is: keep the curated section from `git show HEAD:<changelog>`, drop the Release Commit with `git reset --keep origin/main`, and go back to step 1.4. Curate the saved notes plus the new commits, and show the result again in step 3.

Done when `git rev-parse origin/main` prints the Release Commit and its subject is exactly the one above.

## 5. Watch CI

1. Wait for the run of the Release Commit with [Watching a run](#watching-a-run).
2. Success for **npm**: confirm `gh release view vX.Y.Z --json url`, then wait for npm, which can lag a few minutes:

   ```sh
   for attempt in 1 2 3 4 5 6 7 8 9 10 11; do
     version=$(npm view @mrclrchtr/devkit version --prefer-online --fetch-retries=0 --fetch-timeout=10000) || {
       echo "npm registry query failed" >&2
       exit 1
     }
     if [ "$version" = X.Y.Z ]; then echo "$version"; exit 0; fi
     if [ "$attempt" != 11 ]; then sleep 30; fi
   done
   echo "npm confirmation timed out: expected X.Y.Z, latest was $version" >&2
   exit 2
   ```

   Give the shell call a 7-minute timeout. On error or timeout, report the confirmed GitHub release URL and the unconfirmed npm version separately, include the diagnostic and stop.

   Success for **pkl**: the `publish` job is skipped. Confirm the release is published and carries the four package files `devkit@X.Y.Z`, `devkit@X.Y.Z.sha256`, `devkit@X.Y.Z.zip`, and `devkit@X.Y.Z.zip.sha256`:

   ```sh
   gh release view pkl-vX.Y.Z --json url,isDraft,assets --jq '.url, "draft=\(.isDraft)", (.assets[].name)'
   ```

   Then confirm a repository can import the released package: a scratch repository whose `hk.pkl` amends the same `Config.pkl` URI as the released `pkl/hk.pkl` and imports the package passes `hk validate --deny-warnings` with devkit's pinned hk. Run it in the devkit checkout, with X.Y.Z filled in:

   ```sh
   hk=$(mise which hk); git fetch -q origin tag pkl-vX.Y.Z
   config=$(git show pkl-vX.Y.Z:pkl/hk.pkl | sed -n 's|^import \("[^"]*/Config\.pkl"\).*|\1|p')
   dir=$(mktemp -d) && git -C "$dir" init -q
   printf '%s\n' "amends $config" "" \
     'import "package://github.com/mrclrchtr/devkit/releases/download/pkl-vX.Y.Z/devkit@X.Y.Z#/hk.pkl" as devkit' "" \
     'steps = devkit.steps' 'hooks = devkit.hooks("true")' > "$dir/hk.pkl"
   (cd "$dir" && "$hk" validate --deny-warnings); echo "exit=$?"; rm -rf "$dir"
   ```

   Report the release URL.
3. Failure: from the excerpts the watch printed (`node bin/devkit.mjs github run failures <id>` prints them again), classify the failure as code or transient, and propose the matching row of the recovery table in `docs/release.md`. A pkl release left as a draft or without all four files is finished by `release_sha`; `publish_tag` takes only npm tags.

Done when the run is green and the release is complete (npm: `gh release view vX.Y.Z` succeeds and `npm view @mrclrchtr/devkit version` prints X.Y.Z; pkl: `draft=false`, all four files listed, and the scratch `hk validate` printed `exit=0`), or when a recovery row or an unconfirmed npm result is reported to the user.

## Watching a run

Wait for the CI run of the pushed `main` with `node bin/devkit.mjs github run watch --commit "$(git rev-parse origin/main)"`; the commit pins the run, so a watch that starts before a push lands cannot report the previous commit's run. Give the shell call a timeout of 35 minutes. Exit 0 is a green run. Exit 1 with a first line `<conclusion> <url>` is a failed run, and the output already holds its excerpts; exit 1 with a `✗` line is an error of the watch itself. Exit 2 means the run was still going after 30 minutes; run `node bin/devkit.mjs github run watch <id>` with the ID from the printed URL again.
