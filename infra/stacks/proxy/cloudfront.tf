locals {
  # "https://<id>.lambda-url.<region>.on.aws/" -> "<id>.lambda-url.<region>.on.aws"
  function_url_host = split("/", aws_lambda_function_url.proxy.function_url)[2]
  proxy_origin_id   = "dogear-proxy-lambda"

  # AWS managed policies.
  cache_policy_caching_disabled            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
  origin_request_policy_all_viewer_ex_host = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
  all_methods                              = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
}

resource "aws_cloudfront_origin_access_control" "proxy" {
  name                              = "dogear-proxy"
  description                       = "Signs CloudFront requests to the proxy Function URL"
  origin_access_control_origin_type = "lambda"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# The Free plan allows only managed cache policies: everything uses CachingDisabled. /v1/fx answers with
# Cache-Control max-age=43200, so browsers cache the rates themselves.
resource "aws_cloudfront_distribution" "proxy" {
  enabled         = true
  comment         = "Dog-Ear Deals proxy"
  is_ipv6_enabled = true
  web_acl_id      = aws_wafv2_web_acl.proxy.arn

  origin {
    origin_id                = local.proxy_origin_id
    domain_name              = local.function_url_host
    origin_access_control_id = aws_cloudfront_origin_access_control.proxy.id

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = 60
      origin_keepalive_timeout = 60
    }
  }

  # /v1/session and /v1/op: never cached. Forwards Origin, x-dogear-session, x-amz-content-sha256 and
  # CloudFront-Viewer-Address (everything but Host, which must stay the Function URL host for OAC).
  default_cache_behavior {
    target_origin_id         = local.proxy_origin_id
    allowed_methods          = local.all_methods
    cached_methods           = ["GET", "HEAD"]
    viewer_protocol_policy   = "https-only"
    cache_policy_id          = local.cache_policy_caching_disabled
    origin_request_policy_id = local.origin_request_policy_all_viewer_ex_host
  }

  # Simple cross-origin GETs need no preflight, so OPTIONS is not routed here.
  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

# CloudFront Free flat-rate plan: covers this distribution and its web ACL (one of each), so WAF and edge usage are
# not billed per request. Free-tier subscriptions are created immediately and deleted immediately on destroy.
# While covered, CloudFront refuses to replace the distribution's web ACL or delete the distribution.
resource "aws_pricingplanmanager_subscription" "free" {
  count = var.flat_rate_plan_enabled ? 1 : 0

  plan_family = "CloudFront"
  plan_tier   = "FREE"

  resource_arns = [
    aws_cloudfront_distribution.proxy.arn,
    aws_wafv2_web_acl.proxy.arn,
  ]
}

# The old /v1/fx cache policy (not allowed on the Free plan). Terraform deleted it in parallel with removing it from
# the distribution, and CloudFront refuses to delete a policy still in use, so forget it instead of destroying it.
# The unused policy costs nothing; delete it by hand (`dogear-fx`) whenever convenient, then drop this block.
removed {
  from = aws_cloudfront_cache_policy.fx

  lifecycle {
    destroy = false
  }
}
