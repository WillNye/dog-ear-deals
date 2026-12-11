variable "region" {
  description = "AWS region for the proxy, its parameters and the kill switch."
  type        = string
  default     = "us-east-2"
}

variable "proxy_zip_path" {
  description = "Path to build/proxy.zip (proxy/scripts/build_lambda_zip.sh)."
  type        = string
}

variable "killswitch_zip_path" {
  description = "Path to build/killswitch.zip (proxy/scripts/build_lambda_zip.sh)."
  type        = string
}

variable "lwa_layer_arn" {
  description = "AWS Lambda Web Adapter layer (arm64), published by account 753240598075."
  type        = string
  default     = "arn:aws:lambda:us-east-2:753240598075:layer:LambdaAdapterLayerArm64:30"
}

variable "alert_email" {
  description = "Receives kill-switch alerts and notices (the subscription must be confirmed from the inbox). No default, so the address stays out of the repo: CI passes it as TF_VAR_alert_email from the ALERT_EMAIL repository variable."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+$", var.alert_email))
    error_message = "alert_email must be an e-mail address."
  }
}

variable "allowed_origins" {
  description = "Browser origins the production proxy accepts (CORS). Local development uses a local proxy."
  type        = list(string)
  default     = ["https://willnye.github.io"]
}

variable "turnstile_hostnames" {
  description = "Hostnames a Turnstile token must have been solved on to get a session."
  type        = list(string)
  default     = ["willnye.github.io"]
}

variable "flat_rate_plan_enabled" {
  description = "Subscribe the distribution and web ACL to the CloudFront Free flat-rate plan."
  type        = bool
  default     = true
}

variable "proxy_reserved_concurrency" {
  description = "Reserved concurrency for the proxy. null leaves it unreserved (shares the account pool)."
  type        = number
  default     = null
  nullable    = true

  validation {
    condition     = var.proxy_reserved_concurrency == null || try(var.proxy_reserved_concurrency >= 1 && floor(var.proxy_reserved_concurrency) == var.proxy_reserved_concurrency, false)
    error_message = "proxy_reserved_concurrency must be null or a whole number of at least 1."
  }
}
