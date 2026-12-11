# Anagnosis — Standalone Chrome / Edge Extension

Read articles, docs, and long-form output directly on any web page using RSVP (rapid serial visual presentation) with live in-page word highlighting, 21 WCAG AA+ colour schemes, sentinel cards for code and tables, and a built-in Scratchpad Reader — **100% offline, with zero desktop app required**.

Works on **Windows, macOS, Linux, and ChromeOS** in Google Chrome, Microsoft Edge, Brave, Arc, and Vivaldi.

## Install (standalone, 30 seconds)

1. Download [`Anagnosis-Chrome-Extension-0.11.0.zip`](../dist/anagnosis-chrome-ext/Anagnosis-Chrome-Extension-0.11.0.zip) and unzip it anywhere you want to keep it.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

The extension automatically activates on already-open tabs right after installation — no tab reload needed.

## How to use

- **Hold-to-read:** Hold the left mouse button completely still on any word for 2 seconds to pop up Anagnosis right over that paragraph with live word highlighting.
- **Keyboard shortcut:** Press `Alt+Shift+R` to read your current selection or the page's main article.
- **Right-click menu:** Highlight text (or right-click anywhere on a page) and choose **Read with Anagnosis**.
- **Scratchpad Reader:** Click the Anagnosis toolbar icon → **Open Scratchpad Reader** to paste text or drop `.txt` / `.md` files offline inside a browser tab.

## Permissions & privacy

- `storage`: saves your WPM, mode, theme, and paused-site list locally in `chrome.storage.local`.
- `activeTab` & `scripting`: attaches the reader overlay to open web tabs immediately on install or when triggered.
- `contextMenus`: adds the **Read with Anagnosis** right-click action.
- **Zero network requests, zero analytics, zero external servers.**

## Build from source (Windows, macOS, or Linux)

Requires Node.js only:

```sh
npm install
npm run build:extension
```

Outputs the unpacked extension, standalone `.zip`, and SHA-256 `extension-receipt.json` under `dist/anagnosis-chrome-ext/`.
