# CloudFront-scoped WAF (us-east-1), kept inside the CloudFront flat-rate Free plan.
# https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html
#
# Relies on (included in Free): at most 5 WAF rules (this ACL has 4), IP-based rate limiting, and plain block actions.
# IP set rules are not mentioned on that page; Task 15 must confirm the Free plan accepts them (infra/README.md has
# the fallback).
# Deliberately avoided (Pro and above only; using them can get the subscription refused or add charges):
#   - custom WAF responses (custom status, body or headers on a block): every block is a plain `block {}`;
#   - header-based threat filtering (rules that look at request headers) and header-keyed rate limiting: no rule
#     reads a header, so the per-session rate limit is gone and /v1/op without a session is rejected by the app (401).
# Request body size (64 KiB) is enforced in the app, not here. Sampled requests are off everywhere: samples include
# request headers (session tokens).
#
# A plain WAF block is a 403 without CORS headers, so the browser reports it as a network failure. The site cannot
# tell "paused by the kill switch" from "unavailable" until an out-of-band status signal exists (Plan 2).

locals {
  # Allowed (path, methods) shapes. Anything else is blocked by the `shape` rule (this also hides /healthz).
  waf_allowed_shapes = [
    { path = "/v1/op", methods = ["POST", "OPTIONS"] },
    { path = "/v1/session", methods = ["POST", "OPTIONS"] },
    { path = "/v1/fx", methods = ["GET", "HEAD", "OPTIONS"] },
  ]
}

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
  rule {
    name     = "shape"
    priority = 3

    action {
      block {}
    }

    statement {
      not_statement {
        statement {
          or_statement {
            dynamic "statement" {
              for_each = flatten([
                for shape in local.waf_allowed_shapes : [
                  for method in shape.methods : { path = shape.path, method = method }
                ]
              ])

              content {
                and_statement {
                  statement {
                    byte_match_statement {
                      search_string         = statement.value.path
                      positional_constraint = "EXACTLY"

                      field_to_match {
                        uri_path {}
                      }

                      text_transformation {
                        priority = 0
                        type     = "NONE"
                      }
                    }
                  }

                  statement {
                    byte_match_statement {
                      search_string         = statement.value.method
                      positional_constraint = "EXACTLY"

                      field_to_match {
                        method {}
                      }

                      text_transformation {
                        priority = 0
                        type     = "NONE"
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "dogear-shape"
      sampled_requests_enabled   = false
    }
  }

  rule {
    name     = "rate-fx-per-ip"
    priority = 4

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = 30
        evaluation_window_sec = 300
        aggregate_key_type    = "IP"

        scope_down_statement {
          byte_match_statement {
            search_string         = "/v1/fx"
            positional_constraint = "EXACTLY"

            field_to_match {
              uri_path {}
            }

            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "dogear-rate-fx-per-ip"
      sampled_requests_enabled   = false
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "dogear-proxy"
    sampled_requests_enabled   = false
  }
}
