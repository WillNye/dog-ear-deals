#!/usr/bin/env bash
# Builds build/proxy.zip (arm64 deps + dogear_proxy + run.sh) and build/killswitch.zip at the repo root.
set -euo pipefail

PROXY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$PROXY_DIR/.." && pwd)"
BUILD="$ROOT/build"

rm -rf "$BUILD/proxy" "$BUILD/killswitch" "$BUILD/proxy.zip" "$BUILD/killswitch.zip"
mkdir -p "$BUILD/proxy" "$BUILD/killswitch"

cd "$PROXY_DIR"
uv export --frozen --no-dev --no-hashes --no-emit-project \
  | uv pip install -r - --target "$BUILD/proxy" \
      --python-platform aarch64-manylinux_2_28 --python-version 3.13 --only-binary :all:

cp -R dogear_proxy "$BUILD/proxy/dogear_proxy"
# The fixture recorder's sanitizer is test code: the app never imports it (tests/test_lambda_imports.py).
rm -rf "$BUILD/proxy/dogear_proxy/testing"
cp run.sh "$BUILD/proxy/run.sh"
chmod 755 "$BUILD/proxy/run.sh"
cp -R dogear_killswitch "$BUILD/killswitch/dogear_killswitch"

# Strip bytecode caches so zips are smaller and reproducible.
find "$BUILD/proxy" "$BUILD/killswitch" -name __pycache__ -type d -prune -exec rm -rf {} +
find "$BUILD/proxy" "$BUILD/killswitch" -name '*.pyc' -delete

(cd "$BUILD/proxy" && zip -X -r -q "$BUILD/proxy.zip" . -x '*/__pycache__/*' '*.pyc' '*/tests/*')
(cd "$BUILD/killswitch" && zip -X -r -q "$BUILD/killswitch.zip" . -x '*/__pycache__/*' '*.pyc')

# Sanity checks.
[ "$(unzip -l "$BUILD/proxy.zip" | grep -c 'run.sh')" = "1" ] || { echo "run.sh missing from proxy.zip" >&2; exit 1; }
[ "$(unzip -l "$BUILD/proxy.zip" | grep -c 'fastapi/')" -gt 0 ] || { echo "fastapi missing from proxy.zip" >&2; exit 1; }
if unzip -l "$BUILD/proxy.zip" | grep -q 'dogear_proxy/testing/'; then
  echo "test code (dogear_proxy/testing/ in proxy.zip)" >&2; exit 1
fi
if find "$BUILD/proxy" -name '*.so' | grep -E 'x86_64|darwin' >/dev/null; then
  echo "non-arm64 native extension found" >&2; exit 1
fi
find "$BUILD/proxy" -path '*pydantic_core*' -name '*.so' | grep -q aarch64 || { echo "pydantic_core is not aarch64" >&2; exit 1; }
# Import checks: the zipped code must import with runtime deps only (no dev-only type stubs).
# The venv holds native (host) runtime deps, no dev group, and no stubs; aarch64 binaries in the zip cannot run here,
# so for the proxy only the zipped dogear_proxy package is put on the path.
CHECK_DIR="$(mktemp -d)"
trap 'rm -rf "$CHECK_DIR"' EXIT
uv venv -q --python 3.13 "$CHECK_DIR/venv"
(cd "$PROXY_DIR" && uv export --frozen --no-dev --no-hashes --no-emit-project) \
  | uv pip install -q -r - --python "$CHECK_DIR/venv/bin/python"
mkdir -p "$CHECK_DIR/ks" "$CHECK_DIR/px"
unzip -q "$BUILD/killswitch.zip" -d "$CHECK_DIR/ks"
unzip -q "$BUILD/proxy.zip" 'dogear_proxy/*' -d "$CHECK_DIR/px"
"$CHECK_DIR/venv/bin/python" -I -c "import sys; sys.path.insert(0, '$CHECK_DIR/ks'); import dogear_killswitch.handler" \
  || { echo "killswitch.zip does not import with runtime deps only" >&2; exit 1; }
"$CHECK_DIR/venv/bin/python" -I -c "import sys; sys.path.insert(0, '$CHECK_DIR/px'); import dogear_proxy.app" \
  || { echo "proxy.zip does not import with runtime deps only" >&2; exit 1; }
echo "import checks ok"
echo "built: $(ls -l "$BUILD"/proxy.zip "$BUILD"/killswitch.zip | awk '{print $5, $9}')"
# Lambda's limit for a directly uploaded zip is 50 MB (52,428,800 bytes).
echo "proxy.zip headroom: $(( 52428800 - $(wc -c < "$BUILD/proxy.zip") )) bytes under the 50 MB direct-upload limit"
