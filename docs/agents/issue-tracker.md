# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use `gh` directly except when publishing a batch with devkit.

## Conventions

- **Publish multiple approved sub-issues under one existing parent**: run `node bin/devkit.mjs github issues publish --schema` for the batch format. Check the target and dependencies with `node bin/devkit.mjs github issues publish batch.json --dry-run` then publish without `--dry-run`. After a partial failure, keep the batch and state files and follow the [recovery instructions](../reference/github.md#devkit-github-issues-publish) before using `--resume`.
- **Create an issue**: `gh issue create --title "..." --body "..."`. Pass a multi-line body as `--body-file - <<'EOF'`, also to `gh issue comment`: a heredoc inside `--body "$(...)"` breaks on an apostrophe in the text under macOS's Bash 3.2.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). Use these dependencies also for a blocker in another repository (`--add-blocked-by https://github.com/<owner>/<repo>/issues/<n>`; `gh` takes a number or a URL, not `<owner>/<repo>#<n>`): a `Blocked by:` line in the body is invisible to the query in **Comment on blocked issues**. Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Consumer adoption**: when a devkit issue serves a consumer (`mrclrchtr/supi`, `mrclrchtr/octalog-next`) that must adopt the change, such as by setting a new `devkit.toml` key, the consumer's adoption issue is blocked by it (`--add-blocked-by` with the devkit issue URL). File the adoption issue when it is missing, so landing the devkit issue leads to it through **Comment on blocked issues**.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Name issues across repositories**: in an issue or comment of another repository, write every issue as `<owner>/<repo>#<n>`; there a bare `#<n>` links to that repository's issue.
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Claim**: before starting work on an issue, `gh issue edit <number> --add-label claimed --add-assignee @me`. When it serves a consumer, link the consumer's adoption issue as in **Consumer adoption**; confirm with `gh issue view` that a number the issue names is that issue.
- **Close after landing**: `devkit land` prints the `gh` commands that close the issues the landed commits close (`Closes #N`) and remove `claimed`; run them right after the landing, because GitHub closes those issues only when `main` is pushed. It also prints, for each of them, the command of **Comment on blocked issues** that lists the open issues it blocks.
- **Comment on blocked issues**: when an issue closes, every open issue it blocks gets a comment on what shipped, because that can differ from the plan it waited for. List them with `gh issue view <n> --json blocking --jq '.blocking.nodes[] | select(.state == "OPEN") | .url'`, which also finds issues in other repositories. Draft for each a short comment: the shipped design, links to the ADR or release notes, and the consequences for consumers. Show the drafts to the user and post them only once the user agrees.
- **Close**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>`, then follow **Comment on blocked issues**. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.
