variable "repository" {
  description = "The repository name, without its owner."
  type        = string
  nullable    = false
}

variable "description" {
  description = "The repository description shown on GitHub."
  type        = string
  nullable    = false
}

variable "homepage_url" {
  description = "The repository homepage, such as the npm package page."
  type        = string
  nullable    = false
}

variable "topics" {
  description = "Repository topics."
  type        = set(string)
  default     = []
}
