from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/configure-ios-photo-permission.py'
KEY = 'NSPhotoLibraryUsageDescription'


class PhotoLibraryPermissionTest(unittest.TestCase):
    def test_configures_source_and_requires_the_purpose_string_in_the_archive(self):
        with TemporaryDirectory() as directory:
            plist = Path(directory) / 'Info.plist'
            bundle = {'CFBundleIdentifier': 'app.lovable.igniteteamhub'}
            plist.write_bytes(plistlib.dumps(bundle))
            command = [sys.executable, str(SCRIPT)]
            missing = subprocess.run([*command, 'verify', str(plist)], capture_output=True, text=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(KEY, missing.stderr)
            subprocess.run([*command, 'configure', str(plist)], check=True)
            configured = plistlib.loads(plist.read_bytes())
            self.assertEqual(configured['CFBundleIdentifier'], bundle['CFBundleIdentifier'])
            self.assertIn('photo library', configured[KEY])
            plist.write_bytes(plistlib.dumps(configured, fmt=plistlib.FMT_BINARY))
            subprocess.run([*command, 'verify', str(plist)], check=True, capture_output=True)

    def test_codemagic_configures_both_ios_builds_and_verifies_the_exported_plist(self):
        workflow = (ROOT / 'codemagic.yaml').read_text()
        for workflow_id in ('ios-debug', 'ios-workflow'):
            section = workflow.split(f'  {workflow_id}:\n', 1)[1]
            self.assertLess(section.index('npx cap sync ios'),
                            section.index('configure-ios-photo-permission.py configure ios/App/App/Info.plist'))
        publish = workflow.split('  ios-workflow:\n', 1)[1]
        self.assertLess(publish.index('unzip -q "$IPA"'),
                        publish.index('configure-ios-photo-permission.py verify "$PLIST"'))


if __name__ == '__main__':
    unittest.main()
