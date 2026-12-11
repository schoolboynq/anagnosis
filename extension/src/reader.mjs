/**
 * Anagnosis Extension Standalone Scratchpad Reader (`extension/src/reader.mjs`).
 *
 * Mounts the full Anagnosis offline reader inside a dedicated browser tab
 * (`chrome-extension://<id>/reader.html`) backed by `chrome.storage.local`
 * so the Chrome/Edge extension is 100% standalone on Windows, macOS, and Linux.
 */

import {
  DEFAULT_SCHEME_ID,
  resolveSchemeId,
} from "../../src/shared/speed-reader/colour-schemes.mjs";
import {
  DEFAULT_SPEED_READER_SETTINGS,
  sanitizeSpeedReaderSettings,
} from "../../src/shared/speed-reader/rsvp-core.mjs";
import { mountStandaloneSpeedReaderApp } from "../../packaging/speed-reader-win/standalone-app.mjs";

const SETTINGS_KEY = "anagnosisSettings";
const SCHEME_KEY = "anagnosisScheme";

async function bootExtensionReader() {
  let cachedSettings = sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);
  let cachedScheme = DEFAULT_SCHEME_ID;

  try {
    const stored = await chrome.storage.local.get([SETTINGS_KEY, SCHEME_KEY]);
    if (stored?.[SETTINGS_KEY]) cachedSettings = sanitizeSpeedReaderSettings(stored[SETTINGS_KEY]);
    if (stored?.[SCHEME_KEY]) cachedScheme = resolveSchemeId(stored[SCHEME_KEY]);
  } catch {
    /* ignore */
  }

  const settingsStore = {
    load: () => cachedSettings,
    save(next) {
      cachedSettings = sanitizeSpeedReaderSettings(next);
      try { chrome.storage.local.set({ [SETTINGS_KEY]: cachedSettings }); } catch {}
      return cachedSettings;
    },
    flush() {},
  };

  const schemeStore = {
    load: () => cachedScheme,
    save(id) {
      cachedScheme = resolveSchemeId(id);
      try { chrome.storage.local.set({ [SCHEME_KEY]: cachedScheme }); } catch {}
      return cachedScheme;
    },
  };

  const app = mountStandaloneSpeedReaderApp({ settingsStore, schemeStore });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[SETTINGS_KEY]?.newValue) {
        cachedSettings = sanitizeSpeedReaderSettings(changes[SETTINGS_KEY].newValue);
        app?.controller?.hydrateSettings(cachedSettings);
      }
      if (changes[SCHEME_KEY]?.newValue) {
        cachedScheme = resolveSchemeId(changes[SCHEME_KEY].newValue);
        app?.applyScheme?.(cachedScheme);
      }
    });
  } catch {
    /* ignore */
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void bootExtensionReader(), { once: true });
} else {
  void bootExtensionReader();
}
