# Anagnosis

A background-resident RSVP speed reader that pops up directly over web pages, desktop harnesses, and long-form agent output.

## What it does

Anagnosis runs quietly in the Windows System Tray and reads text using RSVP (rapid serial visual presentation): words are presented one at a time — or two at a time — at a fixed focal point, at an adjustable speed in words per minute. One letter of each word is highlighted as the optimal recognition point, the spot your eye naturally lands on, so long agent output, articles, and docs can be read quickly without eye movement.

Hold the left mouse button completely still on any word for 2 seconds in a web browser or desktop harness (such as VS Code, terminals, chat clients, or native apps), and a compact frosted-obsidian RSVP pop-up appears right over what you are reading, starting from that word.

## Features

- **Background tray resident** — starts silently in the Windows System Tray (toggleable auto-start with Windows) with zero permanent window chrome.
- **Works across web pages & harnesses** — uses Windows UI Automation (`TextPattern` + element tree fallback) to extract text and the clicked word across browsers, Electron harnesses, editors, terminals, and native Windows apps.
- **Instant frameless pop-up** — pre-warmed offline WebView2 overlay appears directly over the text and expands smoothly downward when you open the controls drawer.
- **Hold-to-read + 4-way wheel** — hold still 2 seconds on any word to start; push up and release to lock hands-free; pull down and release to pause with controls open; drag left/right to scrub word by word; release in center to pause.
- **Global fallback hotkey (`Alt+Shift+R`)** — instantly pops up the reader for your active text selection, text under the cursor, or clipboard contents (useful on `<canvas>`, PDFs, or custom GPU apps).
- **Optional Chrome / Edge extension** — bundled for true DOM-native in-page word highlighting (`::highlight`) and paragraph dimming on web pages; the Windows tray host automatically yields on extension-handled tabs so popups never duplicate.
- **Sticky speed & sentinel cards** — scroll wheel adjusts WPM stickily (±25 WPM per detent) while reading/locked and steps ±1 word while paused; fenced code blocks and tables collapse into sentinel cards that auto-pause on arrival.
- **100% offline** — vendored SIL OFL typefaces, zero account requirement, and zero network connections.

## Download & install (Windows 10 / 11 x64)

Download and run the single-file offline installer directly from this repository:

- Installer: [`dist/speed-reader-win/Anagnosis-Setup-0.10.0-win-x64.exe`](dist/speed-reader-win/Anagnosis-Setup-0.10.0-win-x64.exe)
- Build receipt & SHA-256 checksum: [`dist/speed-reader-win/installer-receipt.json`](dist/speed-reader-win/installer-receipt.json)

The installer installs per-user under `%LOCALAPPDATA%\Programs\Anagnosis` (no administrator rights required), creates a Start menu shortcut, registers toggleable Windows startup (starts quietly in the system tray), and registers clean removal under **Windows Settings → Apps → Installed Apps**.

> **Note:** The installer binary is unsigned. On first launch of a downloaded copy, Windows SmartScreen may show an unrecognized-app prompt (**More info → Run anyway**).

Silent install is also supported:

```powershell
.\Anagnosis-Setup-0.10.0-win-x64.exe --silent --launch
```

### Optional: install the Chrome / Edge extension (live in-page word highlighting)

The built Manifest V3 extension is included both at [`dist/anagnosis-chrome-ext/`](dist/anagnosis-chrome-ext/) in this repository and at `%LOCALAPPDATA%\Programs\Anagnosis\browser-extension\` after installation (or click **Open Chrome/Edge Extension Folder…** in the tray menu):

1. Open `chrome://extensions` or `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `browser-extension` (or `dist/anagnosis-chrome-ext`) folder.

## Reading controls

- **Start:** Hold left mouse button still on any word for 2 seconds (mint charging bar starts at 400 ms; moving earlier clicks or selects text normally), or press `Alt+Shift+R`.
- **4-way wheel while holding:** Push up and release to lock hands-free; pull down and release to pause and open controls; drag left/right to scrub (~1 word / 4 px); release in center to pause.
- **While locked:** Scroll wheel tunes sticky WPM (±25 WPM); first click anywhere pauses and swallows the click; second outside click or `Esc` dismisses; `Space` toggles lock; `ArrowLeft` / `ArrowRight` scrub; `ArrowUp` / `ArrowDown` adjust speed.
- **While paused:** Scroll over the card steps ±1 word; right-drag or drag the progress rail to scrub; click `◇` for speed presets, 1w/2w mode, dwell, punctuation, code handling, and ORP toggles; click outside or press `Esc` to dismiss.
- **Full reader window:** Right-click the Anagnosis tray icon and choose **Open Reader Window…** anytime to open `.txt`/`.md` files or paste text.

## Build from source (Windows)

Requires Node.js and Windows `.NET Framework` (`csc.exe`, built into Windows 10/11). The three vendored SIL OFL font files are included under `assets/fonts/`.

```sh
npm install
node scripts/package-speed-reader-win.mjs
```

This bundles the desktop popup, standalone reader window, and Chrome/Edge Manifest V3 extension, runs `scripts/release-scrub.mjs` to verify zero build-machine paths or secrets, and writes the single-file installer and `installer-receipt.json` under `dist/speed-reader-win/` plus the unpacked extension under `dist/anagnosis-chrome-ext/`.

To audit tracked repository files for machine or personal marks:

```sh
node scripts/release-scrub.mjs --tracked .
```
