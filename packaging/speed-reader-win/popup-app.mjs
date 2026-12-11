/**
 * Anagnosis Frameless Popup Bridge (`packaging/speed-reader-win/popup-app.mjs`).
 *
 * Mounts the shared RSVP speed-reader component and 21-palette colour engine
 * inside the pre-warmed frameless WebView2 popup controlled by the Windows tray host.
 */

import {
  ALL_COLOUR_SCHEMES,
  SCHEME_STORAGE_KEY,
  applySchemeToDocument,
  createLocalSchemeStore,
  gradientOf,
  resolveSchemeId,
} from "../../src/shared/speed-reader/colour-schemes.mjs";
import {
  findTokenIndexAtOffset,
  tokenizeRsvpText,
} from "../../src/shared/speed-reader/rsvp-core.mjs";
import {
  createLocalSettingsStore,
  createSpeedReaderController,
} from "../../src/shared/speed-reader/speed-reader-component.mjs";

const POPUP_WIDTH = 520;
const VIRTUAL_ORIGIN_X = 260;
const VIRTUAL_ORIGIN_Y = 120;

function postToHost(payload) {
  try {
    if (window.chrome?.webview?.postMessage) {
      window.chrome.webview.postMessage(payload);
      return;
    }
    if (window.webkit?.messageHandlers?.anagnosis?.postMessage) {
      window.webkit.messageHandlers.anagnosis.postMessage(JSON.stringify(payload));
    }
  } catch {
    /* headless or standalone test */
  }
}

export function mountPopupHost({
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  if (!doc || !win) return null;

  const surface = doc.getElementById("sr-popup-surface");
  const settingsStore = createLocalSettingsStore({ win });
  const schemeStore = createLocalSchemeStore({ win });

  let activeSchemeId = resolveSchemeId(schemeStore.load());
  let currentSpeaker = "Anagnosis";
  let screenOriginX = 0;
  let screenOriginY = 0;
  let virtualOriginY = VIRTUAL_ORIGIN_Y;
  let resizeObserver = null;
  let lastReportedHeight = 0;

  function applyPopupScheme(nextId, { persist = true } = {}) {
    const clean = resolveSchemeId(nextId);
    activeSchemeId = clean;
    const palette = applySchemeToDocument(doc, clean, { solidPopup: true });
    if (persist) schemeStore.save(clean);
    if (doc.body?.style) doc.body.style.background = palette.cardBg;
    if (doc.documentElement?.style) doc.documentElement.style.background = palette.cardBg;
    controller?.syncScheme?.(clean, palette.gradient);
    postToHost({
      type: "theme",
      schemeId: palette.id,
      cardBg: palette.cardBg,
      readAccent: palette.readAccent,
    });
    return palette;
  }

  function reportCardSize() {
    const card = doc.querySelector(".hl-rsvp");
    if (!card) return;
    const h = Math.max(148, Math.ceil(card.getBoundingClientRect().height || card.offsetHeight || 150));
    if (h !== lastReportedHeight) {
      lastReportedHeight = h;
      postToHost({ type: "resize", width: POPUP_WIDTH, height: h });
    }
  }

  function reportState(snapshot) {
    const st = snapshot || controller.getState();
    postToHost({
      type: "state",
      open: Boolean(st.open),
      state: st.open ? st.state : "closed",
      latched: Boolean(st.latched),
      wheelSector: st.wheelSector ?? null,
      drawerOpen: Boolean(st.drawerOpen),
      wpm: st.settings?.wpm ?? st.wpm ?? 300,
      mode: st.settings?.mode ?? st.mode ?? "1w",
    });
    win.requestAnimationFrame?.(() => reportCardSize());
  }

  const controller = createSpeedReaderController({
    document: doc,
    window: win,
    settingsStore,
    pauseOnBlur: false,
    ariaLabel: "Anagnosis speed reader",
    schemePicker: {
      schemes: ALL_COLOUR_SCHEMES,
      getSchemeId: () => activeSchemeId,
      setSchemeId: (nextId) => applyPopupScheme(nextId, { persist: true }),
      getGradient: (id) => gradientOf(id),
    },
    resolveSurface() {
      return null;
    },
    resolveSpeaker() {
      return currentSpeaker || "Anagnosis";
    },
    onSettingsChange() {
      reportState();
    },
    onStateChange(st) {
      reportState(st);
    },
    onClose() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      lastReportedHeight = 0;
      postToHost({ type: "closed" });
    },
  });

  applyPopupScheme(activeSchemeId, { persist: false });

  win.addEventListener?.("storage", (ev) => {
    if (ev?.key === SCHEME_STORAGE_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue);
        applyPopupScheme(typeof parsed === "string" ? parsed : parsed?.id, { persist: false });
      } catch {
        applyPopupScheme(ev.newValue, { persist: false });
      }
    }
  });

  function openPopupPayload(msg = {}) {
    const text = String(msg.text ?? "").trim();
    if (!text || !surface) {
      postToHost({ type: "closed" });
      return false;
    }

    // Re-read latest theme & settings from shared storage before opening
    const latestScheme = resolveSchemeId(schemeStore.load());
    if (latestScheme !== activeSchemeId) {
      applyPopupScheme(latestScheme, { persist: false });
    }
    controller.hydrateSettings(settingsStore.load());

    currentSpeaker = String(msg.speaker || "Anagnosis").trim().slice(0, 28) || "Anagnosis";
    surface.textContent = text;

    let startTokenIndex = 0;
    if (Number.isFinite(Number(msg.startTokenIndex)) && Number(msg.startTokenIndex) >= 0) {
      startTokenIndex = Math.trunc(Number(msg.startTokenIndex));
    } else if (Number.isFinite(Number(msg.charOffset)) && Number(msg.charOffset) >= 0) {
      const tokens = tokenizeRsvpText(text);
      startTokenIndex = Math.max(0, findTokenIndexAtOffset(tokens, Number(msg.charOffset)));
    }

    screenOriginX = Number(msg.holdScreenX) || 0;
    screenOriginY = Number(msg.holdScreenY) || 0;
    const screenTop = Number(msg.monitorTop) || 0;
    const screenBottom = Number(msg.monitorBottom) || 1080;
    if (screenOriginY - screenTop <= 28) {
      virtualOriginY = 10;
    } else if (screenBottom - screenOriginY <= 28) {
      virtualOriginY = 230;
    } else {
      virtualOriginY = VIRTUAL_ORIGIN_Y;
    }

    lastReportedHeight = 0;
    const opened = controller.openForElement(surface, {
      startTokenIndex,
      autoHold: Boolean(msg.autoHold),
      latched: Boolean(msg.latched),
      holdPointerId: 1,
      holdClientX: VIRTUAL_ORIGIN_X,
      holdClientY: virtualOriginY,
    });

    if (!opened) {
      postToHost({ type: "closed" });
      return false;
    }

    const card = doc.querySelector(".hl-rsvp");
    if (card && typeof win.ResizeObserver === "function") {
      if (resizeObserver) resizeObserver.disconnect();
      resizeObserver = new win.ResizeObserver(() => reportCardSize());
      resizeObserver.observe(card);
    }

    reportCardSize();
    reportState();
    return true;
  }

  function handleHostMessage(msg) {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "open") {
      openPopupPayload(msg);
      return;
    }

    if (msg.type === "dismiss") {
      controller.close();
      return;
    }

    if (msg.type === "pause") {
      controller.pause();
      reportState();
      return;
    }

    if (msg.type === "toggleLatch") {
      controller.toggleLatch();
      reportState();
      return;
    }

    if (msg.type === "globalRightClickLock") {
      controller.lock?.();
      reportState();
      return;
    }

    if (msg.type === "globalPointerMove") {
      const dx = (Number(msg.screenX) || 0) - screenOriginX;
      const dy = (Number(msg.screenY) || 0) - screenOriginY;
      const ev = new PointerEvent("pointermove", {
        clientX: VIRTUAL_ORIGIN_X + dx,
        clientY: virtualOriginY + dy,
        buttons: 1,
        button: 0,
        pointerId: 1,
        pointerType: "mouse",
        bubbles: true,
        cancelable: true,
      });
      win.dispatchEvent(ev);
      return;
    }

    if (msg.type === "globalPointerUp") {
      const dx = (Number(msg.screenX) || 0) - screenOriginX;
      const dy = (Number(msg.screenY) || 0) - screenOriginY;
      const ev = new PointerEvent(msg.canceled ? "pointercancel" : "pointerup", {
        clientX: VIRTUAL_ORIGIN_X + dx,
        clientY: virtualOriginY + dy,
        buttons: 0,
        button: 0,
        pointerId: 1,
        pointerType: "mouse",
        bubbles: true,
        cancelable: true,
      });
      win.dispatchEvent(ev);
      reportState();
      return;
    }

    if (msg.type === "globalWheel") {
      const card = doc.querySelector(".hl-rsvp");
      if (!card) return;
      const ev = new WheelEvent("wheel", {
        deltaY: Number(msg.deltaY) || 0,
        deltaX: Number(msg.deltaX) || 0,
        deltaMode: 0,
        shiftKey: Boolean(msg.shiftKey),
        bubbles: true,
        cancelable: true,
      });
      card.dispatchEvent(ev);
      reportState();
      return;
    }

    if (msg.type === "globalKey") {
      const key = String(msg.key || "");
      if (!key) return;
      const ev = new KeyboardEvent("keydown", {
        key,
        code: key === " " ? "Space" : key,
        shiftKey: Boolean(msg.shiftKey),
        bubbles: true,
        cancelable: true,
      });
      doc.dispatchEvent(ev);
      reportState();
    }
  }

  try {
    win.chrome?.webview?.addEventListener("message", (event) => {
      let data = event?.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      handleHostMessage(data);
    });
  } catch {
    /* non-WebView2 test environment */
  }

  const handle = {
    controller,
    open: openPopupPayload,
    applyScheme: (id) => applyPopupScheme(id, { persist: true }),
    handleHostMessage,
    getState: () => controller.getState(),
  };

  win.__anagnosisPopup = handle;
  postToHost({ type: "ready", settings: controller.getSettings(), schemeId: activeSchemeId });
  return handle;
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountPopupHost(), { once: true });
  } else {
    mountPopupHost();
  }
}
