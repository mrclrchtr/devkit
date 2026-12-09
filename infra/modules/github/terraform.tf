terraform {
  required_version = "1.17.3"

  required_providers {
    # The minimum version the module supports (github_actions_secret.value);
    # env/prod pins the exact version.
    github = {
      source  = "integrations/github"
      version = ">= 6.12"
    }
  }
}
