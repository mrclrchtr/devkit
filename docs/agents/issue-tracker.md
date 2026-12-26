# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use `gh` directly except when publishing a batch with devkit.

## Claiming and blockers

- **Read an issue**: fetch the body and comments when needed with `gh issue view <number> --json title,body,comments --jq '.title, .body, .comments[].body'`.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Claim**: before starting work on an issue, `gh issue edit <number> --add-label claimed --add-assignee @me`. When it serves a consumer, link the consumer's adoption issue as in [Consumer adoption](#consumer-adoption); confirm with `gh issue view` that a number the issue names is that issue.

## Inspect a blocker chain

For cross-repository planning, set the three inputs below. This read-only query follows only GitHub’s native `blockedBy` links, not mentions or suggested ordering. It shows up to ten blockers per issue for two levels, repeating shared blockers under each parent.

```sh
gh api graphql -f owner=mrclrchtr -f repo=octalog-next -F number=1332 -f query='
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        ...Row
        blockedBy(first: 10) {
          pageInfo { hasNextPage }
          nodes {
            ...Row
            blockedBy(first: 10) { pageInfo { hasNextPage } nodes { ...Row } }
          }
        }
      }
    }
  }
  fragment Row on Issue {
    repository { nameWithOwner }
    number title state
    status { name category { key } }
    issueDependenciesSummary { blockedBy totalBlockedBy }
    labels(first: 10) { nodes { name } pageInfo { hasNextPage } }
  }' --jq '
  def claim:
    if any(.labels.nodes[]?; .name == "claimed") then "claimed"
    elif .labels.pageInfo.hasNextPage == false and .labels.nodes != null and all(.labels.nodes[]?; .name != null) then "-"
    else "claim?" end;
  def tree($depth):
    if .repository.nameWithOwner == null or .number == null then "INCOMPLETE: missing issue"
    else
      .issueDependenciesSummary as $s | .blockedBy as $b |
      ([("  " * $depth) + .repository.nameWithOwner + "#" + (.number | tostring),
       .state, (.status.name // "?"), (.status.category.key // "?"), claim,
       "\($s.blockedBy // "?")/\($s.totalBlockedBy // "?")",
       (if $s.blockedBy == null or $s.totalBlockedBy == null or $s.blockedBy > $s.totalBlockedBy then "CHECK"
        elif $depth == 2 then (if $s.totalBlockedBy > 0 then "depth limit" else "-" end)
        elif ([$b.nodes[]? | select(.state == "OPEN")] | length) > $s.blockedBy or
             ([$b.nodes[]? | select(.state == "CLOSED")] | length) > ($s.totalBlockedBy - $s.blockedBy) then "CHECK"
        elif $b.pageInfo.hasNextPage != false or $b.nodes == null or any($b.nodes[]?; .state == null) then "incomplete"
        elif ($b.nodes | length) != $s.totalBlockedBy then "CHECK"
        else "-" end), .title] | @tsv),
      ($b.nodes[]? | tree($depth + 1))
    end;
  if (.errors | length) > 0 then "INCOMPLETE: GraphQL errors"
  else .data.repository.issue | tree(0) end'
```

Read each row as issue, state, status, category, claim, **open/total direct blockers**, list check and title. `0/1` means the only blocker is closed. Zero open blockers says nothing about work in progress: `started` is the planning category; `claimed` is the separate work reservation. `?` means unknown. A local commit mention does not prove completion.

On an API error or `CHECK`, verify access and counts before relying on the result. `incomplete` flags missing or paginated entries, not a zero count. For a longer chain, rerun from the issue at the depth limit. For a wider list, increase `first` on the affected connection or [page through it](https://docs.github.com/en/graphql/guides/using-pagination-in-the-graphql-api).

**Compare with separate lookups:** Run without `--jq` and measure JSON bytes with `tr -d '\n' | wc -c`. For each distinct issue, repeat with just `...Row` inside `issue`, adding `blockedBy(first: 10) { pageInfo { hasNextPage } nodes { repository { nameWithOwner } number } }` for expanded issues. Compare rows and parent-child links by full issue reference, then sum calls and bytes. The example returned the same ten issues and links in one call (3,931 bytes) instead of ten (4,845 bytes), excluding trailing newlines. Shared branches can increase response size.

## Creating issues

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

- **Create an issue**: `gh issue create --title "..." --body "..."`. Pass a multi-line body as `--body-file - <<'EOF'`, also to `gh issue comment`: a heredoc inside `--body "$(...)"` breaks on an apostrophe in the text under macOS's Bash 3.2.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Publish multiple approved sub-issues under one existing parent**: run `node bin/devkit.mjs github issues publish --schema` for the batch format. Check the target and dependencies with `node bin/devkit.mjs github issues publish batch.json --dry-run` then publish without `--dry-run`. After a partial failure, keep the batch and state files and follow the [recovery instructions](../reference/github.md#devkit-github-issues-publish) before using `--resume`.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). Use these dependencies also for a blocker in another repository (`--add-blocked-by https://github.com/<owner>/<repo>/issues/<n>`; `gh` takes a number or a URL, not `<owner>/<repo>#<n>`): a `Blocked by:` line in the body is invisible to the query in [Closing issues](#closing-issues). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Name issues across repositories**: in an issue or comment of another repository, write every issue as `<owner>/<repo>#<n>`; there a bare `#<n>` links to that repository's issue.

## Consumer adoption

When a devkit issue serves a consumer (`mrclrchtr/supi`, `mrclrchtr/octalog-next`) that must adopt the change, such as by setting a new `devkit.toml` key, the consumer's adoption issue is blocked by it (`--add-blocked-by` with the devkit issue URL). [File the adoption issue](#creating-issues) when it is missing, so landing the devkit issue leads to it through [Closing issues](#closing-issues).

## Closing issues

For multiline comments and cross-repository references, see [Creating issues](#creating-issues).

- **Close**: first explain the outcome and its impact on the issue itself with `gh issue comment <number> --body "..."`. Once the comment is posted, run `gh issue close <number>`, remove `claimed` if present, then follow **Comment on blocked issues**. Use a separate comment because `gh issue close --comment` silently drops the comment on an already-closed issue.
- **Close after landing**: follow **Close** for each issue named by a closing keyword (`Closes #N`) as soon as the work lands on local `main`. After posting the comment, use the commands `devkit land` prints to close the issue, remove `claimed` and list the open issues it blocks. GitHub only closes issues automatically on push.
- **Comment on blocked issues**: when an issue closes, every open issue it blocks gets a comment on what shipped, because that can differ from the plan it waited for. List them with `gh issue view <n> --json blocking --jq '.blocking.nodes[] | select(.state == "OPEN") | .url'`, which also finds issues in other repositories. Draft for each a short comment: the shipped design, links to the ADR or release notes, and the consequences for consumers. Show the drafts to the user and post them only once the user agrees.

## Triage

- **List issues**: for a filtered list, use `gh issue list --state open --label <label> --json number,title --jq '.[] | [.number, .title] | @tsv'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`

Use GitHub's native **Priority**, **Effort** and **Status** rather than labels or project fields. Start with open issues, excluding pull requests. The columns are number, issue node ID, status, single-select fields, open blocker count, labels and title.

```sh
gh api --paginate 'repos/{owner}/{repo}/issues?state=open&per_page=100' --jq '
  .[] | select(.pull_request == null) |
  [.number, .node_id, .status.name,
   ([.issue_field_values[]? | select(.single_select_option) |
     .issue_field_name + "=" + .single_select_option.name] | join(",")),
   .issue_dependencies_summary.blocked_by, ([.labels[].name] | join(",")), .title] | @tsv'
```

Even when every issue has an empty field, the repository lists its options. Look up the current GraphQL IDs by name:

```sh
gh api graphql -F owner='{owner}' -F repo='{repo}' -f query='
  query($owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) {
      issueFields(first: 100) { nodes { ... on IssueFieldSingleSelect { name id options { name id } } } }
      planningStatuses(first: 100) { nodes { name id } }
    }
  }' --jq '.data.repository'
```

For an approved Priority or Effort change, use the issue's `node_id` as `$issue`, the field ID as `$field` and an option ID **from that field** as `$option`:

```sh
gh api graphql -f issue="$issue" -f field="$field" -f option="$option" -f query='
  mutation($issue: ID!, $field: ID!, $option: ID!) {
    setIssueFieldValue(input: {issueId: $issue, issueFields: [
      {fieldId: $field, singleSelectOptionId: $option}
    ]}) { issue { number } }
  }' --jq '.data.setIssueFieldValue.issue.number'
```

For Status, use `setIssueStatus` with the same `issueId` and a `statusId` from `planningStatuses`. Verify changes with the list above or, for a closed issue, `gh api 'repos/{owner}/{repo}/issues/<number>' --jq '.status.name, .issue_field_values'`.

## When a skill says "publish to the issue tracker"

See [Creating issues](#creating-issues).

## When a skill says "fetch the relevant ticket"

See [Claiming and blockers](#claiming-and-blockers).
