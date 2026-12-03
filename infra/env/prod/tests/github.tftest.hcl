mock_provider "github" {}

variables {
  repository   = "test-repository"
  description  = "Test description"
  homepage_url = "https://example.invalid"
}

run "main_only_moves_forward" {
  command = apply
  module {
    source = "../../modules/github"
  }
  assert {
    condition = (
      github_repository_ruleset.main.repository == var.repository &&
      github_repository_ruleset.main.enforcement == "active" &&
      github_repository_ruleset.main.conditions[0].ref_name[0].include == tolist(["~DEFAULT_BRANCH"]) &&
      github_repository_ruleset.main.rules[0].deletion &&
      github_repository_ruleset.main.rules[0].non_fast_forward &&
      github_repository_ruleset.main.rules[0].required_linear_history
    )
    error_message = "The main ruleset must block deletion and force pushes and require linear history."
  }
  assert {
    condition = (
      length(github_repository_ruleset.main.bypass_actors) == 1 &&
      github_repository_ruleset.main.bypass_actors[0].actor_id == 5 &&
      github_repository_ruleset.main.bypass_actors[0].actor_type == "RepositoryRole"
    )
    error_message = "Only the Admin role bypasses the main ruleset, so the maintainer can push landed work."
  }
  assert {
    condition = (
      length(github_repository_ruleset.main.rules[0].required_status_checks) == 1 &&
      [for check in github_repository_ruleset.main.rules[0].required_status_checks[0].required_check : check.context] == ["verify"]
    )
    error_message = "PRs into main must pass the CI verify check."
  }
}

run "repository_allows_only_rebase_merges" {
  command = apply
  module {
    source = "../../modules/github"
  }
  assert {
    condition = (
      github_repository.this.visibility == "public" &&
      github_repository.this.allow_rebase_merge &&
      !github_repository.this.allow_merge_commit &&
      !github_repository.this.allow_squash_merge &&
      github_repository.this.archive_on_destroy
    )
    error_message = "The public repository merges by rebase only and archives instead of deleting."
  }
}

run "claimed_label_exists" {
  command = apply
  module {
    source = "../../modules/github"
  }
  assert {
    condition     = github_issue_label.claimed.repository == var.repository && github_issue_label.claimed.name == "claimed"
    error_message = "The claimed label must exist, because devkit land's close commands remove it."
  }
}
