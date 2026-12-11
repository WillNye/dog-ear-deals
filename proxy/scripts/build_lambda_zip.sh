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
if find "$BUILD/proxy" -name '*.so' | grep -E 'x86_64|darwin' >/dev/null; then
  echo "non-arm64 native extension found" >&2; exit 1
fi
find "$BUILD/proxy" -path '*pydantic_core*' -name '*.so' | grep -q aarch64 || { echo "pydantic_core is not aarch64" >&2; exit 1; }
echo "built: $(ls -l "$BUILD"/proxy.zip "$BUILD"/killswitch.zip | awk '{print $5, $9}')"
