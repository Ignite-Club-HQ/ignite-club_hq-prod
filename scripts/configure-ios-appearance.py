"""Include shared iOS chrome in generated Capacitor sources; never touches Android."""
from pathlib import Path
import plistlib
import json
import sys

def configure(frontend: Path):
    app = frontend / 'ios/App/App'
    delegate = app / 'AppDelegate.swift'
    source = delegate.read_text()
    if 'class DocumentBridgeViewController: CAPBridgeViewController' not in source and 'class DocumentBridgeViewController: IgniteBridgeViewController' not in source:
        raise RuntimeError('Configure native documents before iOS appearance')
    source = source.replace('class DocumentBridgeViewController: CAPBridgeViewController', 'class DocumentBridgeViewController: IgniteBridgeViewController')
    source = source.replace('override func capacitorDidLoad() {\n        bridge?.registerPluginInstance(NativeFileExportPlugin())', 'override func capacitorDidLoad() {\n        super.capacitorDidLoad()\n        bridge?.registerPluginInstance(NativeFileExportPlugin())')
    marker = '// IGNITE IOS APPEARANCE\n'
    source = source.split(marker)[0].rstrip() + '\n\n' + marker + (frontend / 'native/IgniteAppearancePlugin.swift').read_text()
    delegate.write_text(source)
    plist = app / 'Info.plist'
    data = plistlib.loads(plist.read_bytes())
    data['UIViewControllerBasedStatusBarAppearance'] = True
    data.pop('UIUserInterfaceStyle', None)  # do not force light/dark globally
    plist.write_bytes(plistlib.dumps(data))
    # Patch only the generated iOS copy: Android retains its original defaults.
    config_file = app / 'capacitor.config.json'
    config = json.loads(config_file.read_text())
    config.setdefault('plugins', {}).setdefault('StatusBar', {}).update(style='DEFAULT', overlaysWebView=True)
    config['plugins'].setdefault('SystemBars', {})['style'] = 'DEFAULT'
    config.setdefault('ios', {})['contentInset'] = 'never'
    config_file.write_text(json.dumps(config, indent=2) + '\n')

if __name__ == '__main__':
    configure(Path(__file__).resolve().parents[1] / 'frontend')