terraform {
  required_version = "1.17.2"

  cloud {
    organization = "mrclrchtr-de"

    workspaces {
      name    = "devkit"
      project = "devkit"
    }
  }

  required_providers {
    github = {
      source  = "integrations/github"
      version = "= 6.13.0"
    }
  }
}
