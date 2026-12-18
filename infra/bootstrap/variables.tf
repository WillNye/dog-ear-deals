variable "region" {
  description = "AWS region for the bootstrap resources."
  type        = string
  default     = "us-east-2"
}

variable "github_repo" {
  description = <<-EOT
    GitHub repository allowed to assume the CI roles, as it appears in the OIDC token's `sub` claim. Repositories
    created after 2026-07-15 get GitHub's immutable subject format, owner@ownerId/name@repoId, so a renamed or
    re-created repository with the same name can't assume these roles.
  EOT
  type        = string
  default     = "WillNye@18331548/dog-ear-deals@1492709252"
}
