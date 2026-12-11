# Infrastructure

## Bootstrap (`infra/bootstrap`)

Creates the Terraform state bucket, the GitHub OIDC provider, and the two CI roles.
It uses **local state** (`infra/bootstrap/terraform.tfstate`), which is gitignored and
must never be committed. Back that file up somewhere safe (it is the only record of
these resources); losing it means re-importing them.

Apply manually with the personal profile:

    AWS_PROFILE=WillDogEarAccount terraform -chdir=infra/bootstrap apply

Requires Terraform >= 1.10.

### Roles

- `dogear-gha-deploy`: assumed by the `production` GitHub environment of `WillNye/dog-ear-deals`.
  `PowerUserAccess` plus IAM management limited to `dogear-*` roles and policies.
- `dogear-gha-plan`: assumed by pull request workflows. `ReadOnlyAccess` plus `kms:Decrypt`
  via SSM only.

PR plans must run with `-lock=false`, because the plan role cannot write the S3 lock object.

### Backend for later stacks

    bucket       = "<state_bucket>"
    region       = "us-east-2"
    use_lockfile = true
    encrypt      = true
    key          = "stacks/<stack>.tfstate"   # turnstile, proxy

### Outputs

Applied 2026-12-11 to account 565393050684. A copy of the local bootstrap state is kept at
`s3://dogear-tfstate-565393050684/bootstrap/terraform.tfstate.backup` (re-copy after any bootstrap change).

- `state_bucket`: `dogear-tfstate-565393050684`
- `deploy_role_arn`: `arn:aws:iam::565393050684:role/dogear-gha-deploy`
- `plan_role_arn`: `arn:aws:iam::565393050684:role/dogear-gha-plan`
