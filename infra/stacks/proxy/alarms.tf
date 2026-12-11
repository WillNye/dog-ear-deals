# Burst: proxy GB-seconds in the last hour. 29,000 GB-s/h is about $4 per 24 h after the always-free allowance.
resource "aws_cloudwatch_metric_alarm" "burst_cost" {
  alarm_name          = "dogear-burst-cost"
  alarm_description   = "Proxy Lambda GB-seconds per hour on pace for $4 in 24 h; trips the kill switch"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 29000
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  metric_query {
    id          = "gbs"
    label       = "GB-seconds per hour"
    expression  = "m1/1000*${local.proxy_memory_mb / 1024}"
    return_data = true
  }

  metric_query {
    id = "m1"

    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Duration"
      stat        = "Sum"
      period      = 3600

      dimensions = {
        FunctionName = aws_lambda_function.proxy.function_name
      }
    }
  }
}

# Backstop on real billed cost (whole account, hours of lag). Actual over $4 trips the kill switch; a forecast over
# $4 only notifies. Budgets offers no "greater than or equal" operator.
resource "aws_budgets_budget" "monthly" {
  name         = "dogear-monthly"
  budget_type  = "COST"
  limit_amount = "4.0"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    notification_type         = "ACTUAL"
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }

  notification {
    notification_type         = "FORECASTED"
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    subscriber_sns_topic_arns = [aws_sns_topic.notices.arn]
  }

  depends_on = [
    aws_sns_topic_policy.alerts,
    aws_sns_topic_policy.notices,
  ]
}
