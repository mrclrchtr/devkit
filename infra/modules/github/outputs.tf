output "ssh_clone_url" {
  description = "The repository's SSH clone URL."
  value       = github_repository.this.ssh_clone_url
}
