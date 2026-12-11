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

## Stacks

Both stacks use the S3 backend above (`stacks/turnstile.tfstate`, `stacks/proxy.tfstate`) and are applied by the
`deploy` workflow (turnstile first, then proxy). Do not apply them locally. Local checks need no credentials:

    terraform fmt -check -recursive infra
    terraform -chdir=infra/stacks/<stack> init -backend=false && terraform -chdir=infra/stacks/<stack> validate
    tflint --chdir infra/stacks/<stack> --config "$PWD/infra/.tflint.hcl"

A local plan of the proxy stack (read-only, never `apply`):

    proxy/scripts/build_lambda_zip.sh
    AWS_PROFILE=WillDogEarAccount terraform -chdir=infra/stacks/proxy init
    AWS_PROFILE=WillDogEarAccount TF_VAR_alert_email='<alert address>' \
      terraform -chdir=infra/stacks/proxy plan -lock=false \
      -var "proxy_zip_path=$PWD/build/proxy.zip" -var "killswitch_zip_path=$PWD/build/killswitch.zip"

Each stack (and bootstrap) commits a `.terraform.lock.hcl` with hashes for `linux_amd64` (CI) and `darwin_arm64`
(local). After changing a provider version, regenerate it with:

    terraform -chdir=infra/<dir> providers lock -platform=linux_amd64 -platform=darwin_arm64

### `stacks/turnstile`

Cloudflare Turnstile widget `dog-ear-deals` (managed mode; domains `willnye.github.io` and `localhost`) plus two SSM
parameters: `/dogear/prod/turnstile-sitekey` (String) and `/dogear/prod/turnstile-secret` (SecureString). Needs
`-var cloudflare_account_id=...` and the Turnstile-scoped API token in `CLOUDFLARE_API_TOKEN`.

The widget secret is stored in this stack's state (the private, encrypted state bucket) as well as in SSM.

### `stacks/proxy`

- Proxy Lambda `dogear-proxy` (Python 3.13, arm64, 256 MB, 360 s, unreserved by default) with the Lambda Web
  Adapter layer, a `RESPONSE_STREAM` Function URL (`AWS_IAM`), and a 3-day log group. Production CORS and Turnstile
  hostnames are `https://willnye.github.io` / `willnye.github.io` only; local development uses a local proxy.
- CloudFront distribution (HTTPS-only, OAC to the Function URL, `PriceClass_100`, no logging) and a CloudFront-scope
  WAF web ACL `dogear-proxy` in us-east-1 with four rules, in priority order: `kill-switch` (IP sets), `rate-per-ip`,
  `shape`, `rate-fx-per-ip`. The Free plan includes five rules; the ACL also avoids the features that need Pro or
  above: every action is a plain `block {}` (no custom response, status or body) and no rule reads a request header
  (`shape` looks only at the URI path and method; there is no per-session rate limit, and the app already rejects
  `/v1/op` without a valid session with a 401). Allowed shapes: POST/OPTIONS `/v1/op`, POST/OPTIONS `/v1/session`,
  GET/HEAD/OPTIONS `/v1/fx`. A plain WAF block is a 403 without CORS headers, so the browser sees a network failure.
  The web client therefore cannot tell "paused by the kill switch" from "unavailable" until Plan 2 adds an
  out-of-band status signal. The only status the app still sends is 503 `disabled` (the SSM flag, via
  `_DisabledGate`). A WAF block reaches the browser as a 403 or a network failure, never as a 429. `rate_limited`
  stays reserved in the web transport (its 429 mapping is currently dead code). A `check` block in `waf.tf` warns if
  the ACL is declared with more than five rules.
- Kill switch `dogear-killswitch`: triggered by the `dogear-burst-cost` alarm and the `dogear-monthly` budget (via
  SNS `dogear-alerts`) and by an hourly month-to-date check. It fills the WAF kill IP sets, sets the proxy's
  concurrency to 0, sets `/dogear/prod/proxy-disabled` to `true`, and emails via `dogear-notices`. Terraform ignores
  the IP set addresses, the proxy's reserved concurrency and the disabled flag after creation. Re-enable by invoking
  the kill switch with `{"action": "enable"}` (the `proxy-enable` workflow; see "Deploying" for the over-budget case).
- Burst alarm `dogear-burst-cost`: proxy Lambda GB-seconds per 5-minute period (`Duration` sum x 0.25 GB) at or above
  600 for 3 consecutive periods. 600 GB-s per 5 min is 2 GB-s per second, about 8 proxy Lambdas running flat out
  for 15 minutes, so a sustained burst trips the kill switch within about 15-20 minutes (a Lambda reports its
  duration when it finishes, so up to one 360 s invocation of lag). Normal use (a few library runs a day) never gets
  near it. Slower burns are caught by the hourly month-to-date check and, hours later, by the budget.
- `system.ping` (the streaming diagnostic) is capped at 120 s of total sleep per call (`count x delay_ms`), so a
  session holder cannot use it to pin a Lambda for the full 300 s op budget.
- SSM `/dogear/prod/session-hmac-key` (SecureString, random). The key is stored in this stack's state (the private,
  encrypted state bucket) as well as in SSM. The Turnstile secret is only read: its ARN is built from the name, so
  this stack plans before `stacks/turnstile` is applied, but the proxy cannot start sessions until it is.

#### CloudFront Free flat-rate plan

Terraform subscribes the distribution and the web ACL to the Free plan (`aws_pricingplanmanager_subscription`, AWS
provider >= 6.69) in the same apply. Until the subscription is active, the web ACL and its rules are billed at
standard WAF rates (prorated hourly), so check it right after the first apply (Task 15). Applies run only through
the `deploy` workflow: if the subscription is rejected, change the `flat_rate_plan_enabled` default in
`stacks/proxy/variables.tf` to `false` in a PR (or add `-var flat_rate_plan_enabled=false` to the `Apply
stacks/proxy` step of `deploy.yml`), deploy again, and subscribe the distribution in the CloudFront console instead.
While the plan is not active, the web ACL is billed at standard WAF rates (about $5 per month for the ACL plus $1 per
rule, about $10 per month in all), and the kill switch neither counts nor stops those fixed fees: they are outside
the $4 cap. If the plan cannot be made active the same day, detach or destroy the web ACL. While subscribed,
CloudFront refuses to replace the distribution's web ACL or delete the distribution.

#### Before the first apply

- **Lambda concurrency.** The proxy is unreserved by default and shares the account's concurrency pool. This
  account's limit was 10 on 2026-12-11. The Lambda docs
  (https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) say new accounts' reduced quotas are
  raised automatically based on usage, and that Lambda keeps 100 units unreserved on a standard account, so
  reserving needs enough account headroom. Separately: on 2026-12-11 this account's Service Quotas request
  (`L-B99A9384`) for 50 was rejected, and the rejection stated that the value must be greater than the default of
  1000. Check the current limit:

      AWS_PROFILE=WillDogEarAccount aws lambda get-account-settings --region us-east-2 \
        --query 'AccountLimit.ConcurrentExecutions'

  To reserve concurrency later, set `proxy_reserved_concurrency`. Because Terraform ignores changes to the
  function's reservation, an apply never changes an existing function: the variable sets the reservation only when
  the function is created, and is the value the kill switch's `enable` action restores. On an existing function,
  run the apply (so the kill switch gets the new value), then invoke `enable`:

      AWS_PROFILE=WillDogEarAccount aws lambda invoke --region us-east-2 --function-name dogear-killswitch \
        --cli-binary-format raw-in-base64-out --payload '{"action":"enable"}' /dev/stdout

  `enable` also clears the WAF block and the disabled flag, so only run it when the proxy should be live.

- **The kill switch shares the concurrency pool.** While the proxy is unreserved, `dogear-killswitch` (also
  unreserved) draws from the same account pool. If the proxy saturates the pool, the kill switch's invocations are
  throttled. SNS (alarm and budget) and EventBridge (hourly check) invoke it asynchronously, and Lambda retries
  throttled async invocations for up to 6 hours, so a kill can be delayed while the pool stays full (the budget
  e-mail still arrives, since SNS e-mail does not need Lambda). Once the account limit has grown enough, reserve
  concurrency for the proxy (`proxy_reserved_concurrency`) and keep at least 1 unreserved unit free for the kill
  switch, so the kill path cannot be starved.

- **Free-plan eligibility.** Confirm that the account can subscribe to CloudFront flat-rate plans, and that the Free
  tier accepts this web ACL (four rules, including IP-set rules; AWS's Free-plan page does not mention IP sets),
  `PriceClass_100`, and the custom `dogear-fx` cache policy. If it does not accept the IP-set rules, drop the
  `kill-switch` rule: the kill then relies on Lambda reserved concurrency 0 plus the SSM disabled flag. For any other
  rejection, use the fallback above.
- The Lambda Web Adapter layer `arn:aws:lambda:us-east-2:753240598075:layer:LambdaAdapterLayerArm64:30` (the
  `lwa_layer_arn` default) has been verified to exist for arm64.

#### Manual steps after the first apply

- Confirm the two SNS email subscriptions (`dogear-alerts`, `dogear-notices`) from the inbox of `alert_email` (the
  `ALERT_EMAIL` repository variable).
  Until confirmed, alerts reach only the kill switch.

## Deploying

All AWS access is GitHub OIDC; there are no stored AWS keys.

- **Pull requests** touching `infra/**` or `proxy/**` run `infra-plan.yml` (same-repo PRs only; fork PRs are
  skipped). It assumes `dogear-gha-plan` (repo variable `AWS_PLAN_ROLE_ARN`), builds the zips and runs a read-only
  `terraform plan -lock=false` of `stacks/proxy`. The last 60 lines appear as a single PR comment (updated in
  place on each push); a failed plan fails the check after the comment is posted.
- **Pushes to `main`** (and manual runs) start `deploy.yml`. The `infra` job uses the `production` environment, so
  it waits for a **manual approval** there. After approval it assumes `dogear-gha-deploy`
  (`AWS_DEPLOY_ROLE_ARN`), applies `stacks/turnstile` then `stacks/proxy`, and passes `proxy_url` and `sitekey`
  to the `site` job, which builds `web/` and publishes it to GitHub Pages. The site job fails if either value is
  empty or the proxy URL is not `https://`. Deploys run only for changes under `infra/`, `proxy/`, `web/` or the deploy workflow (or manually).
  Deploys are serialised (`concurrency: deploy`, never cancelled); a newer push replaces an older *pending* run in
  the same concurrency group.
- **After the kill switch trips** (the $4 budget), run the `Re-enable proxy` workflow from the Actions tab, give a
  reason, and approve the `production` environment. It first invokes `dogear-killswitch` with `{"action":"status"}`
  and prints the month-to-date estimate and budget (warning if the estimate is at or above it), then invokes it
  with `{"action":"enable"}`, prints the response in the job summary and fails if the invoke returns a
  `FunctionError` or the response is not `"ok": true`.
- **Re-enabling while still over budget has no lasting effect.** The hourly `check` kills the proxy again whenever
  the month-to-date estimate is at or above `BUDGET_USD`, including right after a manual enable. That is
  deliberate: the cap is a cap. The proxy stays off until the next month (the estimate resets on the 1st, UTC) or
  until `BUDGET_USD` is raised in `stacks/proxy/killswitch.tf` and deployed. The check sends one notice per kill
  ("... disabled: month-to-date estimate $X is at or above the $Y budget"). When the WAF IP sets were already
  blocking, the message instead reads "still over budget: month-to-date estimate $X is at or above the $Y budget;
  enable has no lasting effect until next month or a higher BUDGET_USD", but the kill is re-applied silently, so no
  hourly e-mail is sent.
- The `production` environment must have required reviewers and deployment branches limited to `main`: the deploy
  role trusts the environment itself, and `workflow_dispatch` can be started from any branch.
- Required GitHub settings: repo variables `AWS_DEPLOY_ROLE_ARN`, `AWS_PLAN_ROLE_ARN` and `ALERT_EMAIL` (the address
  for kill-switch alerts and notices; `deploy` and `infra-plan` pass it as `TF_VAR_alert_email` and fail early if it
  is empty, and it is deliberately not written anywhere in the repo); `production` environment
  with required reviewers, secret `CLOUDFLARE_API_TOKEN` and variable `CLOUDFLARE_ACCOUNT_ID`; Pages source set to
  GitHub Actions.
