output "sitekey" {
  description = "Public Turnstile site key (also in SSM /dogear/prod/turnstile-sitekey)."
  value       = cloudflare_turnstile_widget.site.sitekey
}
