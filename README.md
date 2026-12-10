# Anagnosis

A standalone RSVP speed reader for long-form agent output and text.

## What it does

Anagnosis reads text using RSVP (rapid serial visual presentation): words are presented one at a time — or two at a time — at a fixed focal point, at an adjustable speed in words per minute. One letter of each word is highlighted as the optimal recognition point, the spot your eye naturally lands on, so text can be read quickly without eye movement. It is built for getting through long agent and session output fast.

## Features

- **Hold-to-read** — reading runs while you hold; release and it pauses. An optional hands-free latch is available.
- **Wheel modes** — push up to lock into reading at your saved speed; pull down to pause and open the controls drawer; drag left/right to scrub through the text. While locked or engaged, the scroll wheel adjusts WPM in sticky steps.
- **Sticky speed** — speed changes made while reading stay in effect rather than snapping back.
- **Sentinel cards for code** — code blocks and tables arrive as sentinel cards that auto-pause the stream, so code is never speed-read word by word.
- **Scrubbing** — move through the text by right-drag, the progress rail, arrow keys, or the wheel.
- **Color language** — the reading glyph is mint; gold is reserved for scrubbing and speed controls.
- **100% offline** — vendored SIL OFL typefaces, zero account requirement, and zero network connections.

## Download & install (Windows 10 / 11 x64)

Download and run the single-file offline installer directly from this repository:

- Installer: [`dist/speed-reader-win/Anagnosis-Setup-0.9.151-win-x64.exe`](dist/speed-reader-win/Anagnosis-Setup-0.9.151-win-x64.exe)
- Build receipt & SHA-256 checksum: [`dist/speed-reader-win/installer-receipt.json`](dist/speed-reader-win/installer-receipt.json)

The installer installs per-user under `%LOCALAPPDATA%\Programs\Anagnosis` (no administrator rights required), creates a Windows Start menu shortcut, and registers clean removal under **Windows Settings → Apps → Installed Apps**.

> **Note:** The installer binary is unsigned. On first launch of a downloaded copy, Windows SmartScreen may show an unrecognized-app prompt (**More info → Run anyway**).

Silent install is also supported:

```powershell
.\Anagnosis-Setup-0.9.151-win-x64.exe --silent
```

## Reading controls

- Hold left mouse button still on any word for 2 seconds to start; release in the center to pause.
- Push up and release to lock in hands-free; pull down and release to pause and open the controls drawer.
- Drag left/right while engaged, right-drag, drag the progress rail, or use the arrow keys to scrub.
- While locked or engaged, scroll the wheel to adjust WPM (±25 WPM per detent); while paused over the reader, scroll to step ±1 word.

## Build from source (Windows)

Requires Node.js and Windows `.NET Framework` (`csc.exe`, built into Windows 10/11). The three vendored SIL OFL font files are included under `assets/fonts/`.

```sh
npm install
node scripts/package-speed-reader-win.mjs
```

This bundles the offline app, runs `scripts/release-scrub.mjs` to verify zero build-machine paths or secrets in the staged release, and writes the single-file installer and `installer-receipt.json` under `dist/speed-reader-win/`.

To audit tracked repository files for machine/personal marks:

```sh
node scripts/release-scrub.mjs --tracked .
```
