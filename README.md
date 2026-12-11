<p align="center">
  <img src="docs/assets/banner.svg" alt="Anagnosis — Offline RSVP speed reader" width="100%">
</p>

<p align="center">
  <a href="#install"><img src="https://img.shields.io/badge/version-0.12.1-a4dfc0?style=flat-square&labelColor=101c22" alt="Version 0.12.1"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-dcc68e?style=flat-square&labelColor=101c22" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/offline-zero%20network%20%C2%B7%20zero%20telemetry-9cc6d8?style=flat-square&labelColor=101c22" alt="100% Offline">
  <a href="#option-1-chrome--edge-extension-standalone"><img src="https://img.shields.io/badge/Chrome%20%2F%20Edge-MV3%20Standalone-a4dfc0?style=flat-square&labelColor=101c22" alt="Chrome / Edge MV3"></a>
  <a href="#option-2-windows-background-tray-app"><img src="https://img.shields.io/badge/Windows%2010%2F11-x64%20Tray%20App-a4dfc0?style=flat-square&labelColor=101c22" alt="Windows 10/11 x64"></a>
  <a href="#option-3-linux-desktop--tray-app"><img src="https://img.shields.io/badge/Linux-.deb%20%26%20.tar.gz-a4dfc0?style=flat-square&labelColor=101c22" alt="Linux .deb and .tar.gz"></a>
</p>

**Anagnosis** is an offline RSVP (rapid serial visual presentation) speed reader built for reading long-form agent output, technical docs, and web articles fast. Words appear one or two at a time anchored to your eye's optimal recognition point (ORP) so you read straight through dense prose without eye movement — while code blocks and tables automatically pause as semantic sentinel cards.

Use the **Chrome / Edge extension completely standalone** on any operating system (Windows, macOS, Linux, ChromeOS), or install the **Windows** or **Linux** Background Tray App so the same compact RSVP pop-up works system-wide across both web pages and desktop harnesses (VS Code, terminals, chat clients, and native apps).

---

<p align="center">
  <img src="docs/assets/preview-popup.svg" alt="Anagnosis RSVP popup, controls drawer, sentinel cards, and 21 WCAG AA+ themes" width="100%">
</p>

---

## Install

Choose either standalone install — or run both together (when both are installed on Windows, the tray app automatically detects the browser extension on active web tabs and yields cleanly so pop-ups never duplicate).

| | Chrome / Edge Extension *(Standalone)* | Windows Background Tray App | Linux Desktop & Tray App |
| --- | --- | --- | --- |
| **Platforms** | Windows, macOS, Linux, ChromeOS | Windows 10 / 11 (x64) | Debian, Ubuntu, Fedora, Arch, Mint (`x86_64` & `arm64`) |
| **Where it works** | Any web page + built-in Scratchpad Reader tab | System-wide: web pages **and** desktop harnesses | System-wide (X11 hold + hotkey, Wayland instant IPC shortcut) + full Reader Window |
| **Desktop app required?** | **No — 100% standalone** | Self-contained single `.exe` (bundles extension) | `.deb` or portable `.tar.gz` (bundles extension) |
| **Download** | [`Anagnosis-Chrome-Extension-0.12.1.zip`](dist/anagnosis-chrome-ext/Anagnosis-Chrome-Extension-0.12.1.zip) | [`Anagnosis-Setup-0.12.1-win-x64.exe`](dist/speed-reader-win/Anagnosis-Setup-0.12.1-win-x64.exe) | [`anagnosis_0.12.1_all.deb`](dist/speed-reader-linux/anagnosis_0.12.1_all.deb) · [`Anagnosis-0.12.1-linux.tar.gz`](dist/speed-reader-linux/Anagnosis-0.12.1-linux.tar.gz) |
| **Checksum receipt** | [`extension-receipt.json`](dist/anagnosis-chrome-ext/extension-receipt.json) | [`installer-receipt.json`](dist/speed-reader-win/installer-receipt.json) | [`linux-receipt.json`](dist/speed-reader-linux/linux-receipt.json) |

### Option 1: Chrome / Edge Extension (Standalone)

Works in Google Chrome, Microsoft Edge, Brave, Arc, and Vivaldi with zero desktop app required. See [`extension/README.md`](extension/README.md) for full details.

1. Download [`dist/anagnosis-chrome-ext/Anagnosis-Chrome-Extension-0.12.1.zip`](dist/anagnosis-chrome-ext/Anagnosis-Chrome-Extension-0.12.1.zip) and unzip it to a folder you want to keep.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

The extension activates automatically on already-open tabs right after installation (no reload needed), adds a **Read with Anagnosis** right-click menu item, binds `Alt+Shift+R`, and includes an offline **Scratchpad Reader** tab for pasting text or dropping `.txt` / `.md` files.

### Option 2: Windows Background Tray App

Runs silently in the Windows System Tray (toggleable auto-start with Windows, per-user install under `%LOCALAPPDATA%\Programs\Anagnosis`, no admin rights required).

1. Download and run [`dist/speed-reader-win/Anagnosis-Setup-0.12.1-win-x64.exe`](dist/speed-reader-win/Anagnosis-Setup-0.12.1-win-x64.exe).
2. Leave **"Also install the Chrome / Edge browser extension at the same time"** checked if you want native in-page highlighting too — setup detects Chrome, Edge, or Brave, copies the extension folder path to your clipboard, and opens `chrome://extensions` with a 3-click guided finish card.
3. Hold any word still for 2 seconds in a browser, editor, terminal, or chat app — or press `Alt+Shift+R` — to launch the frameless topmost pop-up right over what you are reading.

> **SmartScreen note:** The Windows installer is unsigned. On first launch of a downloaded copy, Windows SmartScreen may show an unrecognized-app prompt (**More info → Run anyway**).

Silent install is also supported (pass `--no-extension` to opt out, or `--install-extension --open-browser --browser=chrome` to also launch the browser extensions page):

```powershell
.\Anagnosis-Setup-0.12.1-win-x64.exe --silent --launch
```

### Option 3: Linux Desktop & Tray App

Native offline GTK3 + WebKit2GTK (`4.1` with automatic `4.0` fallback) desktop reader and frameless topmost pop-up with System Tray icon, Unix domain socket IPC, bundled Chrome/Edge extension, and Chromium `--app` fallback on minimal systems. Works on both `x86_64` and `arm64`.

**Debian / Ubuntu / Pop!\_OS / Linux Mint (`.deb`):**

```sh
sudo apt install ./dist/speed-reader-linux/anagnosis_0.12.1_all.deb
```

**Any Linux distro — per-user install under `~/.local` (no `sudo` required):**

```sh
tar -xzf Anagnosis-0.12.1-linux.tar.gz
cd anagnosis-0.12.1-linux
./install.sh
```

`install.sh` installs the CLI (`anagnosis`), `.desktop` launcher, icons, optional login autostart, optional GNOME `Alt+Shift+R` shortcut, and optional Chrome/Chromium/Brave/Edge extension onboarding. For native WebKit2GTK pop-ups on non-Debian distros, install:

- **Fedora:** `sudo dnf install python3-gobject gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3 at-spi2-core xclip`
- **Arch Linux:** `sudo pacman -S python-gobject gtk3 webkit2gtk-4.1 libayatana-appindicator at-spi2-core xclip`

**X11 vs Wayland:**
- **X11:** Built-in global `Alt+Shift+R` hotkey and 2-second still left-button hold (AT-SPI2 text under cursor or active PRIMARY selection/clipboard).
- **Wayland:** Bind `Alt+Shift+R` in your desktop shortcut settings (GNOME, KDE, Hyprland, Sway) to `anagnosis --selection` (GNOME users can let `install.sh` bind it automatically) to pop up the pre-warmed reader in `< 20 ms` on any highlighted or copied text.
- **Browser extension:** Run `anagnosis --install-extension` anytime to copy the bundled extension path and open `chrome://extensions` for native 2-second hold & live highlighting on both X11 and Wayland.

---

## Controls & 4-Way Wheel

<p align="center">
  <img src="docs/assets/wheel-diagram.svg" alt="Anagnosis 4-way directional wheel controls" width="100%">
</p>

| Context | Input | Action |
| --- | --- | --- |
| **Start reading** | Hold left button still `2 s` on a word | Quiet mint charging bar from `400 ms` → pops up reading from that exact word *(moving earlier clicks/selects text normally)* |
| **Instant start** | `Alt+Shift+R` *(or right-click in Chrome/Edge)* | Pops up reader for active selection, text under cursor, main article, or clipboard |
| **While holding** | **Right-click** | **Lock-In** hands-free reading *(mint at rest; suppresses context menu and blocks text selection)* |
| **While holding** | Pull `↓` + release | Pause + open downward **Controls drawer** |
| **While holding** | Drag `←` / `→` | Live gold word-by-word scrub (`~1 word / 4 px`, return to center resumes; text highlighting blocked) |
| **While holding** | Release without locking | Pause on the current word |
| **While reading / locked** | Scroll wheel / `↑` `↓` | Tune sticky WPM (`±25 WPM` per detent, `Shift` = `±10 WPM`, saved automatically) |
| **While locked** | `Space` / first outside click / `Esc` | `Space` toggles lock · first click anywhere pauses & swallows · second outside click or `Esc` dismisses |
| **While paused** | Scroll over card / right-drag / `←` `→` | Step `±1 word` (`Shift + ←/→` steps `±10`), drag progress rail, or click `◇` for Controls |
| **Live mode switch** | `1` / `2` | Switch between 1-word and smart 2-word phrase chunking without breaking lock |

---

## Highlights

- **21 WCAG AA+ Perceptual Colour Schemes:** Ships with Default (Mint) plus 20 curated 5-stop palettes (`Red horizon`, `Kyoto dusk`, `Kelp forest`, `Indigo hour`, `Tottori dunes`, `Aurora field`, `Shrine gate`, and more) with enforced `>= 5.2:1` accent contrast, `>= 10.5:1` primary ink contrast, and guaranteed reading-vs-scrub colour separation.
- **Sentinel Cards for Code & Tables:** Fenced code blocks and Markdown pipe tables collapse into semantic `[CODE · lang]` / `[TABLE]` cards that auto-pause on arrival instead of flashing syntax punctuation word by word.
- **Adaptive Technical Dwell:** Long URLs, file paths, git SHAs, and UUIDs condense cleanly into Geist Mono on the stage while showing the full string in the whisper lane, with extra dwell on clauses, sentences, numbers, and technical identifiers.
- **100% Offline & Zero Telemetry:** Vendored SIL OFL typefaces (`Instrument Sans`, `Instrument Serif`, `Geist Mono`), local-only storage, zero network requests, and automated `release-scrub.mjs` verification.

---

## Project structure

```text
anagnosis/
├── assets/fonts/                  # Vendored SIL OFL 1.1 typefaces (woff2)
├── docs/assets/                   # Crisp SVG hero banner, preview, and wheel diagram
├── extension/                     # Standalone Chrome / Edge Manifest V3 extension source
│   ├── manifest.json
│   ├── README.md
│   └── src/                       # background.mjs, content.mjs, popup.*, reader.mjs
├── packaging/
│   ├── speed-reader-win/          # Native Windows tray host, UIA extractor, WebView2 popup & setup
│   └── speed-reader-linux/        # Linux GTK3/WebKit2GTK tray host, X11/Wayland triggers & install.sh
├── scripts/
│   ├── build-extension.mjs        # Cross-platform extension & ZIP builder (Node.js only)
│   ├── package-speed-reader-linux.mjs # Cross-platform Linux .tar.gz & .deb packager (Node.js only)
│   ├── package-speed-reader-win.mjs   # Windows installer + extension bundler
│   └── release-scrub.mjs          # Build-machine, path, and secret leak auditor
├── src/shared/speed-reader/       # Shared core: rsvp-core, speed-reader-component, colour-schemes, CSS
├── tests/anagnosis.test.mjs       # Node built-in test suite (npm test)
└── dist/                          # Ready-to-install Windows .exe, Linux .deb/.tar.gz & Chrome/Edge .zip
```

---

## Build from source & test

Requires **Node.js 20+**.

```sh
npm install
npm test
```

### Build the standalone Chrome / Edge extension *(Windows, macOS, or Linux)*

```sh
npm run build:extension
```

Outputs the unpacked extension, standalone `.zip`, and SHA-256 `extension-receipt.json` under `dist/anagnosis-chrome-ext/`.

### Build the Linux release (`.tar.gz` + `.deb`, *Windows, macOS, or Linux*)

```sh
npm run build:linux
```

Outputs `Anagnosis-<version>-linux.tar.gz`, `anagnosis_<version>_all.deb`, and SHA-256 `linux-receipt.json` under `dist/speed-reader-linux/`.

### Build the Windows installer + extension *(Windows 10 / 11)*

Uses Windows' built-in `.NET Framework 4.8` compiler (`csc.exe`) and Microsoft Edge WebView2 SDK:

```sh
npm run build:win
```

### Audit for leaks

```sh
npm run scrub
```

---

## License & third-party notices

Released under the [MIT License](LICENSE). Third-party typeface and build-tool notices are documented in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
