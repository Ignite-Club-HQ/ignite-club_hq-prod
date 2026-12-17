"""All phone builds must import the production public configuration group."""
from pathlib import Path
import unittest
import re

ROOT = Path(__file__).resolve().parents[1]


class CodemagicEnvironmentTests(unittest.TestCase):
    def test_every_phone_workflow_imports_production_configuration(self):
        source = (ROOT / "codemagic.yaml").read_text()
        for name in ("android-debug", "android-workflow", "ios-debug", "ios-workflow"):
            with self.subTest(workflow=name):
                section = re.search(r"^  " + re.escape(name) + r":\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S)
                self.assertIsNotNone(section)
                if section is None:
                    continue
                environment = section.group(1).split("    scripts:", 1)[0]
                self.assertRegex(environment, r"(?m)^        - supabase_prod$")

    def test_signed_builds_use_the_opencloud_publication_gate_and_artifacts(self):
        source = (ROOT / "codemagic.yaml").read_text()
        for name in ("android-workflow", "ios-workflow"):
            with self.subTest(workflow=name):
                section = re.search(rf"^  {name}:\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S).group(1)
                self.assertRegex(section.split("    scripts:", 1)[0],
                                 r"(?m)^        IGNITE_PROD_PUBLICATION_TARGET: opencloud$")
                self.assertLess(section.index("scripts/prod-publication-gate.mjs"),
                                section.index("Build live web app"))
                self.assertIn("node ../scripts/host-build-env.mjs", section)

    def test_android_store_build_hands_over_a_file_without_publishing(self):
        # Paul uploads to Google Play himself: the store build must expose the
        # signed .aab and must never publish to Play from CI.
        source = (ROOT / "codemagic.yaml").read_text()
        store = re.search(r"^  android-workflow:\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S)
        self.assertIsNotNone(store)
        if store is None:
            return
        section = store.group(1)
        self.assertNotIn("google_play:", section)
        self.assertNotIn("submit_as_draft", source)
        self.assertNotIn("- google_play_credentials", section)
        self.assertIn("- frontend/android/app/build/outputs/bundle/release/*.aab", section)

    def test_ios_store_checks_all_run_on_the_extracted_app(self):
        source = (ROOT / "codemagic.yaml").read_text()
        publish = source.split("  ios-workflow:\n", 1)[1]
        step = publish.split("      - name: Build App Store IPA\n", 1)[1].split("    artifacts:", 1)[0]
        after_unzip = step.split('unzip -q "$IPA"', 1)[1].split("PLIST=$(", 1)[1]
        commands = [line.strip() for line in after_unzip.splitlines()]
        for command in (
            'python3 ../../../scripts/configure-native-admob.py verify-ios-archive "$PLIST" --store',
            'node ../../../scripts/native-release-version.mjs verify-ipa .native-release-version.json "$PLIST"',
            'python3 ../../../scripts/configure-ios-photo-permission.py verify "$PLIST"',
        ):
            with self.subTest(command=command):
                self.assertIn(command, commands)

    def test_ios_builds_use_spm_project_not_cocoapods_workspace(self):
        # Capacitor 8 scaffolds iOS with Swift Package Manager (CapApp-SPM):
        # cap add ios creates App.xcodeproj only — no Podfile, no
        # App.xcworkspace. Both iOS workflows must build the project and
        # never run pod install.
        source = (ROOT / "codemagic.yaml").read_text()
        self.assertNotIn("pod install", source)
        self.assertNotIn("App.xcworkspace", source)
        debug = re.search(r"^  ios-debug:\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S)
        self.assertIsNotNone(debug)
        self.assertIn("-project App.xcodeproj", debug.group(1))
        store = re.search(r"^  ios-workflow:\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S)
        self.assertIsNotNone(store)
        self.assertIn("XCODE_PROJECT: App.xcodeproj", store.group(1))
        self.assertIn('--project "$XCODE_PROJECT"', store.group(1))
        self.assertNotIn("XCODE_WORKSPACE", store.group(1))

    def test_native_scaffold_uses_the_same_admob_platform_as_the_web_bundle(self):
        source = (ROOT / "codemagic.yaml").read_text()
        for platform in ("android", "ios"):
            for workflow in (f"{platform}-debug", f"{platform}-workflow"):
                with self.subTest(workflow=workflow):
                    section = re.search(rf"^  {workflow}:\n(.*?)(?=^  [\w-]+:|\Z)", source, re.M | re.S)
                    self.assertIsNotNone(section)
                    if workflow.endswith("-workflow"):
                        self.assertIn(f"node scripts/admob-settings-summary.mjs {platform}", section.group(1))
                        self.assertIn("--store", section.group(1))
                        self.assertNotIn("--expect-off", section.group(1))
                    for step in ("Build live web app", "Scaffold and sync Capacitor"):
                        body = re.search(rf"^      - name: {step}[^\n]*\n(.*?)(?=^      - name:|\Z)", section.group(1), re.M | re.S)
                        self.assertIsNotNone(body)
                        self.assertIn(f"export IGNITE_ADMOB_PLATFORM={platform}", body.group(1))
                        if workflow.endswith("-workflow"):
                            self.assertNotIn(f"IGNITE_ADMOB_{platform.upper()}_MODE=", body.group(1))
                        else:
                            self.assertIn("off|test)", body.group(1))


if __name__ == "__main__":
    unittest.main()
