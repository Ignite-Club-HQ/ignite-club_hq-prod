#!/usr/bin/env bash
set -euo pipefail
adb() { "$ANDROID_HOME/platform-tools/adb" "$@"; }
adb -s emulator-5554 shell input keyevent 82
adb -s emulator-5554 shell svc power stayon true
adb -s emulator-5554 shell dumpsys webviewupdate | grep -m1 'Current WebView package' || true
adb -s emulator-5554 shell dumpsys package com.google.android.gms | grep -m1 'versionName=' || true
adb -s emulator-5554 install frontend/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 logcat -c
adb -s emulator-5554 shell am start -W -n app.lovable.igniteteamhub/.MainActivity
events="$RUNNER_TEMP/ignite-demo-events.txt"
for ((attempt=0; attempt<36; attempt++)); do
  adb -s emulator-5554 logcat -d -s Capacitor/Console:I \
    | grep -oE 'IGNITE_ANDROID_DEMO \{[^}]+\}' > "$events" || true
  if grep -qE '"event":"(done|fixture-error|invalid-demo-configuration)"' "$events"; then break; fi
  sleep 4
done
adb -s emulator-5554 logcat -d -s Ads:V chromium:W \
  | python3 -c 'import re,sys; markers = ("JavaScriptEngine", "net::ERR_", "SSL handshake", "Dynamite", "Missing application ID", "privilege", "network error", "Failed to load ad response", "Ad failed to load"); patterns = {marker for line in sys.stdin for marker in markers if marker.lower() in line.lower()}; print("SDK diagnostic markers:", ", ".join(sorted(patterns)) or "none")'
python3 - "$events" <<'PY'
import json
import pathlib
import sys

prefix = 'IGNITE_ANDROID_DEMO '
events = [json.loads(line.removeprefix(prefix)) for line in pathlib.Path(sys.argv[1]).read_text().splitlines()]
print(json.dumps(events, indent=2))
negative = ('unknown-age', 'minor', 'paid', 'outside-au', 'emergency-stop')
cases = {event['name']: event['bridgeCalls'] for event in events if event['event'] == 'case'}
assert all(cases.get(name) == 0 for name in negative), 'Ineligible and stopped cases must make zero consent or ad calls'
assert any(e['event'] == 'bridge-resolved' and e.get('phase') == 'adult-au-free' and e.get('method') == 'requestConsentInfo' for e in events), 'Consent request must complete via the native Google bridge'
assert any(e['event'] == 'native-demo-loaded' and e.get('phase') == 'adult-au-free' for e in events), 'An eligible Australian Free placement must load a Google demo ad'
assert any(e['event'] == 'done' for e in events), 'Fixture must complete'
print('PASS: Google consent completed, demo native ad loaded, and blocked cases made no SDK calls.')
PY
