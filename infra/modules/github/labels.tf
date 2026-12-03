# Marks an issue someone works on (docs/agents/issue-tracker.md); the commands
# devkit land prints remove it through remove-labels in devkit.toml. The
# resource is not authoritative, so GitHub's default labels stay unmanaged, and
# it updates a label that already exists instead of failing.
resource "github_issue_label" "claimed" {
  repository  = github_repository.this.name
  name        = "claimed"
  color       = "FBCA04"
  description = "Someone is working on this issue"
}
