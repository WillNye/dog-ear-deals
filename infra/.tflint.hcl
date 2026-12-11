# Shared TFLint config for every stack: tflint --chdir infra/stacks/<stack> --config "$PWD/infra/.tflint.hcl"
config {
  call_module_type = "local"
}

plugin "terraform" {
  enabled = true
  preset  = "recommended"
}
