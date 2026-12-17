"""Apply Android AdMob privacy controls and check the packaged release manifest."""

import argparse
import json
from pathlib import Path
import re
from xml.etree import ElementTree as XML
from zipfile import ZipFile

ANDROID = 'http://schemas.android.com/apk/res/android'
TOOLS = 'http://schemas.android.com/tools'
NAME = f'{{{ANDROID}}}name'
VALUE = f'{{{ANDROID}}}value'
REMOVE = {f'{{{TOOLS}}}node': 'remove'}
INIT_PROVIDER = 'com.google.android.gms.ads.MobileAdsInitProvider'
SDK = Path('node_modules/@capacitor-community/admob/android')
JAVA = Path('src/main/java/com/getcapacitor/community/admob')
AD_ID = 'com.google.android.gms.permission.AD_ID'
AD_SERVICES = 'android.permission.ACCESS_ADSERVICES_'
PERMISSIONS = (AD_ID, *(AD_SERVICES + suffix for suffix in (
    'AD_ID', 'ATTRIBUTION', 'TOPICS', 'CUSTOM_AUDIENCE', 'PROTECTED_SIGNALS',
)))
ANALYTICS_DISABLED = 'firebase_analytics_collection_deactivated'
DELAY_MEASUREMENT = 'com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT'
ADS_APP_ID = 'com.google.android.gms.ads.APPLICATION_ID'


def configure_sdk(root):
    gradle = root / 'build.gradle'
    gradle_source = gradle.read_text()
    original_version = "playServicesAdsVersion = project.hasProperty('playServicesAdsVersion') ? rootProject.ext.playServicesAdsVersion : '25.4.+'"
    audited_version = "playServicesAdsVersion = '25.4.0'"
    if audited_version not in gradle_source:
        if gradle_source.count(original_version) != 1:
            raise ValueError('Review the Android Ads dependency before changing its audited version')
        gradle_source = gradle_source.replace(original_version, audited_version)

    bridge = root / JAVA / 'AdMob.java'
    helper = root / JAVA / 'helpers/RequestHelper.java'
    source = bridge.read_text()
    requests = helper.read_text()

    def replace(old, new):
        nonlocal source
        if source.count(old) != 1:
            raise ValueError('Unexpected Android AdMob bridge. Review privacy controls for this plugin version.')
        source = source.replace(old, new, 1)

    if 'private volatile boolean igniteAdPrivacyReady;' not in source:
        original_npa = '''        // TODO: Allow more key/value extras?
        if (adOptions.npa) {
            Bundle extras = new Bundle();
            extras.putString("npa", "1");
            adRequestBuilder.addNetworkExtrasBundle(AdMobAdapter.class, extras);
        }'''
        forced_npa = '''        Bundle extras = new Bundle();
        extras.putString("npa", "1");
        adRequestBuilder.addNetworkExtrasBundle(AdMobAdapter.class, extras);'''
        if requests.count(original_npa) != 1:
            raise ValueError('Unexpected Android native ad request helper')
        requests = requests.replace(original_npa, forced_npa, 1)

        exposed = {
            'initialize', 'requestConsentInfo', 'showConsentForm', 'showPrivacyOptionsForm',
            'startNativeAdFeed', 'destroyNativeAdFeed', 'loadNativeAd', 'updateNativeAdPlacements',
            'removeNativeAd', 'captureNativeAdSnapshot', 'prepareNativeAdSnapshot',
        }
        annotation = r'    @PluginMethod\n(?=    public void (\w+)\()'
        if not exposed <= set(re.findall(annotation, source)):
            raise ValueError('Unexpected set of Android AdMob bridge methods')
        source = re.sub(annotation, lambda match: match[0] if match[1] in exposed else '', source)
        replace('    private boolean nativeAdPlacementChannelRegistered;', '''    private boolean nativeAdPlacementChannelRegistered;
    private volatile boolean igniteAdPrivacyReady;

    private boolean allowAdsOnDevice(final PluginCall call) {
        if (android.os.Build.VERSION.SDK_INT < 33) {
            call.reject("AdMob requires Android 13 or later in this app");
            return false;
        }
        return true;
    }

    private boolean consentAllowsAds() {
        return com.google.android.ump.UserMessagingPlatform.getConsentInformation(getContext()).canRequestAds();
    }''')
        for name in ('initialize', 'requestConsentInfo', 'showConsentForm', 'showPrivacyOptionsForm', 'loadNativeAd'):
            opening = f'    public void {name}(final PluginCall call) {{'
            replace(opening, opening + '\n        if (!allowAdsOnDevice(call)) return;')
        replace('''            try {
                MobileAds.initialize(''', '''            try {
                if (!consentAllowsAds()) {
                    call.reject("Google consent does not allow ad requests");
                    return;
                }
                MobileAds.disableMediationAdapterInitialization(getContext());
                MobileAds.initialize(''')
        replace("""                                bannerExecutor.awaitViewGroup((found) -> {""",
                """                                // True means the opt-out was persisted successfully.
                                if (!MobileAds.putPublisherFirstPartyIdEnabled(false)) {
                                    call.reject("Publisher first-party ID could not be disabled");
                                    return;
                                }
                                bannerExecutor.awaitViewGroup((found) -> {""")
        replace("                                        call.resolve();",
                "                                        igniteAdPrivacyReady = true;\n                                        call.resolve();")
        replace('''        nativeAdExecutor.load(call);''', '''        if (!igniteAdPrivacyReady || !consentAllowsAds()) {
            call.reject("AdMob privacy configuration is unavailable");
            return;
        }
        nativeAdExecutor.load(call);''')
        # No JS overrides, test-device IDs, or fall-through after a builder error.
        start = source.index('    private void setRequestConfiguration(')
        end = source.index('\n    }', start)
        source = source[:start] + '''    private void setRequestConfiguration(final PluginCall call) {
        MobileAds.setRequestConfiguration(new RequestConfiguration.Builder()
            .setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_G)
            .setPublisherPrivacyPersonalizationState(RequestConfiguration.PublisherPrivacyPersonalizationState.DISABLED)
            .build());''' + source[end:]
    if '.setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_G)' not in source:
        raise ValueError('Stale Android ad bridge. Restore the pinned dependency before syncing.')
    gradle.write_text(gradle_source)
    bridge.write_text(source)
    helper.write_text(requests)


def configure(frontend):
    app = frontend / 'android/app/src/main'
    XML.register_namespace('android', ANDROID)
    XML.register_namespace('tools', TOOLS)
    manifest = app / 'AndroidManifest.xml'
    tree = XML.parse(manifest, parser=XML.XMLParser(target=XML.TreeBuilder(insert_comments=True)))
    root = tree.getroot()
    for item in list(root):
        if item.tag in ('uses-permission', 'uses-permission-sdk-23') and item.get(NAME) in PERMISSIONS:
            root.remove(item)
    for permission in PERMISSIONS:
        for tag in ('uses-permission', 'uses-permission-sdk-23'):
            root.insert(0, XML.Element(tag, {NAME: permission, **REMOVE}))

    application = root.find('application')
    if application is None:
        raise ValueError('Missing Android application manifest')
    # Providers execute before the WebView can check the signed-in user's age.
    for item in application.findall('provider'):
        if item.get(NAME) == INIT_PROVIDER:
            application.remove(item)
    XML.SubElement(application, 'provider', {NAME: INIT_PROVIDER, **REMOVE})
    for item in application.findall('meta-data'):
        if item.get(NAME) == ANALYTICS_DISABLED:
            application.remove(item)
    XML.SubElement(application, 'meta-data', {NAME: ANALYTICS_DISABLED, VALUE: 'true'})

    native_config = json.loads((app / 'assets/capacitor.config.json').read_text())
    if native_config.get('plugins', {}).get('IgniteAdMobBuild', {}).get('androidAppId'):
        configure_sdk(frontend / SDK)
    tree.write(manifest, encoding='unicode')


def verify(manifest, bundle=None, expect_off=False):
    root = XML.parse(manifest).getroot()
    for item in root:
        permission = item.get(NAME, '')
        if item.tag.startswith('uses-permission') and (permission == AD_ID or permission.startswith(AD_SERVICES)):
            raise ValueError(f'Packaged Android manifest still grants {permission}')
    app = root.find('application')
    if app is None:
        raise ValueError('Missing packaged Android application manifest')
    if any(item.get(NAME) == INIT_PROVIDER for item in app.findall('provider')):
        raise ValueError('Packaged Android manifest auto-starts the ads provider')
    metadata = {item.get(NAME): item.get(VALUE) for item in app.findall('meta-data')}
    if metadata.get(ANALYTICS_DISABLED) != 'true':
        raise ValueError('Packaged Android manifest is missing the Firebase Analytics opt-out')
    if expect_off and ADS_APP_ID in metadata:
        raise ValueError('AdMob off forbids an AdMob app ID')
    if metadata.get(ADS_APP_ID):
        if metadata.get(DELAY_MEASUREMENT) != 'true':
            raise ValueError('Packaged Android manifest is missing delayed AdMob measurement')
        target = root.find('uses-sdk')
        if target is None or int(target.get(f'{{{ANDROID}}}targetSdkVersion', '0')) < 33:
            raise ValueError('Android advertising ID restrictions require a target SDK of at least 33')
    if bundle:
        with ZipFile(bundle) as archive:
            if expect_off:
                plugins = json.loads(archive.read('base/assets/capacitor.plugins.json'))
                if any(item['pkg'] == '@capacitor-community/admob' for item in plugins):
                    raise ValueError('AdMob off forbids the AdMob plugin')
            paths = [name for name in archive.namelist() if name.endswith('/manifest/AndroidManifest.xml')]
            if 'base/manifest/AndroidManifest.xml' not in paths:
                raise ValueError('Missing base manifest in the Android App Bundle')
            for name in paths:
                manifest_bytes = archive.read(name)
                if any(value.encode() in manifest_bytes for value in (AD_ID, AD_SERVICES, INIT_PROVIDER)):
                    raise ValueError(f'Unexpected advertising permission in {name}')
    print('Android packaged manifest has no Advertising ID or Ad Services permissions.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', type=Path)
    parser.add_argument('--bundle', type=Path)
    parser.add_argument('--expect-off', action='store_true')
    parser.add_argument('--store', action='store_true')
    args = parser.parse_args()
    if args.store:
        from admob_store import store_config, verify_android_configuration
        if not args.verify or not args.bundle or args.expect_off:
            parser.error('--store requires --verify and --bundle, with mode from Codemagic')
        config = store_config('android')
        verify(args.verify, args.bundle, expect_off=config is None)
        verify_android_configuration(args.verify, args.bundle, config)
    elif args.verify:
        verify(args.verify, args.bundle, args.expect_off)
    else:
        configure(Path(__file__).resolve().parents[1] / 'frontend')


if __name__ == '__main__':
    main()
