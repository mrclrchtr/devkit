# The bundled Terraform ruleset; no plugins to download.
config {
  call_module_type = "local"
}

plugin "terraform" {
  enabled = true
  preset  = "recommended"
}

# mise pins OpenTofu, not the Terraform CLI.
rule "terraform_required_version" {
  enabled = false
}
