module "github" {
  source = "../../modules/github"

  repository   = local.github.repository
  description  = local.github.description
  homepage_url = local.github.homepage_url
  topics       = local.github.topics
}
