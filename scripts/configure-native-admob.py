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
        if not app_id and not {'GADApplicationIdentifier', 'GADDelayAppMeasurementInit'} & info.keys():
            return
        info.pop('GADApplicationIdentifier', None)
        info.pop('GADDelayAppMeasurementInit', None)
        if app_id:
            info.update(GADApplicationIdentifier=app_id, GADDelayAppMeasurementInit=True)
        path.write_bytes(plistlib.dumps(info, sort_keys=False))


if __name__ == '__main__':
    configure(Path(__file__).resolve().parents[1] / 'frontend', sys.argv[1])
