#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Expo includes targets/_shared in the iPhone app as well as the extensions.
# Compile it independently first so a widget-only type cannot leak into the app.
check_apple_target() {
  local sdk="$1" triple="$2" module="$3"
  shift 3
  xcrun swiftc -swift-version 5 -parse-as-library -typecheck \
    -sdk "$(xcrun --sdk "$sdk" --show-sdk-path)" -target "$triple" \
    -module-name "$module" targets/_shared/*.swift "$@"
  echo "$module Swift sources passed"
}

check_apple_target iphoneos arm64-apple-ios16.4 FourMPadel
check_apple_target iphoneos arm64-apple-ios17.0 FourMWidget -application-extension targets/widget/*.swift
check_apple_target watchos arm64_32-apple-watchos10.0 FourMWatchWidget -application-extension targets/watch-widget/*.swift
check_apple_target watchos arm64_32-apple-watchos10.0 FourMWatch targets/watch/*.swift
