variable "region" {
  description = "AWS region for the bootstrap resources."
  type        = string
  default     = "us-east-2"
}

variable "github_repo" {
  description = "GitHub repository (owner/name) allowed to assume the CI roles."
  type        = string
  default     = "WillNye/dog-ear-deals"
}
