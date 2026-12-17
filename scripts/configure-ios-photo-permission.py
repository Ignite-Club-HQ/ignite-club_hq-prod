"""Set the iOS photo library purpose string and verify it in the exported app."""

import argparse
from pathlib import Path
import plistlib


KEY = 'NSPhotoLibraryUsageDescription'
PURPOSE = (
    'Ignite Club HQ uses your photo library so you can choose photos for '
    'your profile, share them in chats, or upload them to club and team galleries.'
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('configure', 'verify'))
    parser.add_argument('plist', type=Path)
    args = parser.parse_args()

    data = plistlib.loads(args.plist.read_bytes())
    if args.mode == 'configure':
        data[KEY] = PURPOSE
        args.plist.write_bytes(plistlib.dumps(data, sort_keys=False))
    elif data.get(KEY) != PURPOSE:
        parser.exit(1, f'Archived iOS app is missing the expected {KEY} purpose string.\n')
    else:
        print('IPA photo library purpose string verified')


if __name__ == '__main__':
    main()
