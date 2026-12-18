output "state_bucket" {
  description = "S3 bucket holding Terraform state for the later stacks."
  value       = aws_s3_bucket.state.bucket
}

output "deploy_role_arn" {
  description = "Role assumed by the production deploy workflow."
  value       = aws_iam_role.deploy.arn
}

output "plan_role_arn" {
  description = "Read-only role assumed by pull request plan runs."
  value       = aws_iam_role.plan.arn
}
