"""Check the packaged store build against the same settings used by Vite and Capacitor."""
import json
from pathlib import Path
import plistlib
import re
import subprocess
from xml.etree import ElementTree
from zipfile import ZipFile

CONFIG = Path(__file__).resolve().parents[1] / "frontend/native/admob-config.cjs"


def store_config(platform):
    # Use the existing validator, without printing application IDs or unit IDs.
    raw = subprocess.check_output([
        "node", "-e",
        "const {readAdMobBuild} = require(process.argv[1]);"
        "process.stdout.write(JSON.stringify(readAdMobBuild(process.env,process.argv[2])))",
        str(CONFIG), platform,
    ])
    config = json.loads(raw)
    if config is None:
        print(f"{platform} AdMob mode is off or unset in Codemagic. No Google ads in this build.")
        return None
    if config["mode"] != "live":
        raise ValueError("Google demo units are for debug builds only")
    return config


def check_units(config, chunks):
    # Vite emits a literal object. Check each placement and value together so a
    # shared ID cannot mask a missing placement or two accidentally swapped IDs.
    pairs = [re.compile(rb'(?:^|[,{])\s*"?' + re.escape(name.encode())
                        + rb'"?\s*:\s*"' + re.escape(unit.encode()) + rb'"')
             for name, unit in config["adUnits"].items()]
    if not any(all(pair.search(chunk) for pair in pairs) for chunk in chunks):
        raise ValueError("Bundled JavaScript is missing configured AdMob placement mappings")
    names = [name for name in config["adUnits"]
             if name != "chat-thread" or config["chatThreadMode"] != "off"]
    if not names:
        raise ValueError("No usable AdMob placement in the store configuration")
    print("AdMob placements verified for", config["platform"], ", ".join(names))
    print("Ad delivery remains subject to the remote switch and privacy checks.")


def verify_ios_configuration(plist, config):
    if config is None:
        return  # The archive verifier has already enforced SDK absence.
    info = plistlib.loads(plist.read_bytes())
    if info.get("GADApplicationIdentifier") != config["appId"]:
        raise ValueError("Packaged iOS AdMob app ID differs from Codemagic")
    if not any("GoogleMobileAds" in str(path.relative_to(plist.parent))
               for path in plist.parent.rglob("PrivacyInfo.xcprivacy")):
        raise ValueError("Missing Google Mobile Ads privacy manifest in the IPA")
    check_units(config, (path.read_bytes() for path in (plist.parent / "public").rglob("*.js")))


def verify_android_configuration(manifest, bundle, config):
    if config is None:
        return
    android = "{http://schemas.android.com/apk/res/android}"
    entries = ElementTree.parse(manifest).findall("application/meta-data")
    metadata = {item.get(android + "name"): item.get(android + "value") for item in entries}
    if metadata.get("com.google.android.gms.ads.APPLICATION_ID") != config["appId"]:
        raise ValueError("Packaged Android AdMob app ID differs from Codemagic")
    with ZipFile(bundle) as archive:
        plugins = json.loads(archive.read("base/assets/capacitor.plugins.json"))
        if not any(item.get("pkg") == "@capacitor-community/admob" for item in plugins):
            raise ValueError("Missing Android AdMob plugin in the AAB")
        if config["appId"].encode() not in archive.read("base/manifest/AndroidManifest.xml"):
            raise ValueError("Missing configured AdMob app ID in the AAB")
        check_units(config, (archive.read(name) for name in archive.namelist()
                             if name.startswith("base/assets/public/") and name.endswith(".js")))
