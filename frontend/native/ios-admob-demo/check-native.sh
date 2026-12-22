#!/usr/bin/env bash
set -euo pipefail

device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
groups = json.load(sys.stdin)["devices"]
versions = sorted((key for key in groups if ".iOS-" in key),
                  key=lambda key: tuple(map(int, key.split(".iOS-")[1].split("-"))), reverse=True)
print(next(device["udid"] for version in versions for device in groups[version]
           if device["name"].startswith("iPhone") and device["isAvailable"]))
')
trap 'xcrun simctl shutdown "$device" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$device" || xcrun simctl list devices booted | grep -F "$device"
build_flags=(
  -project frontend/ios/App/App.xcodeproj -scheme AdMobDemo -configuration Debug
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$RUNNER_TEMP/ignite-privacy-simulator"
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
)
xcodebuild build-for-testing "${build_flags[@]}"
xcrun simctl bootstatus "$device" -b
xcrun simctl privacy "$device" reset all
xcodebuild test-without-building "${build_flags[@]}"
