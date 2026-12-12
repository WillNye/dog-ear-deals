#!/usr/bin/env bash
# Local check that NDJSON streams through the Lambda Web Adapter without buffering. No AWS account, no deploy.
#
# Builds build/proxy.zip and runs it in the AWS Lambda Python 3.13 arm64 base image under the Runtime Interface
# Emulator, with the Lambda Web Adapter (LWA_VERSION; keep it in step with the layer in
# infra/stacks/proxy/variables.tf), the layer's exec wrapper and the deployed env (response_stream, port 8080,
# /healthz). Only the SSM client is faked (local_entry.py). The emulator buffers the response for its own caller,
# so a TCP tap between the adapter and the Runtime API (tcp_tap.py) logs when each chunk leaves the function; the
# check passes when each system.ping item leaves in its own chunk, about the ping delay apart.
# Not covered: the Function URL and CloudFront legs, which need a deploy.
#
# Usage: proxy/scripts/lwa_local/check_streaming.sh   (needs Docker and uv; arm64 host or emulation)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROXY_DIR="$(cd "$HERE/../.." && pwd)"
ROOT="$(cd "$PROXY_DIR/.." && pwd)"
LWA_VERSION="${LWA_VERSION:-0.9.1}"
PORT="${PORT:-9000}"
IMAGE=dogear-lwa-local
NAME=dogear-lwa-check

CONTEXT="$(mktemp -d)"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$CONTEXT"
}
trap cleanup EXIT

bash "$PROXY_DIR/scripts/build_lambda_zip.sh"
mkdir "$CONTEXT/task"
unzip -q "$ROOT/build/proxy.zip" -d "$CONTEXT/task"
cp "$HERE/local_entry.py" "$HERE/local_run.sh" "$CONTEXT/task/"
cp "$HERE/Dockerfile" "$HERE/bootstrap" "$HERE/adapter-wrapper" "$HERE/tcp_tap.py" "$CONTEXT/"

docker build -q --build-arg "LWA_VERSION=$LWA_VERSION" -t "$IMAGE" "$CONTEXT" >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:9000" "$IMAGE" >/dev/null

cd "$PROXY_DIR"
uv run python scripts/lwa_local/invoke.py invoke "http://127.0.0.1:$PORT"
sleep 1
docker logs "$NAME" 2>&1 | grep '^\[tap' >"$CONTEXT/tap.log" || true
cat "$CONTEXT/tap.log"
uv run python scripts/lwa_local/invoke.py verify "$CONTEXT/tap.log"
