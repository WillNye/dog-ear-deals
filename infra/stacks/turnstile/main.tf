terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }
}

variable "cloudflare_account_id" {
  description = "Cloudflare account that owns the Turnstile widget."
  type        = string
}

variable "region" {
  description = "AWS region for the SSM parameters."
  type        = string
  default     = "us-east-2"
}

# The API token comes from the CLOUDFLARE_API_TOKEN environment variable (Turnstile-scoped).
provider "cloudflare" {}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project = "dog-ear-deals"
    }
  }
}

# Invisible: Cloudflare never asks the person to click (see infra/README.md for the trade-off).
resource "cloudflare_turnstile_widget" "site" {
  account_id = var.cloudflare_account_id
  name       = "dog-ear-deals"
  domains    = ["localhost", "willnye.github.io"] # sorted: the API may return them sorted
  mode       = "invisible"
}

resource "aws_ssm_parameter" "sitekey" {
  name  = "/dogear/prod/turnstile-sitekey"
  type  = "String"
  value = cloudflare_turnstile_widget.site.sitekey
}

# The secret is held in this stack's state (private, encrypted S3 bucket) and in SSM as a SecureString.
resource "aws_ssm_parameter" "secret" {
  name  = "/dogear/prod/turnstile-secret"
  type  = "SecureString"
  value = cloudflare_turnstile_widget.site.secret
}
