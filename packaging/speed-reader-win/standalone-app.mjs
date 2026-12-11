/**
 * Anagnosis Standalone Offline Reader Shell (`packaging/speed-reader-win/standalone-app.mjs`).
 *
 * Mounts the shared RSVP speed-reader component (`speed-reader-component.mjs` and
 * `rsvp-core.mjs`) together with the 21-palette perceptual colour engine
 * (`colour-schemes.mjs`), sample library, reading progress bar, and offline storage.
 */

import {
  ALL_COLOUR_SCHEMES,
  SCHEME_STORAGE_KEY,
  applySchemeToDocument,
  computeSchemePalette,
  createLocalSchemeStore,
  gradientOf,
  resolveSchemeId,
} from "../../src/shared/speed-reader/colour-schemes.mjs";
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

export const SAMPLE_DOCUMENTS = Object.freeze({
  quickstart: {
    title: "Quick-Start Guide",
    text: [
      "# Anagnosis — Offline RSVP Speed Reader",
      "",
      "Hold the left mouse button completely still on any word in this document for two full seconds. The frosted obsidian speed-reader stage pops up directly over the text and begins reading from that exact word.",
      "",
      "Once engaged, move the mouse while holding the left button to use the 4-way wheel: push UP and release to Lock-In hands-free, pull DOWN and release to pause with the controls drawer open, or drag LEFT/RIGHT to scrub word by word (~1 word per 4 pixels). While LOCKED or engaged, roll the scroll wheel up or down to tune reading speed (±25 WPM per detent between 100 and 1000 WPM, saved stickily); while PAUSED over the lens, the scroll wheel steps ±1 word.",
      "",
      "Because the arming gate requires two seconds of complete stillness before activating, normal clicking and dragging never fights ordinary text selection. You can open any plain-text or Markdown file with Ctrl+O (or drag and drop it onto this window), paste from the clipboard with Ctrl+V anywhere, explore all 21 WCAG AA+ colour schemes from the Theme menu, and switch between 1-word and 2-word smart chunking — 100% offline.",
    ].join("\n"),
  },
  sentinels: {
    title: "Code & Tables Sentinel Demo",
    text: [
      "# Sentinel Cards for Code & Tables",
      "",
      "Long technical reviews mix prose with code fences and benchmark tables. Speed-reading source code one punctuation token at a time breaks comprehension, so Anagnosis collapses fenced blocks and Markdown tables into semantic sentinel cards that auto-pause on arrival.",
      "",
      "```ts",
      "export function estimateOrpIndex(word: string): number {",
      "  const len = Array.from(word).length;",
      "  if (len <= 1) return 0;",
      "  return Math.min(4, Math.floor((len - 1) / 3));",
      "}",
      "```",
      "",
      "After inspecting the code block in place, hold the stage or press Space to resume prose cleanly right after the fence. Tables receive the same treatment:",
      "",
      "| Gesture | Action | Accent |",
      "| --- | --- | --- |",
      "| Hold 2s | Start reading at word | Mint |",
      "| Push Up + Release | Lock-In hands-free | Mint |",
      "| Drag Left / Right | Scrub word by word | Gold |",
      "| Scroll Wheel | Tune sticky WPM | Gold |",
      "",
      "You can also switch code and table handling from Auto-pause to Skip inside the downward Controls drawer whenever you only want the narrative.",
    ].join("\n"),
  },
  agent: {
    title: "Agent Session Output Sample",
    text: [
      "# Build Verification & Packaging Report",
      "",
      "Completed the release verification sweep for commit c38f460c2453b1d8299c528a77b10fbbb5da6d22 across packaging/speed-reader-win/PopupForm.cs and src/shared/speed-reader/rsvp-core.mjs. Technical tokens such as full git SHAs, nested paths, and URLs like https://anagnosis.example/docs/architecture automatically condense into Geist Mono on the reading stage while keeping the full string visible in the whisper lane.",
      "",
      "Adaptive dwell adds subtle breathing room on clauses, sentence endings, numbers, and dense identifiers without distorting your target words-per-minute baseline. Try switching to 2-word mode (press 2 while reading) and rolling the scroll wheel up to 450 WPM to feel how short function words pair naturally while long technical terms still receive solo focus.",
    ].join("\n"),
  },
});

export const DEFAULT_WELCOME_TITLE = SAMPLE_DOCUMENTS.quickstart.title;
export const DEFAULT_WELCOME_TEXT = SAMPLE_DOCUMENTS.quickstart.text;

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
  schemeStore: providedSchemeStore = null,
  settingsStore: providedSettingsStore = null,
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
    btnScheme: $("sr-btn-scheme"),
    schemePopover: $("sr-scheme-popover"),
    schemeGrid: $("sr-scheme-grid"),
    schemeActiveName: $("sr-scheme-active-name"),
    schemeLabel: $("sr-scheme-label"),
    btnRead: $("sr-btn-read"),
    btnReset: $("sr-btn-reset"),
    banner: $("sr-banner"),
    pasteDrawer: $("sr-paste-drawer"),
    pasteInput: $("sr-paste-input"),
    btnClear: $("sr-btn-clear"),
    btnApplyPaste: $("sr-btn-apply-paste"),
    docBody: $("sr-document-body"),
    docProgressFill: $("sr-doc-progress-fill"),
    dropVeil: $("sr-drop-veil"),
    samplesBar: $("sr-samples"),
  };

  let currentDoc = {
    title: DEFAULT_WELCOME_TITLE,
    text: DEFAULT_WELCOME_TEXT,
    resumeTokenIndex: 0,
    sampleKey: "quickstart",
  };
  let currentTokenCount = 0;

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

  const settingsStore = providedSettingsStore || createLocalSettingsStore({ win });
  const schemeStore = providedSchemeStore || createLocalSchemeStore({ win });
  let activeSchemeId = resolveSchemeId(schemeStore.load());
  let lastSavedResumeToken = -1;

  function applyAndSyncScheme(nextId, { persist = true } = {}) {
    const clean = resolveSchemeId(nextId);
    activeSchemeId = clean;
    const palette = applySchemeToDocument(doc, clean);
    if (persist) schemeStore.save(clean);
    if (ui.schemeActiveName) ui.schemeActiveName.textContent = palette.name;
    if (ui.schemeLabel) ui.schemeLabel.textContent = palette.isDefault ? "Theme" : palette.name;
    if (ui.schemeGrid) {
      for (const btn of ui.schemeGrid.querySelectorAll(".sr-scheme-card")) {
        btn.setAttribute("aria-selected", String(btn.dataset.schemeId === clean));
      }
    }
    controller?.syncScheme?.(clean, palette.gradient);
    return palette;
  }

  function renderSchemeGallery() {
    if (!ui.schemeGrid) return;
    ui.schemeGrid.textContent = "";
    for (const entry of ALL_COLOUR_SCHEMES) {
      const palette = computeSchemePalette(entry.id);
      const card = doc.createElement("button");
      card.type = "button";
      card.className = "sr-scheme-card";
      card.setAttribute("role", "option");
      card.dataset.schemeId = entry.id;
      card.setAttribute("aria-selected", String(entry.id === activeSchemeId));

      const bar = doc.createElement("span");
      bar.className = "sr-scheme-bar";
      bar.style.background = palette.gradient;

      const row = doc.createElement("span");
      row.className = "sr-scheme-card-row";

      const name = doc.createElement("span");
      name.className = "sr-scheme-name";
      name.textContent = entry.name;

      const dots = doc.createElement("span");
      dots.className = "sr-scheme-dots";
      const dRead = doc.createElement("span");
      dRead.className = "sr-scheme-dot";
      dRead.style.background = palette.readAccent;
      const dCtrl = doc.createElement("span");
      dCtrl.className = "sr-scheme-dot";
      dCtrl.style.background = palette.controlAccent;
      dots.append(dRead, dCtrl);

      row.append(name, dots);
      card.append(bar, row);
      card.addEventListener("click", () => {
        applyAndSyncScheme(entry.id, { persist: true });
      });
      ui.schemeGrid.append(card);
    }
  }

  function setSchemePopoverOpen(open) {
    if (!ui.schemePopover || !ui.btnScheme) return;
    ui.schemePopover.hidden = !open;
    ui.btnScheme.setAttribute("aria-expanded", String(open));
  }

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
    schemePicker: {
      schemes: ALL_COLOUR_SCHEMES,
      getSchemeId: () => activeSchemeId,
      setSchemeId: (nextId) => applyAndSyncScheme(nextId, { persist: true }),
      getGradient: (id) => gradientOf(id),
    },
    resolveSurface(target) {
      if (!target || typeof target.closest !== "function") return null;
      return target.closest("#sr-document-body");
    },
    onOpen() {
      setSchemePopoverOpen(false);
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

  renderSchemeGallery();
  applyAndSyncScheme(activeSchemeId, { persist: false });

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
    const idx = currentDoc.resumeTokenIndex || 0;
    const pct =
      currentTokenCount > 1 && idx > 0
        ? Math.min(99, Math.max(1, Math.round((idx / (currentTokenCount - 1)) * 100)))
        : 0;
    if (ui.docProgressFill) {
      ui.docProgressFill.style.width = `${pct}%`;
    }
    if (ui.btnReset) {
      ui.btnReset.hidden = !(idx > 0);
    }
    if (!ui.btnRead) return;
    if (idx > 0) {
      ui.btnRead.textContent = `Resume · ${pct}%`;
    } else {
      ui.btnRead.textContent = "Read from Start";
    }
  }

  function syncSampleChips() {
    if (!ui.samplesBar) return;
    for (const chip of ui.samplesBar.querySelectorAll(".sr-sample-chip")) {
      chip.setAttribute("aria-pressed", String(chip.dataset.sample === currentDoc.sampleKey));
    }
  }

  function updateMetaBar() {
    const cfg = controller.getSettings();
    const tokens = tokenizeRsvpText(ui.docBody?.textContent ?? currentDoc.text);
    currentTokenCount = tokens.length;
    const units = buildRsvpUnits(tokens, cfg);
    const totalMs = estimateRemainingMs(units, 0, cfg);

    if (ui.docTitle) ui.docTitle.textContent = currentDoc.title || "Untitled";
    if (ui.docStats) {
      ui.docStats.textContent = `${tokens.length.toLocaleString()} words · ~${formatRemainingTime(totalMs)} @ ${cfg.wpm} wpm`;
    }
    if (ui.prefsPill) {
      ui.prefsPill.textContent = `${cfg.wpm} wpm · ${cfg.mode} · offline`;
    }
    syncSampleChips();
    updateReadButtonLabel();
  }

  function loadDocument({ title, text, persist = true, autoOpen = false, sampleKey = null } = {}) {
    const cleanText = String(text ?? "");
    if (controller.isOpen()) controller.close();
    currentDoc = {
      title: String(title || "Pasted text").trim() || "Pasted text",
      text: cleanText,
      resumeTokenIndex: 0,
      sampleKey,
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

  const onDiscreteCheckpoint = () => {
    snapshotResumeFromController();
  };
  win.addEventListener?.("pointerup", onDiscreteCheckpoint);
  win.addEventListener?.("blur", onDiscreteCheckpoint);
  win.addEventListener?.("pagehide", onDiscreteCheckpoint);
  doc.addEventListener?.("visibilitychange", onDiscreteCheckpoint);
  win.addEventListener?.("storage", (ev) => {
    if (ev?.key === SCHEME_STORAGE_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue);
        applyAndSyncScheme(typeof parsed === "string" ? parsed : parsed?.id, { persist: false });
      } catch {
        applyAndSyncScheme(ev.newValue, { persist: false });
      }
    }
  });

  function setPasteDrawerOpen(open) {
    if (!ui.pasteDrawer || !ui.btnPasteDrawer) return;
    if (open) setSchemePopoverOpen(false);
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
      /* fall through to drawer */
    }
    setPasteDrawerOpen(true);
    flashBanner("Press Ctrl+V to paste clipboard text directly.");
  });

  ui.btnPasteDrawer?.addEventListener("click", () => {
    setPasteDrawerOpen(Boolean(ui.pasteDrawer?.hidden));
  });

  ui.btnScheme?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setSchemePopoverOpen(Boolean(ui.schemePopover?.hidden));
  });

  doc.addEventListener("click", (ev) => {
    if (
      ui.schemePopover &&
      !ui.schemePopover.hidden &&
      !ui.schemePopover.contains(ev.target) &&
      !ui.btnScheme?.contains(ev.target)
    ) {
      setSchemePopoverOpen(false);
    }
  });

  ui.samplesBar?.addEventListener("click", (ev) => {
    const chip = ev.target?.closest?.(".sr-sample-chip");
    const key = chip?.dataset?.sample;
    if (!key || !SAMPLE_DOCUMENTS[key]) return;
    const sample = SAMPLE_DOCUMENTS[key];
    loadDocument({ title: sample.title, text: sample.text, persist: false, sampleKey: key });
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

  ui.pasteInput?.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      ui.btnApplyPaste?.click();
    }
  });

  ui.btnReset?.addEventListener("click", () => {
    saveResumeOffsetOnly(0);
    updateReadButtonLabel();
    flashBanner("Reading position reset to start.");
  });

  ui.btnRead?.addEventListener("click", () => {
    if (!ui.docBody) return;
    controller.openForElement(ui.docBody, {
      startTokenIndex: currentDoc.resumeTokenIndex || 0,
      autoHold: false,
    });
  });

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

  doc.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && ui.schemePopover && !ui.schemePopover.hidden) {
      setSchemePopoverOpen(false);
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === "o" || ev.key === "O")) {
      ev.preventDefault();
      if (ui.fileInput) {
        ui.fileInput.value = "";
        ui.fileInput.click();
      }
    }
  });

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
        sampleKey: null,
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
        sampleKey: "quickstart",
      });
    }
  }

  const handle = {
    controller,
    loadDocument,
    applyScheme: (id) => applyAndSyncScheme(id, { persist: true }),
    getSchemeId: () => activeSchemeId,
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
  const autoMount = () => {
    if (document.body?.dataset?.manualBoot === "true") return;
    mountStandaloneSpeedReaderApp();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", autoMount, { once: true });
  } else {
    autoMount();
  }
}
