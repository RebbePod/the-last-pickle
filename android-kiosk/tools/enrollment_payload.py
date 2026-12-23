#!/usr/bin/env python3
"""Write an Android Enterprise QR enrollment payload for a hosted Last Pickle Kiosk APK."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path, help="The exact signed APK served at the download URL")
    parser.add_argument("url", help="Direct HTTPS download URL for the APK")
    args = parser.parse_args()

    url = urlsplit(args.url)
    if url.scheme != "https" or not url.hostname or url.username is not None or url.fragment:
        parser.error("the APK URL must be a direct HTTPS link without credentials or a fragment")
    try:
        digest = hashlib.sha256(args.apk.read_bytes()).digest()
    except OSError as error:
        parser.error(str(error))

    prefix = "android.app.extra.PROVISIONING_DEVICE_ADMIN_"
    payload = {
        prefix + "COMPONENT_NAME": "dev.lastpickle.kiosk/.KioskAdminReceiver",
        prefix + "PACKAGE_DOWNLOAD_LOCATION": args.url,
        prefix + "PACKAGE_CHECKSUM": base64.urlsafe_b64encode(digest).decode("ascii").rstrip("="),
    }
    print(json.dumps(payload, separators=(",", ":")))


if __name__ == "__main__":
    main()
