terraform {
  required_version = "1.17.2"

  required_providers {
    # The minimum major version the module supports; env/prod pins the exact version.
    github = {
      source  = "integrations/github"
      version = ">= 6.0"
    }
  }
}
