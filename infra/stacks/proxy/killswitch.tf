# ------------------------------------------------------------------ SNS topics

# Alarm and budget notifications. Delivered to the kill switch (which trips on any message) and by email.
resource "aws_sns_topic" "alerts" {
  name = "dogear-alerts"
}

# Kill-switch results and the budget forecast. Email only.
resource "aws_sns_topic" "notices" {
  name = "dogear-notices"
}

data "aws_iam_policy_document" "alerts_topic" {
  statement {
    sid       = "CloudWatchBurstAlarm"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_metric_alarm.burst_cost.arn]
    }
  }

  statement {
    sid       = "Budgets"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]

    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts_topic.json
}

# The budget's forecast notification goes here.
data "aws_iam_policy_document" "notices_topic" {
  statement {
    sid       = "Budgets"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.notices.arn]

    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "notices" {
  arn    = aws_sns_topic.notices.arn
  policy = data.aws_iam_policy_document.notices_topic.json
}

# Email subscriptions stay pending until the owner confirms them from the inbox.
resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_sns_topic_subscription" "notices_email" {
  topic_arn = aws_sns_topic.notices.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_sns_topic_subscription" "alerts_killswitch" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "lambda"
  endpoint  = aws_lambda_function.killswitch.arn

  depends_on = [aws_lambda_permission.killswitch_sns]
}

# ------------------------------------------------------------------ kill-switch role

resource "aws_iam_role" "killswitch" {
  name               = "dogear-killswitch"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "killswitch" {
  statement {
    sid       = "OwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.killswitch.arn}:*"]
  }

  statement {
    sid       = "KillIpSets"
    actions   = ["wafv2:GetIPSet", "wafv2:UpdateIPSet"]
    resources = [aws_wafv2_ip_set.kill_v4.arn, aws_wafv2_ip_set.kill_v6.arn]
  }

  statement {
    sid = "ProxyConcurrency"
    actions = [
      "lambda:PutFunctionConcurrency",
      "lambda:DeleteFunctionConcurrency",
      "lambda:GetFunctionConcurrency",
    ]
    resources = [aws_lambda_function.proxy.arn]
  }

  statement {
    sid       = "DisabledFlag"
    actions   = ["ssm:PutParameter", "ssm:GetParameter"]
    resources = [aws_ssm_parameter.disabled.arn]
  }

  # GetMetricData has no resource-level permissions.
  statement {
    sid       = "ReadMetrics"
    actions   = ["cloudwatch:GetMetricData"]
    resources = ["*"]
  }

  statement {
    sid       = "Notify"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.notices.arn]
  }
}

resource "aws_iam_role_policy" "killswitch" {
  name   = "dogear-killswitch"
  role   = aws_iam_role.killswitch.id
  policy = data.aws_iam_policy_document.killswitch.json
}

# ------------------------------------------------------------------ kill-switch function

resource "aws_cloudwatch_log_group" "killswitch" {
  name              = "/aws/lambda/${local.killswitch_function_name}"
  retention_in_days = 3
}

resource "aws_lambda_function" "killswitch" {
  function_name    = local.killswitch_function_name
  role             = aws_iam_role.killswitch.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  memory_size      = 128
  timeout          = 60
  handler          = "dogear_killswitch.handler.handler"
  filename         = var.killswitch_zip_path
  source_code_hash = filebase64sha256(var.killswitch_zip_path)

  environment {
    variables = {
      PROXY_FUNCTION_NAME = aws_lambda_function.proxy.function_name
      ENABLED_CONCURRENCY = var.proxy_reserved_concurrency == null ? "unreserved" : tostring(var.proxy_reserved_concurrency)
      IPSET_V4_NAME       = aws_wafv2_ip_set.kill_v4.name
      IPSET_V4_ID         = aws_wafv2_ip_set.kill_v4.id
      IPSET_V6_NAME       = aws_wafv2_ip_set.kill_v6.name
      IPSET_V6_ID         = aws_wafv2_ip_set.kill_v6.id
      DISABLED_PARAM      = aws_ssm_parameter.disabled.name
      NOTICES_TOPIC_ARN   = aws_sns_topic.notices.arn
      BUDGET_USD          = "4"
      MEMORY_GB           = tostring(local.proxy_memory_mb / 1024)
      ASSUME_FREE_TIER    = "true"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.killswitch,
    aws_iam_role_policy.killswitch,
  ]
}

resource "aws_lambda_permission" "killswitch_sns" {
  statement_id  = "AllowAlertsTopic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.killswitch.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.alerts.arn
}

# ------------------------------------------------------------------ hourly month-to-date check

resource "aws_cloudwatch_event_rule" "killswitch_check" {
  name                = "dogear-killswitch-check"
  description         = "Hourly month-to-date cost estimate; trips the kill switch at the budget"
  schedule_expression = "rate(1 hour)"
}

resource "aws_cloudwatch_event_target" "killswitch_check" {
  rule  = aws_cloudwatch_event_rule.killswitch_check.name
  arn   = aws_lambda_function.killswitch.arn
  input = jsonencode({ action = "check" })
}

resource "aws_lambda_permission" "killswitch_events" {
  statement_id  = "AllowHourlyCheck"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.killswitch.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.killswitch_check.arn
}
