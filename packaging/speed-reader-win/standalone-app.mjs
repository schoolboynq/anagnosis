/**
 * Anagnosis Standalone Offline Windows Application Shell (`packaging/speed-reader-win/standalone-app.mjs`).
 *
 * Mounts the shared RSVP speed-reader component (`src/shared/speed-reader/speed-reader-component.mjs`
 * and `rsvp-core.mjs`) inside an offline desktop document reader.
 *
 * Capabilities:
 *   - Paste text directly (Ctrl+V anywhere on window, or via Paste / Edit drawer)
 *   - Open plain-text / Markdown files (.txt, .md, .markdown, .log) via Open dialog,
 *     drag-and-drop from File Explorer, or CLI file path passed to Anagnosis.exe
 *   - Load text from the clipboard
 *   - Full RSVP directional wheel controls: 2,000 ms stillness press-point
 *     word start anywhere in the rendered document, 4-way post-engagement wheel
 *     (UP = hands-free Lock-In, DOWN = Pause + Controls drawer, LEFT/RIGHT = 1 word / 4 px
 *     scrub), contextual scroll wheel (±25 WPM in LOCKED/ENGAGED, ±1 word while PAUSED),
 *     1w & 2w smart modes, 36% ORP reticle, adaptive dwell, and offline persisted settings.
 */

import {
  buildRsvpUnits,
  estimateRemainingMs,
  formatRemainingTime,
  tokenizeRsvpText,
} from "../../src/shared/speed-reader/rsvp-core.mjs";
import {
  createLocalSettingsStore,
  createSpeedReaderController,
} from "../../src/shared/speed-reader/speed-reader-component.mjs";

export const DOC_STORAGE_KEY = "anagnosis.speed-reader.standalone-doc.v1";
export const DOC_RESUME_STORAGE_KEY = "anagnosis.speed-reader.standalone-resume.v1";

export const DEFAULT_WELCOME_TITLE = "Offline Quick-Start Guide";
export const DEFAULT_WELCOME_TEXT = [
  "# Anagnosis — Offline Desktop Edition",
  "",
  "Hold the left mouse button completely still on any word in this document for two full seconds. The frosted obsidian speed-reader stage pops up directly over the text and begins reading from that exact word.",
  "",
  "Once engaged, move the mouse while holding the left button to use the 4-way wheel: push UP and release to Lock-In hands-free, pull DOWN and release to pause with the controls drawer open, or drag LEFT/RIGHT to scrub word by word (~1 word per 4 pixels). While LOCKED or engaged, roll the scroll wheel up or down to tune reading speed (±25 WPM per detent between 100 and 1000 WPM, saved stickily); while PAUSED over the lens, the scroll wheel steps ±1 word. Release in the center to pause, click anywhere to pause from LOCKED (second outside click or Esc dismisses), or right-drag to scrub.",
  "",
  "Because the arming gate requires two seconds of complete stillness before activating, normal clicking and dragging never fights ordinary text selection. You can open any plain-text or Markdown file with Ctrl+O (or drag and drop it onto this window), paste from the clipboard with Ctrl+V anywhere, switch between 1-word and 2-word smart phrase chunking, and tune adaptive punctuation and technical-token dwell — 100% offline, with no account and no network.",
].join("\n");

/**
 * Render plain text or Markdown into structured DOM paragraphs inside `container`
 * while inserting `\n\n` text nodes between blocks so `collectTextNodeSpans`
 * preserves exact document-wide paragraph boundaries and press-point word offsets.
 */
export function renderDocumentIntoSurface(doc, container, rawText) {
  container.textContent = "";
  const normalized = String(rawText ?? "").replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    const empty = doc.createElement("p");
    empty.className = "sr-para";
    empty.textContent = "Paste text (Ctrl+V) or open a .txt / .md file to begin speed-reading.";
    container.append(empty);
    return;
  }

  // Split into fenced code blocks and paragraph blocks
  const blocks = [];
  const fenceRe = /(^|\n)(`{3,}[^\n]*\n[\s\S]*?\n`{3,})(?=\n|$)/g;
  let cursor = 0;
  for (let m = fenceRe.exec(normalized); m; m = fenceRe.exec(normalized)) {
    const start = m.index + m[1].length;
    if (start > cursor) {
      const prose = normalized.slice(cursor, start).trim();
      if (prose) {
        for (const p of prose.split(/\n{2,}/)) {
          if (p.trim()) blocks.push({ kind: "prose", text: p.trim() });
        }
      }
    }
    blocks.push({ kind: "code", text: m[2] });
    cursor = start + m[2].length;
  }
  if (cursor < normalized.length) {
    const tail = normalized.slice(cursor).trim();
    if (tail) {
      for (const p of tail.split(/\n{2,}/)) {
        if (p.trim()) blocks.push({ kind: "prose", text: p.trim() });
      }
    }
  }

  blocks.forEach((blk, idx) => {
    if (idx > 0) {
      container.append(doc.createTextNode("\n\n"));
    }
    if (blk.kind === "code") {
      const pre = doc.createElement("pre");
      pre.className = "sr-codeblock";
      pre.textContent = blk.text;
      container.append(pre);
    } else if (/^#{1,3}\s+\S/.test(blk.text) && !blk.text.includes("\n")) {
      const h = doc.createElement("h2");
      h.className = "sr-heading";
      h.textContent = blk.text.replace(/^#{1,3}\s+/, "");
      container.append(h);
    } else {
      const p = doc.createElement("p");
      p.className = "sr-para";
      p.textContent = blk.text;
      container.append(p);
    }
  });
}

export function mountStandaloneSpeedReaderApp({
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  if (!doc || !win) return null;

  const $ = (id) => doc.getElementById(id);
  const ui = {
    docTitle: $("sr-doc-title"),
    docStats: $("sr-doc-stats"),
    prefsPill: $("sr-prefs-pill"),
    fileInput: $("sr-file-input"),
    btnOpen: $("sr-btn-open"),
    btnClipboard: $("sr-btn-clipboard"),
    btnPasteDrawer: $("sr-btn-paste-drawer"),
    btnRead: $("sr-btn-read"),
    banner: $("sr-banner"),
    pasteDrawer: $("sr-paste-drawer"),
    pasteInput: $("sr-paste-input"),
    btnClear: $("sr-btn-clear"),
    btnApplyPaste: $("sr-btn-apply-paste"),
    docBody: $("sr-document-body"),
    dropVeil: $("sr-drop-veil"),
  };

  let currentDoc = {
    title: DEFAULT_WELCOME_TITLE,
    text: DEFAULT_WELCOME_TEXT,
    resumeTokenIndex: 0,
  };

  let bannerTimer = null;
  function flashBanner(msg) {
    if (!ui.banner) return;
    if (bannerTimer) win.clearTimeout(bannerTimer);
    if (!msg) {
      ui.banner.hidden = true;
      ui.banner.textContent = "";
      return;
    }
    ui.banner.textContent = msg;
    ui.banner.hidden = false;
    bannerTimer = win.setTimeout(() => {
      ui.banner.hidden = true;
    }, 3600);
  }

  const settingsStore = createLocalSettingsStore({ win });
  let lastSavedResumeToken = -1;

  function saveResumeOffsetOnly(nextResumeIdx) {
    const cleanIdx = Math.max(0, Math.trunc(Number(nextResumeIdx) || 0));
    currentDoc.resumeTokenIndex = cleanIdx;
    if (cleanIdx === lastSavedResumeToken) return;
    lastSavedResumeToken = cleanIdx;
    try {
      win.localStorage?.setItem(
        DOC_RESUME_STORAGE_KEY,
        JSON.stringify({
          title: currentDoc.title,
          resumeTokenIndex: cleanIdx,
        }),
      );
    } catch {
      /* quota or private mode */
    }
  }

  function snapshotResumeFromController() {
    if (!controller.isOpen()) return;
    const st = controller.getState();
    if (st.currentUnit && typeof st.currentUnit.firstTokenIndex === "number") {
      const nextIdx = st.state === "done" ? 0 : st.currentUnit.firstTokenIndex;
      saveResumeOffsetOnly(nextIdx);
    }
  }

  const controller = createSpeedReaderController({
    document: doc,
    window: win,
    settingsStore,
    resolveSurface(target) {
      if (!target || typeof target.closest !== "function") return null;
      return target.closest("#sr-document-body");
    },
    onOpen() {
      const scroller = doc.getElementById("sr-main");
      const savedTop = scroller ? scroller.scrollTop : 0;
      return (closingSnapshot) => {
        if (closingSnapshot && typeof closingSnapshot.tokenIndex === "number") {
          saveResumeOffsetOnly(closingSnapshot.tokenIndex);
        } else {
          snapshotResumeFromController();
        }
        if (scroller && Math.abs(scroller.scrollTop - savedTop) > 0) {
          scroller.scrollTop = savedTop;
        }
      };
    },
    onSettingsChange() {
      snapshotResumeFromController();
      updateMetaBar();
    },
    onClose() {
      updateReadButtonLabel();
    },
  });

  // Write full document text ONLY on document load; persist lightweight ~60-byte
  // resume offset ONLY on discrete pause/blur/close transitions (zero 400 ms timer writes).
  function saveCurrentDoc() {
    lastSavedResumeToken = currentDoc.resumeTokenIndex;
    try {
      win.localStorage?.setItem(
        DOC_STORAGE_KEY,
        JSON.stringify({
          title: currentDoc.title,
          text: currentDoc.text,
          resumeTokenIndex: currentDoc.resumeTokenIndex,
        }),
      );
      win.localStorage?.setItem(
        DOC_RESUME_STORAGE_KEY,
        JSON.stringify({
          title: currentDoc.title,
          resumeTokenIndex: currentDoc.resumeTokenIndex,
        }),
      );
    } catch {
      /* quota or private mode */
    }
  }

  function updateReadButtonLabel() {
    if (!ui.btnRead) return;
    if (currentDoc.resumeTokenIndex > 0) {
      ui.btnRead.textContent = `Resume (word ${currentDoc.resumeTokenIndex + 1})`;
    } else {
      ui.btnRead.textContent = "Read from Start";
    }
  }

  function updateMetaBar() {
    const cfg = controller.getSettings();
    const tokens = tokenizeRsvpText(ui.docBody?.textContent ?? currentDoc.text);
    const units = buildRsvpUnits(tokens, cfg);
    const totalMs = estimateRemainingMs(units, 0, cfg);

    if (ui.docTitle) ui.docTitle.textContent = currentDoc.title || "Untitled";
    if (ui.docStats) {
      ui.docStats.textContent = `${tokens.length.toLocaleString()} words · ~${formatRemainingTime(totalMs)} @ ${cfg.wpm} wpm`;
    }
    if (ui.prefsPill) {
      ui.prefsPill.textContent = `${cfg.wpm} wpm · ${cfg.mode} · offline`;
    }
    updateReadButtonLabel();
  }

  function loadDocument({ title, text, persist = true, autoOpen = false } = {}) {
    const cleanText = String(text ?? "");
    if (controller.isOpen()) controller.close();
    currentDoc = {
      title: String(title || "Pasted text").trim() || "Pasted text",
      text: cleanText,
      resumeTokenIndex: 0,
    };
    if (ui.docBody) {
      renderDocumentIntoSurface(doc, ui.docBody, cleanText);
    }
    if (ui.pasteInput) {
      ui.pasteInput.value = cleanText;
    }
    if (persist) saveCurrentDoc();
    updateMetaBar();
    if (autoOpen && ui.docBody && cleanText.trim()) {
      controller.openForElement(ui.docBody, { startTokenIndex: 0, autoHold: false });
    }
  }

  // Persist lightweight resume offset on discrete pause/blur/pagehide transitions (zero 400 ms polling!)
  const onDiscreteCheckpoint = () => {
    snapshotResumeFromController();
  };
  win.addEventListener?.("pointerup", onDiscreteCheckpoint);
  win.addEventListener?.("blur", onDiscreteCheckpoint);
  win.addEventListener?.("pagehide", onDiscreteCheckpoint);
  doc.addEventListener?.("visibilitychange", onDiscreteCheckpoint);

  function setPasteDrawerOpen(open) {
    if (!ui.pasteDrawer || !ui.btnPasteDrawer) return;
    ui.pasteDrawer.hidden = !open;
    ui.btnPasteDrawer.setAttribute("aria-expanded", String(open));
    if (open) {
      ui.pasteInput?.focus();
      ui.pasteInput?.select?.();
    }
  }

  async function handleFileObject(file) {
    if (!file) return;
    try {
      const content = await file.text();
      if (!content.trim()) {
        flashBanner(`"${file.name}" is empty.`);
        return;
      }
      setPasteDrawerOpen(false);
      loadDocument({ title: file.name, text: content });
      flashBanner(`Loaded "${file.name}" offline.`);
    } catch {
      flashBanner(`Could not read "${file.name}". Choose a UTF-8 plain-text or Markdown file.`);
    }
  }

  // Toolbar controls
  ui.btnOpen?.addEventListener("click", () => {
    if (ui.fileInput) {
      ui.fileInput.value = "";
      ui.fileInput.click();
    }
  });

  ui.fileInput?.addEventListener("change", () => {
    const f = ui.fileInput.files?.[0];
    if (f) void handleFileObject(f);
  });

  ui.btnClipboard?.addEventListener("click", async () => {
    try {
      if (win.navigator?.clipboard?.readText) {
        const clip = await win.navigator.clipboard.readText();
        if (clip && clip.trim()) {
          setPasteDrawerOpen(false);
          loadDocument({ title: "Clipboard text", text: clip });
          flashBanner("Loaded text from clipboard.");
          return;
        }
        flashBanner("Clipboard is currently empty.");
        return;
      }
    } catch {
      /* fall through to immediate Ctrl+V drawer assist */
    }
    setPasteDrawerOpen(true);
    flashBanner("Press Ctrl+V to paste clipboard text directly.");
  });

  ui.btnPasteDrawer?.addEventListener("click", () => {
    setPasteDrawerOpen(Boolean(ui.pasteDrawer?.hidden));
  });

  ui.btnClear?.addEventListener("click", () => {
    if (ui.pasteInput) {
      ui.pasteInput.value = "";
      ui.pasteInput.focus();
    }
  });

  ui.btnApplyPaste?.addEventListener("click", () => {
    const val = ui.pasteInput?.value ?? "";
    if (!val.trim()) {
      flashBanner("Paste or type some text first.");
      return;
    }
    setPasteDrawerOpen(false);
    loadDocument({ title: "Pasted text", text: val });
    flashBanner("Loaded pasted text.");
  });

  ui.btnRead?.addEventListener("click", () => {
    if (!ui.docBody) return;
    controller.openForElement(ui.docBody, {
      startTokenIndex: currentDoc.resumeTokenIndex || 0,
      autoHold: false,
    });
  });

  // Global paste anywhere outside editable controls loads text immediately
  doc.addEventListener("paste", (ev) => {
    const tag = ev.target?.tagName;
    if (tag === "TEXTAREA" || tag === "INPUT") return;
    const text = ev.clipboardData?.getData?.("text/plain") ?? "";
    if (!text.trim()) return;
    ev.preventDefault();
    setPasteDrawerOpen(false);
    loadDocument({ title: "Clipboard paste", text });
    flashBanner("Loaded pasted clipboard text.");
  });

  // Ctrl+O shortcut opens file picker
  doc.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === "o" || ev.key === "O")) {
      ev.preventDefault();
      if (ui.fileInput) {
        ui.fileInput.value = "";
        ui.fileInput.click();
      }
    }
  });

  // Drag-and-drop .txt / .md files onto window
  let dragDepth = 0;
  win.addEventListener("dragenter", (ev) => {
    if (!ev.dataTransfer?.types?.includes?.("Files")) return;
    ev.preventDefault();
    dragDepth += 1;
    if (ui.dropVeil) ui.dropVeil.hidden = false;
  });
  win.addEventListener("dragover", (ev) => {
    if (!ev.dataTransfer?.types?.includes?.("Files")) return;
    ev.preventDefault();
  });
  win.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && ui.dropVeil) ui.dropVeil.hidden = true;
  });
  win.addEventListener("drop", (ev) => {
    dragDepth = 0;
    if (ui.dropVeil) ui.dropVeil.hidden = true;
    const f = ev.dataTransfer?.files?.[0];
    if (!f) return;
    ev.preventDefault();
    void handleFileObject(f);
  });

  // Initial document priority:
  //   1. CLI/file/clipboard launch payload (`window.__ANAGNOSIS_LAUNCH_DOC`)
  //   2. Last persisted local document in `localStorage`
  //   3. Built-in offline quick-start guide
  const launchPayload = win.__ANAGNOSIS_LAUNCH_DOC;
  if (launchPayload && typeof launchPayload.text === "string" && launchPayload.text.trim()) {
    loadDocument({
      title: launchPayload.title || "Opened file",
      text: launchPayload.text,
      autoOpen: Boolean(launchPayload.autoOpen),
    });
  } else {
    let restored = null;
    let restoredResume = null;
    try {
      const raw = win.localStorage?.getItem(DOC_STORAGE_KEY);
      if (raw) restored = JSON.parse(raw);
      const rawResume = win.localStorage?.getItem(DOC_RESUME_STORAGE_KEY);
      if (rawResume) restoredResume = JSON.parse(rawResume);
    } catch {
      restored = null;
    }
    if (restored && typeof restored.text === "string" && restored.text.trim()) {
      const resumeIdx =
        restoredResume &&
        restoredResume.title === restored.title &&
        Number.isFinite(Number(restoredResume.resumeTokenIndex))
          ? Math.max(0, Number(restoredResume.resumeTokenIndex))
          : Math.max(0, Number(restored.resumeTokenIndex) || 0);
      currentDoc = {
        title: restored.title || DEFAULT_WELCOME_TITLE,
        text: restored.text,
        resumeTokenIndex: resumeIdx,
      };
      lastSavedResumeToken = resumeIdx;
      if (ui.docBody) renderDocumentIntoSurface(doc, ui.docBody, currentDoc.text);
      if (ui.pasteInput) ui.pasteInput.value = currentDoc.text;
      updateMetaBar();
    } else {
      loadDocument({
        title: DEFAULT_WELCOME_TITLE,
        text: DEFAULT_WELCOME_TEXT,
        persist: false,
      });
    }
  }

  const handle = {
    controller,
    loadDocument,
    getCurrentDocument: () => ({ ...currentDoc }),
    destroy() {
      snapshotResumeFromController();
      win.removeEventListener?.("pointerup", onDiscreteCheckpoint);
      win.removeEventListener?.("blur", onDiscreteCheckpoint);
      win.removeEventListener?.("pagehide", onDiscreteCheckpoint);
      doc.removeEventListener?.("visibilitychange", onDiscreteCheckpoint);
      controller.destroy();
    },
  };

  win.__anagnosisStandaloneSpeedReader = handle;
  return handle;
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountStandaloneSpeedReaderApp(), {
      once: true,
    });
  } else {
    mountStandaloneSpeedReaderApp();
  }
}
