#!/bin/bash
set -euo pipefail
APPLE_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export CLANG_MODULE_CACHE_PATH="$APPLE_ROOT/.build/ModuleCache"
export SWIFTPM_MODULECACHE_OVERRIDE="$APPLE_ROOT/.build/ModuleCache"
swift test --package-path "$APPLE_ROOT" --disable-sandbox --manifest-cache local \
  --cache-path "$APPLE_ROOT/.build/cache" --scratch-path "$APPLE_ROOT/.build" -debug-info-format none
