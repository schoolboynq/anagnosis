/**
 * Anagnosis Chrome/Edge Content Script (`extension/src/content.mjs`).
 *
 * Mounts the shared RSVP speed-reader component directly on web pages for
 * DOM-exact word anchoring, source paragraph dimming, and live CSS Custom
 * Highlighting (`::highlight(hl-rsvp-word)`). 100% offline.
 */

import {
  DEFAULT_SPEED_READER_SETTINGS,
  sanitizeSpeedReaderSettings,
} from "../../src/shared/speed-reader/rsvp-core.mjs";
import { createSpeedReaderController } from "../../src/shared/speed-reader/speed-reader-component.mjs";

const ENABLED_KEY = "anagnosisEnabled";
const DISABLED_HOSTS_KEY = "anagnosisDisabledHosts";
const SETTINGS_KEY = "anagnosisSettings";

const INTERACTIVE_BLOCK_RE =
  "button, input, textarea, select, option, nav, [role='button'], [role='menu'], [role='menubar'], [role='tablist'], [contenteditable='true'], [contenteditable=''], .hl-rsvp";

const PROSE_CONTAINER_SELECTOR =
  "article, main, [role='article'], [data-message-author-role], .markdown, .markdown-body, .prose, blockquote, section";

const BLOCK_ELEMENT_SELECTOR = "p, li, blockquote, pre, dd, td, h1, h2, h3, h4, div, section, article, main";

function countWords(text) {
  const s = String(text ?? "").trim();
  if (!s) return 0;
  return s.split(/\s+/).filter(Boolean).length;
}

function injectBundledFonts() {
  if (document.getElementById("anagnosis-ext-fonts")) return;
  try {
    const sansUrl = chrome.runtime.getURL("fonts/instrument-sans.woff2");
    const serifUrl = chrome.runtime.getURL("fonts/instrument-serif.woff2");
    const monoUrl = chrome.runtime.getURL("fonts/geist-mono.woff2");
    const style = document.createElement("style");
    style.id = "anagnosis-ext-fonts";
    style.textContent = [
      `@font-face { font-family: "Instrument Sans"; src: url("${sansUrl}") format("woff2"); font-weight: 400 700; font-style: normal; font-display: swap; }`,
      `@font-face { font-family: "Instrument Serif"; src: url("${serifUrl}") format("woff2"); font-weight: 400; font-style: normal; font-display: swap; }`,
      `@font-face { font-family: "Geist Mono"; src: url("${monoUrl}") format("woff2"); font-weight: 400 600; font-style: normal; font-display: swap; }`,
    ].join("\n");
    (document.head || document.documentElement).append(style);
  } catch {
    /* ignore if runtime URL unavailable */
  }
}

function resolveWebPageSurface(target) {
  if (!target || typeof target.closest !== "function") return null;
  if (target.closest(INTERACTIVE_BLOCK_RE)) return null;

  const block = target.closest(BLOCK_ELEMENT_SELECTOR);
  if (!block || block === document.body || block === document.documentElement) {
    return null;
  }

  // Prefer enclosing article/message container when bounded so reading flows across paragraphs
  const prose = block.closest(PROSE_CONTAINER_SELECTOR);
  if (prose && prose !== document.body && prose !== document.documentElement) {
    const proseText = prose.textContent || "";
    if (proseText.length <= 45000 && countWords(proseText) >= 2) {
      return prose;
    }
  }

  // Otherwise climb up to a readable parent block containing at least a paragraph
  let best = block;
  let cur = block;
  for (let i = 0; i < 4 && cur && cur.parentElement; i += 1) {
    const parent = cur.parentElement;
    if (
      parent === document.body ||
      parent === document.documentElement ||
      parent.tagName === "HEADER" ||
      parent.tagName === "FOOTER" ||
      parent.tagName === "NAV"
    ) {
      break;
    }
    const txt = parent.textContent || "";
    const words = countWords(txt);
    if (words >= 2 && txt.length <= 35000) {
      best = parent;
      if (words >= 30) break;
    }
    cur = parent;
  }

  return countWords(best.textContent || "") >= 2 ? best : null;
}

function findPrimaryPageSurface() {
  const candidates = [
    document.querySelector("article"),
    document.querySelector("main"),
    document.querySelector("[role='main']"),
    document.querySelector("[role='article']"),
  ].filter(Boolean);

  for (const el of candidates) {
    const txt = el.textContent || "";
    if (countWords(txt) >= 5 && txt.length <= 60000) return el;
  }

  // Pick the largest readable text block on the page
  let best = null;
  let bestScore = 0;
  for (const el of document.querySelectorAll("p, section, div")) {
    if (el.closest("nav, header, footer, aside, [hidden]")) continue;
    const txt = (el.innerText || "").trim();
    const words = countWords(txt);
    if (words >= 15 && txt.length <= 40000 && words > bestScore) {
      best = el;
      bestScore = words;
    }
  }
  return best || document.body;
}

function createExtensionSettingsStore() {
  let cached = sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);
  return {
    load() {
      return cached;
    },
    save(next) {
      cached = sanitizeSpeedReaderSettings(next);
      try {
        chrome.storage.local.set({ [SETTINGS_KEY]: cached });
      } catch {
        /* ignore */
      }
      return cached;
    },
    flush() {},
    hydrate(next) {
      cached = sanitizeSpeedReaderSettings(next);
      return cached;
    },
  };
}

let controller = null;
const settingsStore = createExtensionSettingsStore();
const pageHost = window.location.hostname || "local-file";

let globalEnabled = true;
let disabledHosts = [];

function shouldBeActive() {
  return globalEnabled && !disabledHosts.includes(pageHost);
}

function syncControllerMount() {
  if (shouldBeActive()) {
    if (!controller) {
      injectBundledFonts();
      controller = createSpeedReaderController({
        document,
        window,
        settingsStore,
        // Arm 80 ms ahead of the OS tray host's 2,000 ms trigger so the tray app auto-yields cleanly
        armDelayMs: 1920,
        cardId: "anagnosis-ext-rsvp-overlay",
        ariaLabel: "Anagnosis speed reader",
        resolveSurface: resolveWebPageSurface,
        resolveSpeaker() {
          return pageHost.replace(/^www\./, "").slice(0, 24) || "Web page";
        },
      });
    }
  } else if (controller) {
    controller.destroy();
    controller = null;
  }
}

function readSelectionOrArticle() {
  if (!controller) {
    injectBundledFonts();
    controller = createSpeedReaderController({
      document,
      window,
      settingsStore,
      armDelayMs: 1920,
      cardId: "anagnosis-ext-rsvp-overlay",
      ariaLabel: "Anagnosis speed reader",
      resolveSurface: resolveWebPageSurface,
      resolveSpeaker() {
        return pageHost.replace(/^www\./, "").slice(0, 24) || "Web page";
      },
    });
  }

  const sel = window.getSelection?.();
  if (sel && sel.rangeCount > 0 && String(sel).trim().length >= 2) {
    const anchorNode = sel.anchorNode;
    const anchorEl = anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
    const surface = resolveWebPageSurface(anchorEl) || anchorEl?.parentElement;
    if (surface) {
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      return controller.openForElement(surface, {
        anchorY: rect.top || null,
        anchorTop: rect.top || null,
        anchorBottom: rect.bottom || null,
        latched: true,
      });
    }
  }

  const primary = findPrimaryPageSurface();
  if (primary) {
    return controller.openForElement(primary, { startTokenIndex: 0, latched: true });
  }
  return false;
}

try {
  chrome.storage.local.get([ENABLED_KEY, DISABLED_HOSTS_KEY, SETTINGS_KEY], (res) => {
    globalEnabled = res?.[ENABLED_KEY] !== false;
    disabledHosts = Array.isArray(res?.[DISABLED_HOSTS_KEY]) ? res[DISABLED_HOSTS_KEY] : [];
    if (res?.[SETTINGS_KEY]) {
      settingsStore.hydrate(res[SETTINGS_KEY]);
    }
    syncControllerMount();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[ENABLED_KEY]) {
      globalEnabled = changes[ENABLED_KEY].newValue !== false;
      syncControllerMount();
    }
    if (changes[DISABLED_HOSTS_KEY]) {
      disabledHosts = Array.isArray(changes[DISABLED_HOSTS_KEY].newValue)
        ? changes[DISABLED_HOSTS_KEY].newValue
        : [];
      syncControllerMount();
    }
    if (changes[SETTINGS_KEY]?.newValue) {
      const next = settingsStore.hydrate(changes[SETTINGS_KEY].newValue);
      controller?.hydrateSettings(next);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.type === "anagnosis:readNow") {
      const ok = readSelectionOrArticle();
      sendResponse({ ok: Boolean(ok) });
      return true;
    }
    if (msg.type === "anagnosis:status") {
      sendResponse({
        active: shouldBeActive(),
        host: pageHost,
        open: Boolean(controller?.isOpen()),
        settings: settingsStore.load(),
      });
      return true;
    }
    return false;
  });
} catch {
  /* ignore in non-extension contexts */
}
