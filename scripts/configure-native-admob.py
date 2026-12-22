"""Apply AdMob metadata to the generated native project after Capacitor sync."""
import json
import plistlib
import re
import sys
from pathlib import Path
from xml.etree import ElementTree

ANDROID = 'http://schemas.android.com/apk/res/android'
APP_ID = 'com.google.android.gms.ads.APPLICATION_ID'
DELAY_INIT = 'com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT'
ATT_PURPOSE = 'Allow Ignite to use your device identifier to measure ads shown by Google. You can keep using Ignite if you decline.'


def configure_ios_bridge(frontend):
    bridge = (frontend / 'node_modules/@capacitor-community/admob/ios/Sources'
              / 'AdMobPlugin/AdMobPlugin.swift')
    source = bridge.read_text()
    marker = '    private func configureIgniteAdPrivacy() {'
    if marker not in source:
        def replace(old, new):
            nonlocal source
            if source.count(old) != 1:
                raise ValueError('Unexpected iOS AdMob bridge. Review privacy controls before using this SDK.')
            source = source.replace(old, new, 1)

        replace('import GoogleMobileAds\n', 'import GoogleMobileAds\nimport UIKit\nimport UserMessagingPlatform\n')
        # Expose only the native feed and consent APIs Ignite uses on iOS.
        allowed = ('initialize', 'requestTrackingAuthorization', 'trackingAuthorizationStatus',
                   'requestConsentInfo', 'showPrivacyOptionsForm', 'showConsentForm',
                   'startNativeAdFeed', 'destroyNativeAdFeed', 'loadNativeAd',
                   'updateNativeAdPlacements', 'removeNativeAd')
        methods = re.search(r'(public let pluginMethods: \[CAPPluginMethod\] = \[\n)(.*?)(^    \])',
                            source, re.MULTILINE | re.DOTALL)
        if methods is None or any(f'name: "{name}"' not in methods[2] for name in allowed):
            raise ValueError('Unexpected iOS AdMob plugin method list')
        declarations = ',\n'.join(f'        CAPPluginMethod(name: "{name}", returnType: CAPPluginReturnPromise)'
                                  for name in allowed)
        replace(methods[2], declarations + '\n')
        for name in ('loadAppOpen', 'showAppOpen', 'isAppOpenLoaded'):
            method = re.search(rf'^    @objc func {name}\(_ call: CAPPluginCall\) \{{\n'
                               r'.*?^    \}\n', source, re.MULTILINE | re.DOTALL)
            if method is None:
                raise ValueError(f'Missing iOS AdMob bridge method {name}')
            replace(method.group(), '')
        replace('    private let appOpenAdPlugin = AppOpenAdPlugin()\n', '')
        replace("""    /**
     * DEPRECATED: It's now ship with Admob UMP Consent
     */
""", '')
        original_prompt = re.search(r'^    @objc func requestTrackingAuthorization\(_ call: CAPPluginCall\) \{\n'
                                    r'.*?^    \}\n', source, re.MULTILINE | re.DOTALL)
        if original_prompt is None:
            raise ValueError('Missing iOS tracking authorization bridge')
        replace(original_prompt.group(), """    @objc func requestTrackingAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            #if canImport(AppTrackingTransparency)
            guard UIApplication.shared.applicationState == .active else {
                call.reject("Tracking permission requires an active app")
                return
            }
            guard ATTrackingManager.trackingAuthorizationStatus == .notDetermined else {
                call.resolve()
                return
            }
            ATTrackingManager.requestTrackingAuthorization { _ in call.resolve() }
            #else
            call.reject("Tracking permission is unavailable")
            #endif
        }
    }
""")
        replace('    private func GADRequestWithOption(_ npa: Bool) -> Request {', """    @MainActor
    private func allowsIgniteAdRequest(_ call: CAPPluginCall) -> Bool {
        #if canImport(AppTrackingTransparency)
        if ATTrackingManager.trackingAuthorizationStatus == .authorized &&
            UIApplication.shared.applicationState == .active { return true }
        #endif
        nativeAdExecutor.destroyAll()
        call.reject("Ignite requires tracking permission before requesting ads")
        return false
    }

""" + marker + """
        let configuration = MobileAds.shared.requestConfiguration
        configuration.setPublisherFirstPartyIDEnabled(false)
        configuration.publisherPrivacyPersonalizationState = .disabled
        configuration.maxAdContentRating = GADMaxAdContentRating.general
    }

    private func GADRequestWithOption(_ npa: Bool) -> Request {""")
        replace("""        if npa {
            let extras = Extras()
            extras.additionalParameters = ["npa": "1"]
            request.register(extras)
        }
""", """        let extras = Extras()
        extras.additionalParameters = ["npa": "1"]
        request.register(extras)
""")
        replace('            self.consentExecutor.requestConsentInfo(call,',
                '            guard self.allowsIgniteAdRequest(call) else { return }\n'
                '            self.configureIgniteAdPrivacy()\n'
                '            self.consentExecutor.requestConsentInfo(call,')
        for method in ('showConsentForm', 'showPrivacyOptionsForm'):
            call = f'            self.consentExecutor.{method}(call)'
            replace(call, '            guard self.allowsIgniteAdRequest(call) else { return }\n' + call)
        for method in ('startFeed', 'updatePlacements'):
            replace(f'        DispatchQueue.main.async {{ self.nativeAdExecutor.{method}(call) }}',
                    '        DispatchQueue.main.async {\n'
                    '            guard self.allowsIgniteAdRequest(call) else { return }\n'
                    '            guard ConsentInformation.shared.canRequestAds else {\n'
                    '                self.nativeAdExecutor.destroyAll()\n'
                    '                call.reject("Google consent does not allow ad requests")\n'
                    '                return\n'
                    '            }\n'
                    f'            self.nativeAdExecutor.{method}(call)\n'
                    '        }')
        replace('            self.nativeAdExecutor.load(call, request: request)',
                '            guard self.allowsIgniteAdRequest(call) else { return }\n'
                '            self.nativeAdExecutor.load(call, request: request)')
        replace("""        setRequestConfiguration(call)

        MobileAds.shared.start { _ in
            call.resolve([:])
        }""", """        DispatchQueue.main.async {
            guard self.allowsIgniteAdRequest(call) else { return }
            guard ConsentInformation.shared.canRequestAds else {
                call.reject("Google consent does not allow ad requests")
                return
            }
            self.configureIgniteAdPrivacy()
            MobileAds.shared.disableMediationInitialization()
            MobileAds.shared.start { _ in
                call.resolve([:])
            }
        }""")
        replace("""        let request = GADRequestWithOption(call.getBool("npa") ?? false)
        DispatchQueue.main.async {
            guard self.allowsIgniteAdRequest(call) else { return }
            self.nativeAdExecutor.load(call, request: request)""", """        DispatchQueue.main.async {
            guard self.allowsIgniteAdRequest(call) else { return }
            guard ConsentInformation.shared.canRequestAds else {
                call.reject("Google consent does not allow ad requests")
                return
            }
            self.configureIgniteAdPrivacy()
            self.nativeAdExecutor.load(call, request: self.nonPersonalisedRequest())""")
        source, requests = re.subn(r'GADRequestWithOption\(call\.getBool\("npa"\) \?\? false\)',
                                   'nonPersonalisedRequest()', source)
        if not requests:
            raise ValueError('Missing iOS AdMob request construction')
        replace('GADRequestWithOption(_ npa: Bool)', 'nonPersonalisedRequest()')
        # The general plugin accepts per-call rating overrides. This app never does.
        start = source.index("    private func setRequestConfiguration(")
        end = source.index("    func getRootVC()", start)
        source = source[:start] + source[end:]
        bridge.write_text(source)
    if ('configuration.maxAdContentRating = GADMaxAdContentRating.general' not in source
            or 'ConsentInformation.shared.canRequestAds' not in source
            or 'Ignite requires tracking permission before requesting ads' not in source
            or source.count('ATTrackingManager.requestTrackingAuthorization') != 1):
        raise ValueError('Stale iOS ad bridge. Restore the pinned dependency before syncing.')
    if 'ASIdentifierManager' in source:
        raise ValueError('Unexpected direct advertising ID access in the iOS AdMob bridge')


def verify_ios_archive(plist, expect_off=False):
    info = plistlib.loads(plist.read_bytes())
    if expect_off:
        if 'GADApplicationIdentifier' in info or info.get('FIREBASE_ANALYTICS_COLLECTION_DEACTIVATED') is not True:
            raise ValueError('AdMob off requires no app ID and disabled analytics')
        if any(path.name.startswith(('GoogleMobileAds', 'CapacitorCommunityAdmob', 'AdMobPlugin')) for path in plist.parent.rglob('*')):
            raise ValueError('AdMob off forbids bundled AdMob resources')
    if info.get('GADApplicationIdentifier'):
        if info.get('NSUserTrackingUsageDescription') != ATT_PURPOSE:
            raise ValueError('Missing or unexpected ATT purpose string in the iOS archive')
    elif 'NSUserTrackingUsageDescription' in info:
        raise ValueError('The iOS archive without AdMob must not declare an ATT purpose')
    if info.get('GADApplicationIdentifier') and (
            info.get('GADDelayAppMeasurementInit') is not True
            or info.get('FIREBASE_ANALYTICS_COLLECTION_DEACTIVATED') is not True):
        raise ValueError('Missing iOS ad measurement restrictions in the archive')
    app_manifest = plistlib.loads((plist.parent / 'PrivacyInfo.xcprivacy').read_bytes())
    if not any(row.get('NSPrivacyAccessedAPIType') == 'NSPrivacyAccessedAPICategoryUserDefaults'
               and 'CA92.1' in row.get('NSPrivacyAccessedAPITypeReasons', [])
               for row in app_manifest.get('NSPrivacyAccessedAPITypes', [])):
        raise ValueError('Missing first-party iOS UserDefaults declaration in the archive')
    print('iOS archive ATT, AdMob plist settings and app privacy manifest verified.')
    for path in sorted(plist.parent.rglob('PrivacyInfo.xcprivacy')):
        manifest = plistlib.loads(path.read_bytes())
        types = [row.get('NSPrivacyCollectedDataType') for row in manifest.get('NSPrivacyCollectedDataTypes', [])
                 if row.get('NSPrivacyCollectedDataTypeTracking')]
        if manifest.get('NSPrivacyTracking') or manifest.get('NSPrivacyTrackingDomains') or types:
            print(f'SDK tracking-capable declaration requires release review: {path.relative_to(plist.parent)} {types}')


def configure(frontend, platform):
    if platform == 'android':
        assets = frontend / 'android/app/src/main/assets'
        config_path = assets / 'capacitor.config.json'
        inventory = json.loads((assets / 'capacitor.plugins.json').read_text())
        synced = any(plugin['pkg'] == '@capacitor-community/admob' for plugin in inventory)
    elif platform == 'ios':
        app = frontend / 'ios/App/App'
        config_path = app / 'capacitor.config.json'
        synced = 'CapacitorCommunityAdmob' in (app.parent / 'CapApp-SPM/Package.swift').read_text()
    else:
        raise ValueError('Expected android or ios')

    config = json.loads(config_path.read_text())
    app_id = config.get('plugins', {}).get('IgniteAdMobBuild', {}).get(f'{platform}AppId')
    if synced != bool(app_id):
        raise ValueError('AdMob configuration and synced native plugin disagree')
    if app_id and not re.fullmatch(r'ca-app-pub-\d{16}~\d{10}', app_id):
        raise ValueError('Invalid AdMob native application ID')

    if platform == 'android':
        path = frontend / 'android/app/src/main/AndroidManifest.xml'
        ElementTree.register_namespace('android', ANDROID)
        tree = ElementTree.parse(path, parser=ElementTree.XMLParser(
            target=ElementTree.TreeBuilder(insert_comments=True),
        ))
        application = tree.getroot().find('application')
        if application is None:
            raise ValueError('Missing Android application manifest')
        name_attr = f'{{{ANDROID}}}name'
        value_attr = f'{{{ANDROID}}}value'
        existing = [entry for entry in application.findall('meta-data')
                    if entry.get(name_attr) in {APP_ID, DELAY_INIT}]
        if not app_id and not existing:
            return
        for entry in existing:
            application.remove(entry)
        if app_id:
            for name, value in ((APP_ID, app_id), (DELAY_INIT, 'true')):
                ElementTree.SubElement(application, 'meta-data', {name_attr: name, value_attr: value})
        tree.write(path, encoding='unicode')
    else:
        path = app / 'Info.plist'
        info = plistlib.loads(path.read_bytes())
        info['FIREBASE_ANALYTICS_COLLECTION_DEACTIVATED'] = True
        info.pop('GADApplicationIdentifier', None)
        info.pop('GADDelayAppMeasurementInit', None)
        if info.get('NSUserTrackingUsageDescription', ATT_PURPOSE) != ATT_PURPOSE:
            raise ValueError('Unexpected ATT purpose string from another iOS integration')
        info.pop('NSUserTrackingUsageDescription', None)
        if app_id:
            configure_ios_bridge(frontend)
            info.update(GADApplicationIdentifier=app_id, GADDelayAppMeasurementInit=True,
                        NSUserTrackingUsageDescription=ATT_PURPOSE)
        path.write_bytes(plistlib.dumps(info, sort_keys=False))


if __name__ == '__main__':
    if sys.argv[1] == 'verify-ios-archive':
        plist = Path(sys.argv[2])
        if '--store' in sys.argv:
            from admob_store import store_config, verify_ios_configuration
            config = store_config('ios')
            verify_ios_archive(plist, expect_off=config is None)
            verify_ios_configuration(plist, config)
        else:
            verify_ios_archive(plist, '--expect-off' in sys.argv)
    else:
        configure(Path(__file__).resolve().parents[1] / 'frontend', sys.argv[1])
