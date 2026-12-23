#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Put the latest firmware next to the tool, so the page offers it by itself (section 3).

    python3 publish_firmware.py ~/Felucca/build [--version "v23 2026-12-20"] [--app-only]

* By default it copies the whole package `sdes.fwsc` into  firmware/  (the page installs it with one click).
* With --app-only it copies only the app image (`felucca.bin`) as  firmware/sdes.bin  and writes firmware/firmware.json: then the page builds the package in the
  visitor's browser from THEIR official FM-1.fwsc (asked once, kept in their browser), so nothing of M-VAVE's firmware is on your server.
Run it again for every new build: the page always offers what is in firmware/."""
import argparse, json, pathlib, shutil, sys, datetime

ap = argparse.ArgumentParser()
ap.add_argument("build", help="the build folder (it holds sdes.fwsc and felucca.bin)")
ap.add_argument("--version", default=datetime.date.today().isoformat())
ap.add_argument("--app-only", action="store_true")
ap.add_argument("--product", default="FM-1_900", help="the product id of the build (default FM-1_900)")
a = ap.parse_args()
here = pathlib.Path(__file__).resolve().parent / "firmware"; here.mkdir(exist_ok=True)
b = pathlib.Path(a.build).expanduser()
meta = {"version": a.version, "product": a.product}
if a.app_only:
    src = b / "felucca.bin"
    if not src.exists(): sys.exit("no " + str(src))
    shutil.copy(src, here / "sdes.bin"); meta["app"] = "sdes.bin"
    (here / "sdes.fwsc").unlink(missing_ok=True)
else:
    src = b / "sdes.fwsc"
    if not src.exists(): sys.exit("no " + str(src))
    shutil.copy(src, here / "sdes.fwsc"); meta["package"] = "sdes.fwsc"
(here / "firmware.json").write_text(json.dumps(meta, indent=2) + "\n")
print("firmware/ now has:", ", ".join(sorted(p.name for p in here.iterdir())), "|", meta)
