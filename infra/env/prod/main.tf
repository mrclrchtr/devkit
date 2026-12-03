module "github" {
  source = "../../modules/github"

  repository   = local.github.repository
  description  = local.github.description
  homepage_url = local.github.homepage_url
  topics       = local.github.topics

  release_app = {
    id        = local.github.release_app_id
    client_id = var.release_app_client_id
  }
  release_app_private_key = var.release_app_private_key
}
