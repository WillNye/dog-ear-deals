# ------------------------------------------------------------------ proxy role

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "proxy" {
  name               = "dogear-proxy"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "proxy" {
  statement {
    sid       = "OwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.proxy.arn}:*"]
  }

  statement {
    sid     = "ReadParams"
    actions = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = [
      local.param_arns.hmac,
      local.param_arns.turnstile_secret,
      local.param_arns.disabled,
    ]
  }

  statement {
    sid       = "DecryptSecureStringsViaSsm"
    actions   = ["kms:Decrypt"]
    resources = [data.aws_kms_key.ssm.arn]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "proxy" {
  name   = "dogear-proxy"
  role   = aws_iam_role.proxy.id
  policy = data.aws_iam_policy_document.proxy.json
}

# ------------------------------------------------------------------ proxy function

# Metadata only: the app never logs bodies, tokens or query strings.
resource "aws_cloudwatch_log_group" "proxy" {
  name              = "/aws/lambda/${local.proxy_function_name}"
  retention_in_days = 3
}

resource "aws_lambda_function" "proxy" {
  function_name    = local.proxy_function_name
  role             = aws_iam_role.proxy.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  memory_size      = local.proxy_memory_mb
  timeout          = 360
  handler          = "run.sh"
  filename         = var.proxy_zip_path
  source_code_hash = filebase64sha256(var.proxy_zip_path)
  layers           = [var.lwa_layer_arn]

  # The kill switch sets this to 0 and back; Terraform only sets the initial value. -1 means unreserved.
  reserved_concurrent_executions = var.proxy_reserved_concurrency == null ? -1 : var.proxy_reserved_concurrency

  environment {
    variables = {
      AWS_LAMBDA_EXEC_WRAPPER      = "/opt/bootstrap"
      AWS_LWA_INVOKE_MODE          = "response_stream"
      AWS_LWA_PORT                 = "8080"
      AWS_LWA_READINESS_CHECK_PATH = "/healthz"
      ALLOWED_ORIGINS              = join(",", var.allowed_origins)
      TURNSTILE_HOSTNAMES          = join(",", var.turnstile_hostnames)
      SSM_HMAC_PARAM               = local.param_hmac
      SSM_TURNSTILE_SECRET_PARAM   = local.param_turnstile_secret
      SSM_DISABLED_PARAM           = local.param_disabled
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.proxy,
    aws_iam_role_policy.proxy,
  ]

  lifecycle {
    # Essential: after a kill the live value is 0. Without this, the next deploy would reset it and silently
    # re-enable the proxy.
    ignore_changes = [reserved_concurrent_executions]
  }
}

# Callable only through CloudFront (OAC signs every request). CORS is handled by the app, not here.
resource "aws_lambda_function_url" "proxy" {
  function_name      = aws_lambda_function.proxy.function_name
  authorization_type = "AWS_IAM"
  invoke_mode        = "RESPONSE_STREAM"
}

resource "aws_lambda_permission" "cloudfront_invoke_url" {
  statement_id           = "AllowCloudFrontInvokeFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.proxy.function_name
  principal              = "cloudfront.amazonaws.com"
  source_arn             = aws_cloudfront_distribution.proxy.arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke" {
  statement_id             = "AllowCloudFrontInvokeFunction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.proxy.function_name
  principal                = "cloudfront.amazonaws.com"
  source_arn               = aws_cloudfront_distribution.proxy.arn
  invoked_via_function_url = true
}
