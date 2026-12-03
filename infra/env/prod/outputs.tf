output "repository_ssh_url" {
  description = "Remote URL for git remote add origin."
  value       = module.github.ssh_clone_url
}
