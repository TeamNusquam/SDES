# SDES tool

A page for the SDES firmware on the M-VAVE FM-1: **songs and samples** (a "cartridge") and **installing the firmware**. It runs in your browser (Chrome or Edge); nothing is sent anywhere.

## Run it

WebMIDI needs a "secure" page, and `localhost` counts. In this folder:

    python3 -m http.server 8000

and open `http://localhost:8000/` in Chrome or Edge.

## The cartridge (songs and samples)

1. Plug the FM-1 in with a data cable. On the FM-1 press **SAVE**: it shows `USB TRANSFER` (the music is saved first, and nothing else writes the store meanwhile).
2. **Connect** (allow MIDI with SysEx when the browser asks), then **Read from the FM-1**.
3. Edit: add samples from WAV files (any rate and bit depth; they are converted to the SNES's BRR at the rate you choose, normalized, with an optional loop and a root note), rename, move, delete, replace, export to WAV, listen (the ▶ button); export, import, move and delete songs.
   Taking out or moving a sample keeps the songs' instruments on their samples.
   The meters show the sample memory (60 KB) and the flash (57 sectors).
4. **Write to the FM-1.** It first saves a backup of the FM-1's cartridge to a file (unless you uncheck it), then writes the new one in the safe order. Press SAVE or HOME on the FM-1 when it is done: it loads the new cartridge.
   Cartridge files (`.sdes`) can be saved and opened any time, with no FM-1 connected.

If a write is interrupted (the cable pulled), the FM-1 starts with its own default music, never a mixed cartridge: write the cartridge again, or open the backup file.

## SNES sounds: BRR files, .spc dumps, and games

"BRR, SPC or game ROM…" next to the WAV button:
* a **.brr** file is added at once (with or without the 2-byte loop header some tools write);
* an **.spc** (the music of a game, saved by any SPC player) gives a list of its samples with their loops, from the sound chip's own directory: listen (▶), tick the ones you want;
* a **ROM** (.sfc / .smc) is scanned for BRR data and gives a list of candidates, longest first. They are guesses: listen first. Games that keep their sounds packed give nothing, and short sounds (under 16 blocks) are skipped unless you lower the minimum. An .spc of the same game is more reliable.
SNES samples carry no pitch of their own: they come in at 32000 Hz (their recorded speed) on root note C4; the **Rate (Hz)** column in the list changes the pitch afterwards.

## Putting the tool on a web server, and the latest firmware in it

The tool is only static files: put the folder on any web server with https (GitHub Pages, Netlify, your own) and people just open the address in Chrome or Edge, no terminal. (`localhost` works as https for testing, which is why `python3 -m http.server` was used.)

The page looks in its `firmware/` folder when it opens, and offers what it finds:
* `firmware/sdes.fwsc`: a whole package, installed with one click; or
* `firmware/sdes.bin` + `firmware/firmware.json` (`{"version": "...", "app": "sdes.bin", "product": "FM-1_900"}`): only the app; the page builds the package in the visitor's browser from their own official `FM-1.fwsc` (asked once, kept in the browser), so nothing of M-VAVE's firmware sits on your server.
`python3 publish_firmware.py ~/Felucca/build` copies the build into place (add `--app-only` for the second way, `--version "..."` to label it). Replace the files for each new build and every visitor gets the latest; there is nothing to change in the page.

## Installing the firmware

Section 3 is the community installer's code (from the Felucca project, GPL-3.0; `fm1ota.js`, `fm1pkg.js`, `fm1backup.js`): choose the `.fwsc` your build made (`build/felucca.fwsc`) and press Install. It needs no transfer mode. If an install is interrupted the FM-1 stays in update mode: replug and press Install again. "Return to the official V15" needs the official `FM-1.fwsc` from M-VAVE.
Installing and then writing your cartridge replaces the old terminal procedure for your own samples.

## What was tested (and what was not)

* The store format, the sample pool, the song format and the BRR encoder and decoder were checked against the firmware's own C code, byte for byte, both ways.
* The transfer was tested with a simulated FM-1 running the firmware's own command code: reading, writing, the order of writing, and the cable pulled at every step of a write (it never gave a mixed cartridge).
* The page was tested in a real (headless) Chromium: connect, read, add a WAV, rename, delete, save and open files, back up, write.
* **Not tested on a real FM-1**: the USB, MIDI and flash parts on the actual hardware. Read first, and keep the backup.

SPDX-License-Identifier: GPL-3.0-only
