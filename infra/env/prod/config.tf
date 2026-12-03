locals {
  github = {
    owner        = "mrclrchtr"
    repository   = "devkit"
    description  = "Repository workflow commands for trunk-based development with Git worktrees."
    homepage_url = "https://www.npmjs.com/package/@mrclrchtr/devkit"
    topics       = ["cli", "developer-tools", "git", "git-worktree", "trunk-based-development"]
    # The numeric ID of the mrclrchtr-bot GitHub App, which creates release tags.
    release_app_id = 998895
  }
}
