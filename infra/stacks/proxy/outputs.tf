output "proxy_url" {
  description = "Public proxy base URL (CloudFront)."
  value       = "https://${aws_cloudfront_distribution.proxy.domain_name}"
}

output "distribution_id" {
  description = "CloudFront distribution ID."
  value       = aws_cloudfront_distribution.proxy.id
}

output "proxy_function_name" {
  description = "Proxy Lambda function name."
  value       = aws_lambda_function.proxy.function_name
}

output "killswitch_function_name" {
  description = "Kill-switch Lambda function name (invoke with {\"action\": \"enable\"} to re-enable)."
  value       = aws_lambda_function.killswitch.function_name
}

output "web_acl_arn" {
  description = "WAF web ACL ARN (CLOUDFRONT scope, us-east-1)."
  value       = aws_wafv2_web_acl.proxy.arn
}
