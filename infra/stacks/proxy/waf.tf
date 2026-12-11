# CloudFront-scoped WAF (us-east-1). Five rules, the most the CloudFront Free flat-rate plan includes.
# Request body size (64 KiB) is enforced in the app, not here (Review Focus 3).
# Sampled requests are off everywhere: samples include request headers (session tokens).
#
# Every Block returns a JSON body with CORS headers so the site can read it (the default WAF 403 has none and looks
# like a network failure): kill switch 503 `disabled`, rate rules 429 `rate_limited`, shape 403 `forbidden`.
# Content-Type comes from the body's content_type (WAF refuses a custom content-type header). A blocked CORS
# preflight still fails in the browser (a preflight needs a 2xx), so a POST only sees these bodies while its
# preflight is cached (Access-Control-Max-Age); GET /v1/fx is a simple request and always sees them.

locals {
  # Access-Control-Allow-Origin takes a single origin: the production site.
  waf_cors_origin = var.allowed_origins[0]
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

  custom_response_body {
    key          = "disabled"
    content      = jsonencode({ code = "disabled", message = "proxy disabled" })
    content_type = "APPLICATION_JSON"
  }

  custom_response_body {
    key          = "rate_limited"
    content      = jsonencode({ code = "rate_limited", message = "slow down" })
    content_type = "APPLICATION_JSON"
  }

  custom_response_body {
    key          = "forbidden"
    content      = jsonencode({ code = "forbidden", message = "forbidden" })
    content_type = "APPLICATION_JSON"
  }

  rule {
    name     = "kill-switch"
    priority = 1

    action {
      block {
        custom_response {
          response_code            = 503
          custom_response_body_key = "disabled"

          response_header {
            name  = "access-control-allow-origin"
            value = local.waf_cors_origin
          }

          response_header {
            name  = "vary"
            value = "Origin"
          }
        }
      }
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
      block {
        custom_response {
          response_code            = 429
          custom_response_body_key = "rate_limited"

          response_header {
            name  = "access-control-allow-origin"
            value = local.waf_cors_origin
          }

          response_header {
            name  = "vary"
            value = "Origin"
          }
        }
      }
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

  # Requests without the header are not counted by this rule.
  rule {
    name     = "rate-per-session"
    priority = 3

    action {
      block {
        custom_response {
          response_code            = 429
          custom_response_body_key = "rate_limited"

          response_header {
            name  = "access-control-allow-origin"
            value = local.waf_cors_origin
          }

          response_header {
            name  = "vary"
            value = "Origin"
          }
        }
      }
    }

    statement {
      rate_based_statement {
        limit                 = 150
        evaluation_window_sec = 300
        aggregate_key_type    = "CUSTOM_KEYS"

        custom_key {
          header {
            name = "x-dogear-session"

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
      metric_name                = "dogear-rate-per-session"
      sampled_requests_enabled   = false
    }
  }

  # Block anything that is not one of the routes below (this also hides /healthz). Written as a flat OR of
  # path AND method alternatives: the provider allows at most three levels of and/or/not nesting.
  rule {
    name     = "shape"
    priority = 4

    action {
      block {
        custom_response {
          response_code            = 403
          custom_response_body_key = "forbidden"

          response_header {
            name  = "access-control-allow-origin"
            value = local.waf_cors_origin
          }

          response_header {
            name  = "vary"
            value = "Origin"
          }
        }
      }
    }

    statement {
      not_statement {
        statement {
          or_statement {
            # POST /v1/op with x-dogear-session
            statement {
              and_statement {
                statement {
                  byte_match_statement {
                    search_string         = "/v1/op"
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
                    search_string         = "POST"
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

                statement {
                  size_constraint_statement {
                    comparison_operator = "GT"
                    size                = 0

                    field_to_match {
                      single_header {
                        name = "x-dogear-session"
                      }
                    }

                    text_transformation {
                      priority = 0
                      type     = "NONE"
                    }
                  }
                }
              }
            }

            # OPTIONS /v1/op
            statement {
              and_statement {
                statement {
                  byte_match_statement {
                    search_string         = "/v1/op"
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
                    search_string         = "OPTIONS"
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

            # POST /v1/session
            statement {
              and_statement {
                statement {
                  byte_match_statement {
                    search_string         = "/v1/session"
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
                    search_string         = "POST"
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

            # OPTIONS /v1/session
            statement {
              and_statement {
                statement {
                  byte_match_statement {
                    search_string         = "/v1/session"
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
                    search_string         = "OPTIONS"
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

            # GET /v1/fx
            statement {
              and_statement {
                statement {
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

                statement {
                  byte_match_statement {
                    search_string         = "GET"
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

            # HEAD /v1/fx
            statement {
              and_statement {
                statement {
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

                statement {
                  byte_match_statement {
                    search_string         = "HEAD"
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

            # OPTIONS /v1/fx
            statement {
              and_statement {
                statement {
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

                statement {
                  byte_match_statement {
                    search_string         = "OPTIONS"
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

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "dogear-shape"
      sampled_requests_enabled   = false
    }
  }

  rule {
    name     = "rate-fx-per-ip"
    priority = 5

    action {
      block {
        custom_response {
          response_code            = 429
          custom_response_body_key = "rate_limited"

          response_header {
            name  = "access-control-allow-origin"
            value = local.waf_cors_origin
          }

          response_header {
            name  = "vary"
            value = "Origin"
          }
        }
      }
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
