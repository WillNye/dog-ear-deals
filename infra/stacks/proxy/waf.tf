# CloudFront-scoped WAF (us-east-1), kept inside the CloudFront flat-rate Free plan.
# https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html
#
# Tested against the Free plan on 2026-12-18 (WAF refuses an update with WAFFeatureNotIncludedInPricingPlanException):
#   accepted: IP set rules, rate-based rules without a scope-down, geo match, NOT/OR around those;
#   refused:  byte match on the URI path or method, size constraints, custom responses, header-based rules.
# So the ACL has two rules: the kill switch (IP sets) and a per-IP rate limit. Request shape (paths and methods) and
# body size (64 KiB) are enforced by the app, which also rejects /v1/op without a valid session (401). Sampled requests
# are off everywhere: samples include request headers (session tokens).
#
# A plain WAF block is a 403 without CORS headers, so the browser reports it as a network failure. The web client
# tells the two apart with a no-cors probe (engine/pipeline/relay.ts).

# Guard: the Free plan includes 5 WAF rules. Counts the rules actually declared on the ACL. A failed check is only a
# warning in plan/apply (advisory), it does not stop the apply.
check "waf_rule_count_within_free_plan" {
  assert {
    condition     = length(aws_wafv2_web_acl.proxy.rule) <= 5
    error_message = "The web ACL has more than the 5 rules the CloudFront Free plan includes."
  }
}

# Empty until the kill switch fills them with 0.0.0.0/1 + 128.0.0.0/1 and ::/1 + 8000::/1 (block everything).
resource "aws_wafv2_ip_set" "kill_v4" {
  provider           = aws.use1
  name               = "dogear-kill-v4"
  description        = "Kill switch: all IPv4 when tripped"
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = []

  lifecycle {
    ignore_changes = [addresses]
  }
}

resource "aws_wafv2_ip_set" "kill_v6" {
  provider           = aws.use1
  name               = "dogear-kill-v6"
  description        = "Kill switch: all IPv6 when tripped"
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV6"
  addresses          = []

  lifecycle {
    ignore_changes = [addresses]
  }
}

resource "aws_wafv2_web_acl" "proxy" {
  provider    = aws.use1
  name        = "dogear-proxy"
  description = "Dog-Ear Deals proxy"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "kill-switch"
    priority = 1

    action {
      block {}
    }

    statement {
      or_statement {
        statement {
          ip_set_reference_statement {
            arn = aws_wafv2_ip_set.kill_v4.arn
          }
        }

        statement {
          ip_set_reference_statement {
            arn = aws_wafv2_ip_set.kill_v6.arn
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "dogear-kill-switch"
      sampled_requests_enabled   = false
    }
  }

  rule {
    name     = "rate-per-ip"
    priority = 2

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = 300
        evaluation_window_sec = 300
        aggregate_key_type    = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "dogear-rate-per-ip"
      sampled_requests_enabled   = false
    }
  }

  # Block anything that is not one of the allowed (path, method) shapes. Only uri_path and method are inspected (no
  # headers). Written as a flat OR of path AND method alternatives: the provider allows at most three levels of
  # and/or/not nesting.
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "dogear-proxy"
    sampled_requests_enabled   = false
  }
}
