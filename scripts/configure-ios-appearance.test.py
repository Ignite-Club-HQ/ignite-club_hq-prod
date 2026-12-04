import importlib.util
import json
from pathlib import Path
import plistlib
import shutil
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('ios_appearance', ROOT / 'scripts/configure-ios-appearance.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class IOSAppearancePreparationTests(unittest.TestCase):
    def test_generated_config_and_registration_are_ios_only_and_repeatable(self):
        with tempfile.TemporaryDirectory() as directory:
            front = Path(directory)
            shutil.copytree(ROOT / 'frontend/native', front / 'native')
            app = front / 'ios/App/App'
            app.mkdir(parents=True)
            (app / 'AppDelegate.swift').write_text('import Capacitor\n' + (front / 'native/NativeFileExportPlugin.swift').read_text())
            (app / 'Info.plist').write_bytes(plistlib.dumps({'UIUserInterfaceStyle': 'Light', 'CFBundleIdentifier': 'app.lovable.igniteteamhub'}))
            config = {'plugins': {'StatusBar': {'style': 'LIGHT', 'overlaysWebView': False}, 'PushNotifications': {'presentationOptions': ['alert']}}}
            (app / 'capacitor.config.json').write_text(json.dumps(config))
            android = front / 'android'
            android.mkdir()
            android_config = android / 'capacitor.config.json'
            android_config.write_text(json.dumps(config))
            before = android_config.read_bytes()
            module.configure(front)
            first = (app / 'AppDelegate.swift').read_bytes()
            module.configure(front)
            self.assertEqual(first, (app / 'AppDelegate.swift').read_bytes())
            native = json.loads((app / 'capacitor.config.json').read_text())
            self.assertEqual(native['plugins']['StatusBar']['overlaysWebView'], True)
            self.assertEqual(native['plugins']['StatusBar']['style'], 'DEFAULT')
            self.assertEqual(native['ios']['contentInset'], 'never')
            self.assertEqual(native['plugins']['PushNotifications'], config['plugins']['PushNotifications'])
            self.assertEqual(before, android_config.read_bytes())
            plist = plistlib.loads((app / 'Info.plist').read_bytes())
            self.assertTrue(plist['UIViewControllerBasedStatusBarAppearance'])
            self.assertNotIn('UIUserInterfaceStyle', plist)
            self.assertEqual(plist['CFBundleIdentifier'], 'app.lovable.igniteteamhub')
            self.assertEqual(first.decode().count('@objc(IgniteAppearancePlugin)'), 1)
            self.assertIn('super.capacitorDidLoad()', first.decode())

    def test_firebase_callbacks_remain_in_app_delegate_with_custom_bridge_classes(self):
        with tempfile.TemporaryDirectory() as directory:
            front = Path(directory)
            app = front / 'ios/App/App'
            app.mkdir(parents=True)
            path = app / 'AppDelegate.swift'
            source = '''import Capacitor
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [String: Any]?) -> Bool {
        return true
    }
}
'''
            bridge = (ROOT / 'frontend/native/NativeFileExportPlugin.swift').read_text() + (ROOT / 'frontend/native/IgniteAppearancePlugin.swift').read_text()
            path.write_text(source + bridge)
            script = (ROOT / 'scripts/native-push-ios.sh').read_text().split("python3 - <<'PY'\n", 1)[1].split('\nPY', 1)[0]
            subprocess.run(['python3', '-c', script], cwd=front, check=True)
            first = path.read_text()
            delegate, remaining = first.split('import UIKit', 1)
            self.assertIn('didRegisterForRemoteNotificationsWithDeviceToken', delegate)
            self.assertIn('didFailToRegisterForRemoteNotificationsWithError', delegate)
            self.assertIn('FirebaseApp.configure()', delegate)
            self.assertNotIn('didRegisterForRemoteNotificationsWithDeviceToken', remaining)
            subprocess.run(['python3', '-c', script], cwd=front, check=True)
            self.assertEqual(first, path.read_text())

    def test_both_ios_builds_run_appearance_preparation_after_document_registration(self):
        workflow = (ROOT / 'codemagic.yaml').read_text()
        for name in ['ios-debug', 'ios-workflow']:
            section = re.split(r'\n  [a-z][a-z-]+:', workflow.split('  ' + name + ':', 1)[1], maxsplit=1)[0]
            self.assertEqual(section.count('python3 ../scripts/configure-ios-appearance.py'), 1)
            self.assertLess(section.index('python3 ../scripts/configure-native-documents.py ios'), section.index('python3 ../scripts/configure-ios-appearance.py'))

if __name__ == '__main__':
    unittest.main()