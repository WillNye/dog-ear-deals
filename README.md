# Dog-Ear Deals

Watches the books on your to-read list and tells you when one goes on sale at Audible, Kindle, Kobo, Chirp or
Libro.fm. Only your books, nothing else.

It runs in the browser as an installable web app. Your lists, prices and retailer sign-ins stay in your browser's
own storage. Retailer requests go through a small stateless proxy that keeps nothing and logs nothing.

## Layout

| Path | What it is |
|---|---|
| `web/` | The web app: React + Vite, with the engine in a Web Worker and SQLite (WASM) on the device |
| `proxy/` | The retailer proxy: Python, FastAPI, streamed responses, run on AWS Lambda |
| `infra/` | Terraform for the proxy, CloudFront, WAF and the spend kill switch (see `infra/README.md`) |
| `schemas/` | The proxy's wire schema; the web app's types are generated from it |
| `tools/golden/` | Generates the matching test vectors the web app is checked against |

## Running it locally

You need Node with corepack (pnpm 9), Python 3.13 and [uv](https://docs.astral.sh/uv/).

```sh
# Terminal 1: the proxy on http://localhost:8000
cd proxy
uv run python scripts/dev_server.py

# Terminal 2: the web app on http://localhost:5173/dog-ear-deals/
cd web
corepack pnpm install
corepack pnpm dev
```

The local proxy uses Cloudflare's published Turnstile test keys, so no account is needed. Retailer requests go out
from your machine.

## Checks

```sh
cd web && corepack pnpm lint && corepack pnpm typecheck && corepack pnpm test && corepack pnpm build
cd proxy && uv run pytest -q && uv run ruff check && uv run ruff format --check && uv run mypy dogear_proxy
```

CI runs these on every push and pull request (all but `ruff format --check`), plus a check that the generated
schema and web types are up to date, and Terraform checks.
