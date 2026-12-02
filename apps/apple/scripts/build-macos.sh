#!/bin/bash
set -euo pipefail
APPLE_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APPLE_ROOT"
export CLANG_MODULE_CACHE_PATH="$APPLE_ROOT/.build/ModuleCache"
export SWIFTPM_MODULECACHE_OVERRIDE="$APPLE_ROOT/.build/ModuleCache"
# Host tooling exception: Swift/AppKit/WebKit builds require macOS, not Linux containers.
swift build --disable-sandbox --manifest-cache local --cache-path "$APPLE_ROOT/.build/cache" -debug-info-format none --configuration release --scratch-path "$APPLE_ROOT/.build"
BIN_PATH="$(swift build --disable-sandbox --manifest-cache local --cache-path "$APPLE_ROOT/.build/cache" -debug-info-format none --configuration release --scratch-path "$APPLE_ROOT/.build" --show-bin-path)"
APP_PATH="$APPLE_ROOT/dist/CollectZ.app"
mkdir -p "$APP_PATH/Contents/MacOS" "$APP_PATH/Contents/Resources"
cp "$BIN_PATH/CollectZMac" "$APP_PATH/Contents/MacOS/CollectZMac"
cp Resources/Info.plist "$APP_PATH/Contents/Info.plist"
sips -s format icns "$APPLE_ROOT/../../frontend/public/icons/collectz-512.png" --out "$APP_PATH/Contents/Resources/CollectZ.icns" >/dev/null
# Local development signature only. Public distribution requires Developer ID + notarization.
codesign --force --sign - "$APP_PATH"
codesign --verify --strict "$APP_PATH"
printf 'Built %s\n' "$APP_PATH"
