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
bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$DEMO_APP/Info.plist")
events="$RUNNER_TEMP/ios-demo-console.txt"
trap 'xcrun simctl shutdown "$device" >/dev/null 2>&1 || true' EXIT
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$DEMO_APP"
xcrun simctl launch --terminate-running-process --console-pty "$device" "$bundle" > "$events" 2>&1 &
for ((attempt=0; attempt<42; attempt++)); do
  if grep -qE 'IGNITE_IOS_DEMO .*"event":"(done|fixture-error|invalid-demo-configuration|inactive)"' "$events"; then break; fi
  sleep 4
done

python3 - "$events" <<'PY'
import json
import pathlib
import re
import sys

console = pathlib.Path(sys.argv[1]).read_text(errors='replace')
events = [json.loads(match) for match in re.findall(r'IGNITE_IOS_DEMO (\{[^}\n]+\})', console)]
print(json.dumps(events, indent=2))
if not events:
    markers = ('Failed to launch', 'Unable to boot', 'Loading app at', 'WebView loaded')
    print('Simulator diagnostics:', [marker for marker in markers if marker in console])
negative = ('unknown-age', 'minor', 'paid', 'outside-au', 'legacy-email', 'android-only', 'emergency-stop')
cases = {event['name']: event['bridgeCalls'] for event in events if event['event'] == 'case'}
assert all(cases.get(name) == 0 for name in negative), 'Blocked cases must make zero consent or ad SDK calls'
adult = [event for event in events if event.get('phase') == 'adult-au-free']
assert any(event['event'] == 'bridge-resolved' and event.get('method') == 'requestConsentInfo' for event in adult), 'Google consent did not complete'
assert any(event['event'] == 'native-demo-loaded' for event in adult), 'Google did not load a native demo ad'
assert any(event['event'] == 'done' and event['demoLoaded'] for event in events), 'Fixture did not complete successfully'
print('PASS: iPhone Google consent, native demo delivery and blocked cases.')
PY
