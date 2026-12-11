terraform {
  backend "s3" {
    bucket       = "dogear-tfstate-565393050684"
    key          = "stacks/turnstile.tfstate"
    region       = "us-east-2"
    use_lockfile = true
    encrypt      = true
  }
}
