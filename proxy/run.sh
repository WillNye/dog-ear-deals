#!/bin/sh
# Lambda Web Adapter entry point. The access log stays off: the proxy never logs requests.
set -eu
exec python3 -m uvicorn --factory dogear_proxy.app:build_lambda_app --host 0.0.0.0 --port 8080 --no-access-log
