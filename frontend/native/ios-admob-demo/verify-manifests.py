"""Report the demo archive's actual app and Google privacy manifests."""
import plistlib
import sys
from pathlib import Path


plist = Path(sys.argv[1])
with plist.open('rb') as file:
    info = plistlib.load(file)
assert info.get('GADApplicationIdentifier') == 'ca-app-pub-3940256099942544~1458002511'
assert info.get('NSUserTrackingUsageDescription'), 'The demo requires the iOS ATT purpose string'

with plist.with_name('PrivacyInfo.xcprivacy').open('rb') as file:
    app = plistlib.load(file)
assert app.get('NSPrivacyAccessedAPITypes'), 'Missing app privacy manifest entries'

names = ('GoogleMobileAds', 'UserMessagingPlatform')
manifests = {name: [] for name in names}
for path in sorted(plist.parent.rglob('PrivacyInfo.xcprivacy')):
    relative = str(path.relative_to(plist.parent))
    for name in names:
        if name in relative:
            manifests[name].append(path)
    with path.open('rb') as file:
        sdk = plistlib.load(file)
    if any(name in relative for name in names):
        print(f'{relative}: tracking={sdk.get("NSPrivacyTracking")}, '
              f'domains={sdk.get("NSPrivacyTrackingDomains", [])}')
        for row in sdk.get('NSPrivacyCollectedDataTypes', []):
            print(f'  {row["NSPrivacyCollectedDataType"]}: '
                  f'linked={row["NSPrivacyCollectedDataTypeLinked"]}, '
                  f'tracking={row["NSPrivacyCollectedDataTypeTracking"]}, '
                  f'purposes={row["NSPrivacyCollectedDataTypePurposes"]}')
for name, paths in manifests.items():
    assert paths, f'Missing bundled {name} privacy manifest'
