terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source = "hashicorp/aws"
      # 6.69 added aws_pricingplanmanager_subscription (CloudFront flat-rate plan).
      version = "~> 6.69"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project = "dog-ear-deals"
    }
  }
}

# CloudFront-scoped WAF resources live in us-east-1.
provider "aws" {
  alias  = "use1"
  region = "us-east-1"

  default_tags {
    tags = {
      project = "dog-ear-deals"
    }
  }
}

data "aws_caller_identity" "current" {}

# AWS-managed key that encrypts SecureString parameters.
data "aws_kms_key" "ssm" {
  key_id = "alias/aws/ssm"
}

locals {
  account_id = data.aws_caller_identity.current.account_id

  proxy_function_name      = "dogear-proxy"
  killswitch_function_name = "dogear-killswitch"
  proxy_memory_mb          = 256
  proxy_concurrency        = 40

  param_hmac             = "/dogear/prod/session-hmac-key"
  param_turnstile_secret = "/dogear/prod/turnstile-secret"
  param_disabled         = "/dogear/prod/proxy-disabled"

  # Built from names: the Turnstile secret is created by stacks/turnstile and only read here.
  param_arn_prefix = "arn:aws:ssm:${var.region}:${local.account_id}:parameter"
  param_arns = {
    hmac             = "${local.param_arn_prefix}${local.param_hmac}"
    turnstile_secret = "${local.param_arn_prefix}${local.param_turnstile_secret}"
    disabled         = "${local.param_arn_prefix}${local.param_disabled}"
  }
}

# ------------------------------------------------------------------ SSM params

resource "random_password" "hmac" {
  length  = 64
  special = false
}

# The key is held in this stack's state (private, encrypted S3 bucket) and in SSM as a SecureString.
resource "aws_ssm_parameter" "hmac" {
  name  = local.param_hmac
  type  = "SecureString"
  value = random_password.hmac.result
}

# Owned by the kill switch after creation.
resource "aws_ssm_parameter" "disabled" {
  name  = local.param_disabled
  type  = "String"
  value = "false"

  lifecycle {
    ignore_changes = [value]
  }
}
