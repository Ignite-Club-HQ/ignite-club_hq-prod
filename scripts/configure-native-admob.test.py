import contextlib
import importlib.util
import io
import json
from pathlib import Path
import os
import plistlib
import shutil
import tempfile
import unittest
from unittest.mock import patch
import admob_store


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('admob_config', ROOT / 'scripts/configure-native-admob.py')
CONFIG = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIG)
BRIDGE = Path('node_modules/@capacitor-community/admob/ios/Sources/AdMobPlugin/AdMobPlugin.swift')


class IOSAdMobPrivacyTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.frontend = Path(directory.name)
        self.app = self.frontend / 'ios/App/App'
        self.app.mkdir(parents=True)
        self.plist = self.app / 'Info.plist'
        self.plist.write_bytes(plistlib.dumps({'CFBundleIdentifier': 'fixture.app'}))
        shutil.copyfile(ROOT / 'frontend/native/PrivacyInfo.xcprivacy', self.app / 'PrivacyInfo.xcprivacy')
        package = self.app.parent / 'CapApp-SPM/Package.swift'
        package.parent.mkdir()
        package.write_text('CapacitorCommunityAdmob')
        config = {'plugins': {'IgniteAdMobBuild': {'iosAppId': 'ca-app-pub-1111111111111111~2222222222'}}}
        (self.app / 'capacitor.config.json').write_text(json.dumps(config))
        self.bridge = self.frontend / BRIDGE
        self.bridge.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / 'frontend' / BRIDGE, self.bridge)

    def test_native_privacy_controls_on_the_pinned_plugin(self):
        CONFIG.configure(self.frontend, 'ios')
        source = self.bridge.read_text()
        CONFIG.configure(self.frontend, 'ios')
        self.assertEqual(self.bridge.read_text(), source)
        self.assertEqual(source.count('ATTrackingManager.requestTrackingAuthorization'), 1)
        self.assertIn('ATTrackingManager.trackingAuthorizationStatus == .notDetermined', source)
        self.assertIn('UIApplication.shared.applicationState == .active', source)
        self.assertNotIn('ASIdentifierManager', source)
        self.assertIn('configuration.maxAdContentRating = GADMaxAdContentRating.general', source)
        self.assertNotIn('GADMaxAdContentRating.matureAudience', source)
        self.assertEqual(source.count('guard ConsentInformation.shared.canRequestAds'), 4)
        for method in ('requestConsentInfo', 'showConsentForm', 'showPrivacyOptionsForm', 'initialize',
                       'startNativeAdFeed', 'loadNativeAd', 'updateNativeAdPlacements'):
            body = source.split(f'@objc func {method}(', 1)[1].split('\n    }', 1)[0]
            self.assertIn('guard self.allowsIgniteAdRequest(call) else { return }', body, method)
            if 'ConsentInformation.shared.canRequestAds' in body:
                self.assertLess(body.index('allowsIgniteAdRequest'), body.index('ConsentInformation'))
        self.assertNotIn('name: "loadAppOpen"', source)
        self.assertIn('ATTrackingManager.trackingAuthorizationStatus == .authorized', source)
        self.assertIn('configuration.setPublisherFirstPartyIDEnabled(false)', source)
        self.assertIn('configuration.publisherPrivacyPersonalizationState = .disabled', source)
        self.assertIn('extras.additionalParameters = ["npa": "1"]', source)
        self.assertLess(source.index('MobileAds.shared.disableMediationInitialization()'),
                        source.index('MobileAds.shared.start'))
        self.assertIn('self.configureIgniteAdPrivacy()\n            self.consentExecutor.requestConsentInfo', source)
        self.assertEqual(plistlib.loads(self.plist.read_bytes())['NSUserTrackingUsageDescription'], CONFIG.ATT_PURPOSE)

    def test_archive_flags_vendor_manifest_without_rewriting_it(self):
        CONFIG.configure(self.frontend, 'ios')
        manifest = self.app / 'GoogleMobileAds.framework/PrivacyInfo.xcprivacy'
        manifest.parent.mkdir()
        original = plistlib.dumps({'NSPrivacyCollectedDataTypes': [
            {'NSPrivacyCollectedDataType': 'NSPrivacyCollectedDataTypeDeviceID',
             'NSPrivacyCollectedDataTypeTracking': True}
        ]}, fmt=plistlib.FMT_BINARY)
        manifest.write_bytes(original)
        with contextlib.redirect_stdout(io.StringIO()) as report:
            CONFIG.verify_ios_archive(self.plist)
        self.assertIn('NSPrivacyCollectedDataTypeDeviceID', report.getvalue())
        self.assertEqual(manifest.read_bytes(), original)
        info = plistlib.loads(self.plist.read_bytes())
        del info['FIREBASE_ANALYTICS_COLLECTION_DEACTIVATED']
        self.plist.write_bytes(plistlib.dumps(info))
        with self.assertRaisesRegex(ValueError, 'measurement restrictions'):
            CONFIG.verify_ios_archive(self.plist)

    def test_store_checks_the_app_manifest_and_bundled_units(self):
        CONFIG.configure(self.frontend, 'ios')
        unit = 'ca-app-pub-1111111111111111/3333333333'
        with patch.dict(os.environ, {
            'PATH': os.environ['PATH'],
            'IGNITE_ADMOB_IOS_MODE': 'live',
            'IGNITE_ADMOB_IOS_APP_ID': 'ca-app-pub-1111111111111111~2222222222',
            'IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID': unit,
        }, clear=True):
            config = admob_store.store_config('ios')
        with self.assertRaisesRegex(ValueError, 'privacy manifest'):
            admob_store.verify_ios_configuration(self.plist, config)
        manifest = self.app / 'GoogleMobileAdsResources.bundle/PrivacyInfo.xcprivacy'
        manifest.parent.mkdir()
        manifest.write_bytes(plistlib.dumps({}))
        with self.assertRaisesRegex(ValueError, 'missing configured'):
            admob_store.verify_ios_configuration(self.plist, config)
        (self.app / 'public').mkdir()
        chunk = self.app / 'public/app.js'
        chunk.write_text(json.dumps({'events': unit}))
        with self.assertRaisesRegex(ValueError, 'missing configured'):
            admob_store.verify_ios_configuration(self.plist, config)
        chunk.write_text('const adUnits={home:"' + unit + '"};')
        admob_store.verify_ios_configuration(self.plist, config)
        with self.assertRaisesRegex(ValueError, 'app ID differs'):
            admob_store.verify_ios_configuration(self.plist, {**config, 'appId': 'wrong'})

    def test_store_rejects_demo_and_preserves_explicit_off(self):
        for platform in ['ios', 'android']:
            key = f'IGNITE_ADMOB_{platform.upper()}_MODE'
            with patch.dict(os.environ, {'PATH': os.environ['PATH'], key: 'test'}, clear=True):
                with self.assertRaisesRegex(ValueError, 'debug builds'):
                    admob_store.store_config(platform)
            with patch.dict(os.environ, {'PATH': os.environ['PATH'], key: 'off'}, clear=True):
                self.assertIsNone(admob_store.store_config(platform))

    def test_explicit_off_archive_must_exclude_ads(self):
        CONFIG.configure(self.frontend, 'ios')
        with self.assertRaisesRegex(ValueError, 'AdMob off'):
            CONFIG.verify_ios_archive(self.plist, expect_off=True)
        (self.app.parent / 'CapApp-SPM/Package.swift').write_text('Capacitor')
        (self.app / 'capacitor.config.json').write_text('{}')
        CONFIG.configure(self.frontend, 'ios')
        self.assertNotIn('NSUserTrackingUsageDescription', plistlib.loads(self.plist.read_bytes()))
        CONFIG.verify_ios_archive(self.plist, expect_off=True)

    def test_refuses_an_unexpected_att_prompt_description(self):
        self.plist.write_bytes(plistlib.dumps({'NSUserTrackingUsageDescription': 'fixture'}))
        with self.assertRaisesRegex(ValueError, 'ATT purpose'):
            CONFIG.configure(self.frontend, 'ios')

    def test_admob_archive_requires_the_reviewed_att_purpose(self):
        CONFIG.configure(self.frontend, 'ios')
        info = plistlib.loads(self.plist.read_bytes())
        del info['NSUserTrackingUsageDescription']
        self.plist.write_bytes(plistlib.dumps(info))
        with self.assertRaisesRegex(ValueError, 'ATT purpose'):
            CONFIG.verify_ios_archive(self.plist)


if __name__ == '__main__':
    unittest.main()
