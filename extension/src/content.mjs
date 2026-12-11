/**
 * Anagnosis Standalone Chrome/Edge Content Script (`extension/src/content.mjs`).
 *
 * Mounts the shared RSVP speed-reader component directly on web pages with:
 *   - Idempotent injection (works immediately on already-open tabs after install)
 *   - Host-page CSS isolation (applies active 21-palette tokens directly to the card)
 *   - Visible-text surface resolution (skips `<script>`, `<style>`, `<svg>`, hidden nodes)
 *   - Live CSS Custom Highlighting (`::highlight(hl-rsvp-word)`) and source dimming
 *   - Built-in detached fallback surface for tricky selections or Shadow DOM text
 */

import {
  ALL_COLOUR_SCHEMES,
  DEFAULT_SCHEME_ID,
  applySchemeToElement,
  computeSchemePalette,
  gradientOf,
  resolveSchemeId,
} from "../../src/shared/speed-reader/colour-schemes.mjs";
import {
  DEFAULT_SPEED_READER_SETTINGS,
  findTokenIndexAtOffset,
  sanitizeSpeedReaderSettings,
  tokenizeRsvpText,
} from "../../src/shared/speed-reader/rsvp-core.mjs";
import {
  collectTextNodeSpans,
  createSpeedReaderController,
} from "../../src/shared/speed-reader/speed-reader-component.mjs";

const ENABLED_KEY = "anagnosisEnabled";
const DISABLED_HOSTS_KEY = "anagnosisDisabledHosts";
const SETTINGS_KEY = "anagnosisSettings";
const SCHEME_KEY = "anagnosisScheme";

const INTERACTIVE_BLOCK_SELECTOR =
  "button, input, textarea, select, option, [role='button'], [role='menu'], [role='menubar'], [role='tablist'], [contenteditable='true'], [contenteditable=''], .hl-rsvp";

const PROSE_CONTAINER_SELECTOR =
  "[data-message-author-role], article, [role='article'], .markdown, .markdown-body, .prose, main, [role='main'], blockquote";

const BLOCK_ELEMENT_SELECTOR =
  "p, li, blockquote, pre, dd, td, th, h1, h2, h3, h4, h5, h6, div, section, article, main";

function countWords(text) {
  const s = String(text ?? "").trim();
  if (!s) return 0;
  return s.split(/\s+/).filter(Boolean).length;
}

function visibleProse(el) {
  if (!el) return "";
  try {
    return collectTextNodeSpans(el, document).fullText.trim();
  } catch {
    return String(el.innerText || el.textContent || "").trim();
  }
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
    /* ignore */
  }
}

function resolveWebPageSurface(target) {
  if (!target || typeof target.closest !== "function") return null;
  if (target.closest(INTERACTIVE_BLOCK_SELECTOR)) return null;
  if (target.closest("nav") && !target.closest("article, main")) return null;

  let block = target.closest(BLOCK_ELEMENT_SELECTOR);
  if (!block || block === document.body || block === document.documentElement) {
    // Support custom web components or direct inline wrappers with readable prose
    const fallback =
      target !== document.body && target !== document.documentElement && countWords(visibleProse(target)) >= 2
        ? target
        : target.parentElement &&
            target.parentElement !== document.body &&
            target.parentElement !== document.documentElement &&
            countWords(visibleProse(target.parentElement)) >= 2
          ? target.parentElement
          : null;
    if (!fallback) return null;
    block = fallback;
  }

  // Prefer enclosing bounded article/message/prose container so reading flows seamlessly across paragraphs
  const prose = block.closest(PROSE_CONTAINER_SELECTOR);
  if (prose && prose !== document.body && prose !== document.documentElement) {
    const proseText = visibleProse(prose);
    if (proseText.length <= 250000 && countWords(proseText) >= 2) {
      return prose;
    }
  }

  // Otherwise climb from clicked block up to a well-sized readable container
  let best = countWords(visibleProse(block)) >= 2 ? block : null;
  let cur = block;
  for (let i = 0; i < 6 && cur && cur.parentElement; i += 1) {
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
    const txt = visibleProse(parent);
    const words = countWords(txt);
    if (words >= 2 && txt.length <= 120000) {
      best = parent;
      if (words >= 35) break;
    }
    cur = parent;
  }

  return best;
}

function findPrimaryPageSurface() {
  const candidates = [
    ...document.querySelectorAll("article, [role='article'], main, [role='main'], .markdown-body, .prose"),
  ];

  for (const el of candidates) {
    const txt = visibleProse(el);
    if (countWords(txt) >= 5 && txt.length <= 250000) return el;
  }

  let best = null;
  let bestScore = 0;
  for (const el of document.querySelectorAll("section, div, p")) {
    if (el.closest("nav, header, footer, aside, [hidden], .hl-rsvp")) continue;
    const txt = visibleProse(el);
    const words = countWords(txt);
    if (words >= 12 && txt.length <= 120000 && words > bestScore) {
      best = el;
      bestScore = words;
    }
  }
  return best || (countWords(visibleProse(document.body)) >= 2 ? document.body : null);
}

function getDetachedFallbackSurface(text) {
  let node = document.getElementById("anagnosis-ext-virtual-surface");
  if (!node) {
    node = document.createElement("div");
    node.id = "anagnosis-ext-virtual-surface";
    node.style.cssText =
      "position:fixed;left:-99999px;top:0;width:520px;opacity:0;pointer-events:none;white-space:pre-wrap;";
    (document.body || document.documentElement).append(node);
  }
  node.textContent = String(text ?? "").trim();
  return node;
}

function bootAnagnosisExtension() {
  if (window.__anagnosisExtLoaded) return;
  window.__anagnosisExtLoaded = true;

  let controller = null;
  let globalEnabled = true;
  let disabledHosts = [];
  let activeSchemeId = DEFAULT_SCHEME_ID;
  const pageHost = window.location.hostname || "local-file";

  let cachedSettings = sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);
  const settingsStore = {
    load() {
      return cachedSettings;
    },
    save(next) {
      cachedSettings = sanitizeSpeedReaderSettings(next);
      try {
        chrome.storage.local.set({ [SETTINGS_KEY]: cachedSettings });
      } catch {
        /* ignore */
      }
      return cachedSettings;
    },
    flush() {},
    hydrate(next) {
      cachedSettings = sanitizeSpeedReaderSettings(next);
      return cachedSettings;
    },
  };

  function syncArmAccent() {
    try {
      const p = computeSchemePalette(activeSchemeId);
      document.documentElement?.style?.setProperty("--anagnosis-arm-mint", p.mint);
    } catch {
      /* ignore */
    }
  }

  function setScheme(nextId, { persist = true } = {}) {
    activeSchemeId = resolveSchemeId(nextId);
    syncArmAccent();
    if (persist) {
      try {
        chrome.storage.local.set({ [SCHEME_KEY]: activeSchemeId });
      } catch {
        /* ignore */
      }
    }
    const card = document.getElementById("anagnosis-ext-rsvp-overlay");
    if (card) applySchemeToElement(card, activeSchemeId);
    controller?.syncScheme?.(activeSchemeId, gradientOf(activeSchemeId));
  }

  function createMountedController() {
    injectBundledFonts();
    syncArmAccent();
    return createSpeedReaderController({
      document,
      window,
      settingsStore,
      // Arm 80 ms ahead of the optional Windows tray host's 2,000 ms trigger so the tray auto-yields cleanly
      armDelayMs: 1920,
      jitterPx: 5,
      cardId: "anagnosis-ext-rsvp-overlay",
      ariaLabel: "Anagnosis speed reader",
      schemePicker: {
        schemes: ALL_COLOUR_SCHEMES,
        getSchemeId: () => activeSchemeId,
        setSchemeId: (id) => setScheme(id, { persist: true }),
        getGradient: (id) => gradientOf(id),
      },
      onCardMounted(card) {
        applySchemeToElement(card, activeSchemeId);
      },
      resolveSurface: resolveWebPageSurface,
      resolveSpeaker() {
        return pageHost.replace(/^www\./, "").slice(0, 24) || "Web page";
      },
    });
  }

  function shouldBeActive() {
    return globalEnabled && !disabledHosts.includes(pageHost);
  }

  function syncControllerMount() {
    if (shouldBeActive()) {
      if (!controller) controller = createMountedController();
    } else if (controller) {
      controller.destroy();
      controller = null;
    }
  }

  function readSelectionOrArticle(explicitSelection = "") {
    if (!controller) controller = createMountedController();

    const sel = window.getSelection?.();
    const selStr = String(explicitSelection || sel || "").trim();

    if (sel && sel.rangeCount > 0 && selStr.length >= 2) {
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const anchorNode = range.startContainer;
      const anchorEl = anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
      const surface = resolveWebPageSurface(anchorEl);

      if (surface && selStr.length <= 200) {
        // Short selection inside prose -> open enclosing prose at the exact selected word
        const { fullText, spans } = collectTextNodeSpans(surface, document);
        const seg = spans.find((s) => s.node === anchorNode || anchorNode?.contains?.(s.node));
        const charOff = seg ? seg.start + (range.startOffset || 0) : fullText.indexOf(selStr);
        const tokens = tokenizeRsvpText(fullText);
        const startTokenIndex = charOff >= 0 ? Math.max(0, findTokenIndexAtOffset(tokens, charOff)) : 0;
        const ok = controller.openForElement(surface, {
          startTokenIndex,
          anchorY: rect.top || null,
          anchorTop: rect.top || null,
          anchorBottom: rect.bottom || null,
          latched: true,
        });
        if (ok) return true;
      }

      // Multi-paragraph selection or complex DOM -> read exact selected text cleanly
      const virtualSurface = getDetachedFallbackSurface(selStr);
      return controller.openForElement(virtualSurface, {
        startTokenIndex: 0,
        anchorY: rect.top || 120,
        anchorTop: rect.top || 120,
        anchorBottom: rect.bottom || 150,
        latched: true,
      });
    }

    if (selStr.length >= 2) {
      const virtualSurface = getDetachedFallbackSurface(selStr);
      return controller.openForElement(virtualSurface, { startTokenIndex: 0, latched: true });
    }

    const primary = findPrimaryPageSurface();
    if (primary) {
      return controller.openForElement(primary, { startTokenIndex: 0, latched: true });
    }
    return false;
  }

  try {
    chrome.storage.local.get([ENABLED_KEY, DISABLED_HOSTS_KEY, SETTINGS_KEY, SCHEME_KEY], (res) => {
      globalEnabled = res?.[ENABLED_KEY] !== false;
      disabledHosts = Array.isArray(res?.[DISABLED_HOSTS_KEY]) ? res[DISABLED_HOSTS_KEY] : [];
      if (res?.[SETTINGS_KEY]) settingsStore.hydrate(res[SETTINGS_KEY]);
      if (res?.[SCHEME_KEY]) activeSchemeId = resolveSchemeId(res[SCHEME_KEY]);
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
      if (changes[SCHEME_KEY]?.newValue) {
        setScheme(changes[SCHEME_KEY].newValue, { persist: false });
      }
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return false;
      if (msg.type === "anagnosis:readNow") {
        const ok = readSelectionOrArticle(msg.selectionText || "");
        sendResponse({ ok: Boolean(ok) });
        return true;
      }
      if (msg.type === "anagnosis:status") {
        sendResponse({
          active: shouldBeActive(),
          host: pageHost,
          open: Boolean(controller?.isOpen()),
          settings: settingsStore.load(),
          schemeId: activeSchemeId,
        });
        return true;
      }
      return false;
    });
  } catch {
    // Allow direct mounting in automated browser tests without chrome.storage
    syncControllerMount();
  }

  window.__anagnosisExtDebug = {
    getController: () => controller,
    readSelectionOrArticle,
    setScheme: (id) => setScheme(id, { persist: false }),
  };
}

bootAnagnosisExtension();
