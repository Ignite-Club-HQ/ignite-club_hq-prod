import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import admob_store
from xml.etree import ElementTree as XML
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('privacy', ROOT / 'scripts/configure-android-admob-privacy.py')
PRIVACY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PRIVACY)


class AndroidAdMobPrivacyTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.frontend = Path(temporary.name)
        self.app = self.frontend / 'android/app/src/main'
        (self.app / 'assets').mkdir(parents=True)
        self.config = self.app / 'assets/capacitor.config.json'
        self.config.write_text('{}')
        self.manifest = self.app / 'AndroidManifest.xml'
        self.manifest.write_text(f'<manifest xmlns:android="{PRIVACY.ANDROID}">'
                                 '<uses-permission android:name="android.permission.INTERNET"/>'
                                 '<application/></manifest>')

    def test_manifest_removals_apply_even_without_ads(self):
        PRIVACY.configure(self.frontend)
        PRIVACY.configure(self.frontend)
        tree = XML.parse(self.manifest)
        entries = tree.findall('uses-permission') + tree.findall('uses-permission-sdk-23')
        removals = [item for item in entries if item.get(f'{{{PRIVACY.TOOLS}}}node') == 'remove']
        self.assertEqual(len(removals), 2 * len(PRIVACY.PERMISSIONS))
        self.assertEqual({item.get(PRIVACY.NAME) for item in removals}, set(PRIVACY.PERMISSIONS))
        self.assertIn('android.permission.INTERNET', {item.get(PRIVACY.NAME) for item in entries})

    def test_pinned_plugin_forces_non_personalised_ads_and_waits_for_privacy(self):
        self.config.write_text(json.dumps({'plugins': {'IgniteAdMobBuild': {'androidAppId': 'fixture'}}}))
        source = ROOT / 'frontend' / PRIVACY.SDK
        sdk = self.frontend / PRIVACY.SDK
        for file in ('build.gradle', PRIVACY.JAVA / 'AdMob.java', PRIVACY.JAVA / 'helpers/RequestHelper.java'):
            destination = sdk / file
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / file, destination)
        PRIVACY.configure(self.frontend)
        bridge_path = sdk / PRIVACY.JAVA / 'AdMob.java'
        bridge = bridge_path.read_text()
        PRIVACY.configure(self.frontend)
        self.assertEqual(bridge, bridge_path.read_text())
        self.assertIn("playServicesAdsVersion = '25.4.0'", (sdk / 'build.gradle').read_text())
        self.assertIn('SDK_INT < 33', bridge)
        self.assertIn('if (!MobileAds.putPublisherFirstPartyIdEnabled(false))', bridge)
        self.assertIn('.setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_G)', bridge)
        self.assertNotIn('MAX_AD_CONTENT_RATING_MA', bridge)
        provider = XML.parse(self.manifest).find('application/provider')
        self.assertEqual(provider.get(PRIVACY.NAME), PRIVACY.INIT_PROVIDER)
        self.assertEqual(provider.get(f'{{{PRIVACY.TOOLS}}}node'), 'remove')
        self.assertIn('PublisherPrivacyPersonalizationState.DISABLED', bridge)
        self.assertLess(bridge.index('disableMediationAdapterInitialization'), bridge.index('MobileAds.initialize'))
        self.assertLess(bridge.index('MobileAds.initialize'), bridge.index('putPublisherFirstPartyIdEnabled(false)'))
        self.assertLess(bridge.index('putPublisherFirstPartyIdEnabled(false)'), bridge.index('igniteAdPrivacyReady = true'))
        self.assertIn('if (!igniteAdPrivacyReady || !consentAllowsAds())', bridge)
        self.assertNotIn('@PluginMethod\n    public void loadAppOpen', bridge)
        requests = (sdk / PRIVACY.JAVA / 'helpers/RequestHelper.java').read_text()
        self.assertIn('extras.putString("npa", "1");', requests)
        self.assertNotIn('if (adOptions.npa)', requests)

    def test_store_matches_app_id_plugin_and_units_in_the_aab(self):
        config = {'platform': 'android', 'chatThreadMode': 'independent',
                  'appId': 'ca-app-pub-1111111111111111~2222222222',
                  'adUnits': {'home': 'ca-app-pub-1111111111111111/3333333333'}}
        tree = XML.parse(self.manifest)
        XML.SubElement(tree.find('application'), 'meta-data', {
            PRIVACY.NAME: PRIVACY.ADS_APP_ID, PRIVACY.VALUE: config['appId']})
        tree.write(self.manifest)
        bundle = self.frontend / 'app.aab'

        def write_bundle(plugins, app_id, units):
            with ZipFile(bundle, 'w') as archive:
                archive.writestr('base/manifest/AndroidManifest.xml', app_id)
                archive.writestr('base/assets/capacitor.plugins.json', json.dumps(plugins))
                archive.writestr('base/assets/public/assets/app.js', json.dumps(units))

        plugins = [{'pkg': '@capacitor-community/admob'}]
        write_bundle([], config['appId'], config['adUnits'])
        with self.assertRaisesRegex(ValueError, 'Missing Android AdMob plugin'):
            admob_store.verify_android_configuration(self.manifest, bundle, config)
        write_bundle(plugins, 'wrong', config['adUnits'])
        with self.assertRaisesRegex(ValueError, 'Missing configured AdMob app ID'):
            admob_store.verify_android_configuration(self.manifest, bundle, config)
        write_bundle(plugins, config['appId'], {})
        with self.assertRaisesRegex(ValueError, 'missing configured'):
            admob_store.verify_android_configuration(self.manifest, bundle, config)
        write_bundle(plugins, config['appId'], config['adUnits'])
        admob_store.verify_android_configuration(self.manifest, bundle, config)

    def test_packaged_manifest_and_bundle_reject_advertising_permissions(self):
        PRIVACY.configure(self.frontend)
        tree = XML.parse(self.manifest)
        root = tree.getroot()
        for item in list(root):
            if item.get(f'{{{PRIVACY.TOOLS}}}node') == 'remove':
                root.remove(item)
        application = root.find('application')
        application.remove(application.find('provider'))
        XML.SubElement(root, 'uses-sdk', {f'{{{PRIVACY.ANDROID}}}targetSdkVersion': '36'})
        XML.SubElement(application, 'meta-data', {PRIVACY.NAME: PRIVACY.ADS_APP_ID, PRIVACY.VALUE: 'fixture'})
        XML.SubElement(application, 'meta-data', {PRIVACY.NAME: PRIVACY.DELAY_MEASUREMENT, PRIVACY.VALUE: 'true'})
        tree.write(self.manifest)
        bundle = self.frontend / 'app.aab'
        with ZipFile(bundle, 'w') as archive:
            archive.writestr('base/manifest/AndroidManifest.xml', b'protobuf fixture')
        PRIVACY.verify(self.manifest, bundle)
        with self.assertRaisesRegex(ValueError, 'AdMob off'):
            PRIVACY.verify(self.manifest, bundle, expect_off=True)
        application.append(XML.Element('provider', {PRIVACY.NAME: PRIVACY.INIT_PROVIDER}))
        tree.write(self.manifest)
        with self.assertRaisesRegex(ValueError, 'auto-starts'):
            PRIVACY.verify(self.manifest)
        application.remove(application.find('provider'))
        tree.write(self.manifest)
        with ZipFile(bundle, 'a') as archive:
            archive.writestr('feature/manifest/AndroidManifest.xml', PRIVACY.AD_ID.encode())
        with self.assertRaisesRegex(ValueError, 'Unexpected advertising permission'):
            PRIVACY.verify(self.manifest, bundle)
        with self.assertRaisesRegex(ValueError, 'AdMob off'):
            PRIVACY.verify(self.manifest, bundle, expect_off=True)
        XML.SubElement(root, 'uses-permission', {PRIVACY.NAME: PRIVACY.AD_ID})
        tree.write(self.manifest)
        with self.assertRaisesRegex(ValueError, 'still grants'):
            PRIVACY.verify(self.manifest)


if __name__ == '__main__':
    unittest.main()
