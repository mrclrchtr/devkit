# A version is consumed by its tag, v* for the npm Release Unit and pkl-v* for
# the pkl Release Unit, so a tag is never moved or deleted. Only the release
# GitHub App creates these tags: the `release` job of
# .github/workflows/ci.yml tags the verified Release Commit with a token of
# this app, because the built-in GitHub Actions app cannot bypass a ruleset in
# a repository owned by a user. A bypass covers every rule of its ruleset, so
# moves and deletions sit in a second ruleset that nobody bypasses.
resource "github_repository_ruleset" "release_tag_creation" {
  repository  = github_repository.this.name
  name        = "release tag creation"
  target      = "tag"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/tags/v*", "refs/tags/pkl-v*"]
      exclude = []
    }
  }

  bypass_actors {
    actor_id    = var.release_app.id
    actor_type  = "Integration"
    bypass_mode = "always"
  }

  rules {
    creation = true
  }
}

resource "github_repository_ruleset" "release_tags_immutable" {
  repository  = github_repository.this.name
  name        = "release tags immutable"
  target      = "tag"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/tags/v*", "refs/tags/pkl-v*"]
      exclude = []
    }
  }

  rules {
    update   = true
    deletion = true
  }
}

# The release job mints its token from these with actions/create-github-app-token.
resource "github_actions_variable" "release_app_client_id" {
  repository    = github_repository.this.name
  variable_name = "MRCLRCHTR_BOT_CLIENT_ID"
  value         = var.release_app.client_id
}

# Provider 6.13 has no write-only secret attribute: the key is stored in the
# encrypted OpenTofu state.
resource "github_actions_secret" "release_app_private_key" {
  repository  = github_repository.this.name
  secret_name = "MRCLRCHTR_BOT_PRIVATE_KEY"
  value       = var.release_app_private_key
}
