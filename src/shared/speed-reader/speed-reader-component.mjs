/**
 * Shared Passive RSVP Speed Reader Overlay Component (`speed-reader-component.mjs`).
 *
 * Reusable RSVP overlay used by the standalone offline Windows application
 * (`packaging/speed-reader-win/`) and embeddable web shells.
 *
 * Interaction model:
 *   - Press-point start: Desktop 2,000 ms stillness (<= 3 px) + mint charging underline
 *     from 400 ms; Touch 320 ms stillness (<= 6 px) + touch escape row
 *     (`Copy message` + `Select text`) on pause.
 *   - Sticky speed: Speed adjustments (scroll wheel in LOCKED/ENGAGED & controls) write
 *     directly to the user's saved default via `settingsStore.save` / `flush`
 *     (350 ms debounce + synchronous flush on pause, blur, visibilitychange, dismiss, or `"done"`).
 *   - Hands-free LOCKED state: Hold-to-read / release-to-pause launch default + unified
 *     hands-free `LOCKED` state via Wheel UP + release, `Space`, or paused-bar `▶` toggle.
 *   - Block sentinels: Fenced code blocks & pipe tables collapse into semantic `--tone-tool`
 *     sentinel cards (`[CODE · ts] 18 lines · fenced block`) that hide ORP reticle ticks
 *     and auto-pause on arrival (including direct press start).
 *   - Scrubbing: Desktop right-drag scrub (1 word / 4 px, including left-hold + right-click
 *     yield) + draggable progress rail (>= 24 px touch hit band + lit playhead node) +
 *     `← / →` (`±1`), `Shift + ← / →` (`±10`), `↑ / ↓` (`±25 wpm`), and contextual wheel
 *     (`±1 word` over overlay while `PAUSED`).
 *   - 4-way directional wheel:
 *     - Post-engagement wheel (`r > 28 px` mouse / `36 px` touch, `±8°` hysteresis,
 *       `14 px` edge clamp): `UP` = Lock-In, `DOWN` = Pause + Controls drawer.
 *     - `LEFT`/`RIGHT` = Scrub (`~1 word / 4 px` + `~8 w/s` edge drift, `--gold`, live
 *       whisper lane; return-to-center resumes; release pauses).
 *     - While `LOCKED`, 1st click anywhere pauses & swallows click; 2nd outside click
 *       dismisses; `Esc` dismisses in one.
 *     - Contextual wheel: `LOCKED`/`ENGAGED` = `±25 wpm` per `100 px` detent (sticky,
 *       transient `900 ms` `--gold` telemetry); `PAUSED` = `±1 word` over overlay.
 *   - Color language: Mint (`--mint`) reading ORP/reticle/hairline & `LOCKED` at rest;
 *     Gold (`--gold`) strictly for scrubbing, transient wheel/key speed telemetry, active
 *     Down Controls spoke, and `set` (`◇`) controls; `--tone-tool` for technical/sentinel tags.
 *   - Minimalist receding chrome (`opacity: 0.44` while reading/locked; compass cues
 *     visible only while `ENGAGED`, vanishing on `LOCKED`) + downward inline drawer.
 */

import {
  DEFAULT_SPEED_READER_SETTINGS,
  MAX_WPM,
  MIN_WPM,
  SCRUB_PX_PER_WORD,
  SPEED_PRESET_WPMS,
  WHEEL_CUE_DELAY_MS,
  WHEEL_CUE_DRIFT_PX,
  WHEEL_EDGE_DRIFT_WPS,
  WHEEL_EDGE_PIN_PX,
  WHEEL_PROFILE_DEBOUNCE_MS,
  WHEEL_STEP_PX,
  WHEEL_WPM_TELEMETRY_MS,
  applyWheelSpeedDelta,
  buildPausedWhisperParts,
  buildRsvpUnits,
  clampNumber,
  computeUnitDwellMs,
  createWheelSpeedAccumulator,
  findTokenIndexAtOffset,
  findUnitIndexForToken,
  resolveArmParameters,
  resolveWheelSector,
  sanitizeSpeedReaderSettings,
  splitAtOrp,
  toGlyphs,
  tokenizeRsvpText,
} from "./rsvp-core.mjs";

export const SPEED_READER_STORAGE_KEY = "anagnosis.speed-reader.v1";
export const SPEED_READER_UI_SETTINGS_KEY = "speed-reader";

const INTERACTIVE_IGNORE_SELECTOR =
  "button, input, textarea, select, option, summary, label, audio, video, canvas, [contenteditable]:not([contenteditable='false']), [data-no-speed-reader], .hl-rsvp, .hl-menu, .cc-sheet";

/**
 * Local settings store backed by `localStorage` + window CustomEvent broadcast.
 */
export function createLocalSettingsStore({
  storageKey = SPEED_READER_STORAGE_KEY,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  return {
    load() {
      try {
        const raw = win?.localStorage?.getItem(storageKey);
        if (!raw) return sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);
        return sanitizeSpeedReaderSettings(JSON.parse(raw));
      } catch {
        return sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);
      }
    },
    save(next) {
      const clean = sanitizeSpeedReaderSettings(next);
      try {
        win?.localStorage?.setItem(storageKey, JSON.stringify(clean));
      } catch {
        /* storage unavailable or private mode */
      }
      try {
        win?.dispatchEvent?.(
          new win.CustomEvent("anagnosis:speed-reader-settings", { detail: clean }),
        );
      } catch {
        /* non-DOM test environment */
      }
      return clean;
    },
    flush() {},
  };
}

/**
 * Optional remote profile-backed settings store (sticky profile persistence):
 *   - Instant zero-latency mirror in `localStorage`
 *   - Reads `apiUrl?key=speed-reader` on `sync()` when wired to a backend
 *   - Coalesces rapid scroll-wheel / slider speed changes (`debounceMs`) and writes
 *     `POST apiUrl` (`{ key: "speed-reader", value }`), with immediate `flush()` on
 *     pause, blur, visibilitychange, `"done"`, or overlay close.
 */
export function createProfileSettingsStore({
  storageKey = SPEED_READER_STORAGE_KEY,
  uiKey = SPEED_READER_UI_SETTINGS_KEY,
  apiUrl = "/api/ui-settings",
  debounceMs = WHEEL_PROFILE_DEBOUNCE_MS,
  win = typeof window !== "undefined" ? window : null,
  fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
} = {}) {
  const local = createLocalSettingsStore({ storageKey, win });
  let latest = local.load();
  let pendingValue = null;
  let timerId = null;

  const setTimer = win?.setTimeout ? win.setTimeout.bind(win) : setTimeout;
  const clearTimer = win?.clearTimeout ? win.clearTimeout.bind(win) : clearTimeout;

  async function postToProfile(payload) {
    if (!fetchImpl || !payload) return false;
    try {
      const resp = await fetchImpl(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: uiKey, value: payload }),
      });
      return Boolean(resp?.ok);
    } catch {
      return false;
    }
  }

  function flush() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    if (!pendingValue) return Promise.resolve(false);
    const toSend = pendingValue;
    pendingValue = null;
    return postToProfile(toSend);
  }

  async function sync() {
    if (!fetchImpl) return { settings: { ...latest }, source: "local" };
    try {
      const resp = await fetchImpl(`${apiUrl}?key=${encodeURIComponent(uiKey)}`, {
        method: "GET",
        cache: "no-store",
      });
      if (resp?.ok) {
        const body = await resp.json().catch(() => null);
        if (body?.value && typeof body.value === "object") {
          latest = local.save(body.value);
          return { settings: { ...latest }, source: "profile" };
        }
      }
    } catch {
      /* offline or unavailable -> keep local cache */
    }
    return { settings: { ...latest }, source: "local" };
  }

  return {
    load() {
      latest = local.load();
      return { ...latest };
    },
    save(next) {
      latest = local.save(next);
      pendingValue = { ...latest };
      if (debounceMs <= 0) {
        void flush();
      } else {
        if (timerId !== null) clearTimer(timerId);
        timerId = setTimer(() => {
          timerId = null;
          void flush();
        }, debounceMs);
      }
      return { ...latest };
    },
    flush,
    sync,
  };
}

const SKIP_TEXT_ANCESTOR_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "TEXTAREA",
  "OPTION",
]);

const BLOCK_SEPARATOR_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TR",
  "DT",
  "DD",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "FIGCAPTION",
]);

function closestBlockAncestor(node, root) {
  let cur = node?.parentElement ?? null;
  while (cur && cur !== root) {
    if (BLOCK_SEPARATOR_TAGS.has(cur.tagName)) return cur;
    cur = cur.parentElement;
  }
  return root;
}

function isHiddenOrNonProseTextNode(node, root) {
  let cur = node?.parentElement ?? null;
  while (cur && cur !== root) {
    if (SKIP_TEXT_ANCESTOR_TAGS.has(cur.tagName)) return true;
    if (cur.hidden) return true;
    if (cur.getAttribute?.("aria-hidden") === "true") return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Collect cumulative visible `Text` node character spans inside `element`,
 * skipping non-prose tags (`<script>`, `<style>`, `<svg>`, hidden nodes) and
 * inserting `\n\n` boundaries between distinct block ancestors so adjacent
 * headings/paragraphs never glue words together.
 */
export function collectTextNodeSpans(element, doc = element?.ownerDocument) {
  if (!element || !doc) return { fullText: "", spans: [] };
  const walker = doc.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  const spans = [];
  let cursor = 0;
  let fullText = "";
  let prevBlock = null;
  let current = walker.nextNode();
  while (current) {
    const val = current.nodeValue ?? "";
    if (val.length > 0 && !isHiddenOrNonProseTextNode(current, element)) {
      const blk = closestBlockAncestor(current, element);
      if (
        prevBlock &&
        blk !== prevBlock &&
        fullText.length > 0 &&
        !/\s$/.test(fullText) &&
        !/^\s/.test(val)
      ) {
        fullText += "\n\n";
        cursor += 2;
      }
      const len = val.length;
      spans.push({ node: current, start: cursor, end: cursor + len });
      fullText += val;
      cursor += len;
      if (/\S/.test(val)) prevBlock = blk;
    }
    current = walker.nextNode();
  }
  return { fullText, spans };
}

/**
 * Build a DOM `Range` covering `[charStart, charEnd]` inside `spans`.
 */
export function createRangeForCharSpan(doc, spans, charStart, charEnd) {
  if (!doc || !spans?.length) return null;
  const start = Math.max(0, charStart);
  const end = Math.max(start, charEnd);
  let startNode = null;
  let startOffset = 0;
  let endNode = null;
  let endOffset = 0;

  for (const seg of spans) {
    if (!startNode && start >= seg.start && start <= seg.end) {
      startNode = seg.node;
      startOffset = start - seg.start;
    }
    if (end >= seg.start && end <= seg.end) {
      endNode = seg.node;
      endOffset = end - seg.start;
      if (startNode) break;
    }
  }

  if (!startNode) {
    const first = spans[0];
    startNode = first.node;
    startOffset = 0;
  }
  if (!endNode) {
    const last = spans[spans.length - 1];
    endNode = last.node;
    endOffset = last.end - last.start;
  }

  try {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch {
    return null;
  }
}

/**
 * Resolve the exact word token and glyph bounding rect under `(clientX, clientY)`
 * inside `surfaceEl`. Rejects presses in empty paragraph margin (> 14 px X or > 10 px Y
 * from the resolved word's glyph boxes) so trailing-whitespace presses never misfire.
 */
export function resolveWordAtPoint(surfaceEl, clientX, clientY) {
  const doc = surfaceEl?.ownerDocument;
  if (!doc || !surfaceEl) return null;

  const { fullText, spans } = collectTextNodeSpans(surfaceEl, doc);
  const tokens = tokenizeRsvpText(fullText);
  if (!tokens.length || !spans.length) return null;

  let hitNode = null;
  let hitOffset = 0;

  if (typeof doc.caretPositionFromPoint === "function") {
    const rootNode = surfaceEl.getRootNode?.();
    const pos =
      rootNode && rootNode !== doc && rootNode.nodeType === 11
        ? doc.caretPositionFromPoint(clientX, clientY, { shadowRoots: [rootNode] })
        : doc.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) {
      hitNode = pos.offsetNode;
      hitOffset = pos.offset ?? 0;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const r = doc.caretRangeFromPoint(clientX, clientY);
    if (r?.startContainer) {
      hitNode = r.startContainer;
      hitOffset = r.startOffset ?? 0;
    }
  }

  if (!hitNode || !surfaceEl.contains(hitNode)) {
    // Fallback for complex layouts / Shadow DOM / caret miss: scan spans whose bounding box contains (clientX, clientY)
    let fallbackBest = null;
    for (const seg of spans) {
      if (!/\S/.test(seg.node.nodeValue || "")) continue;
      const r = createRangeForCharSpan(doc, spans, seg.start, seg.end);
      const box = r?.getBoundingClientRect?.();
      if (!box || (box.width <= 0 && box.height <= 0)) continue;
      const dx = clientX < box.left ? box.left - clientX : clientX > box.right ? clientX - box.right : 0;
      const dy = clientY < box.top ? box.top - clientY : clientY > box.bottom ? clientY - box.bottom : 0;
      if (dx <= 18 && dy <= 14) {
        const dist = Math.hypot(dx, dy);
        if (!fallbackBest || dist < fallbackBest.dist) {
          const frac = box.width > 0 ? Math.max(0, Math.min(1, (clientX - box.left) / box.width)) : 0;
          const approxOff = seg.start + Math.round(frac * Math.max(0, seg.end - seg.start - 1));
          const tokIdx = findTokenIndexAtOffset(tokens, approxOff);
          if (tokIdx >= 0) {
            fallbackBest = {
              tokenIndex: tokIdx,
              token: tokens[tokIdx],
              rect: box,
              dist,
              fullText,
              spans,
              tokens,
            };
          }
        }
      }
    }
    return fallbackBest;
  }

  let globalOffset = -1;
  if (hitNode.nodeType === 3 /* TEXT_NODE */) {
    const seg = spans.find((s) => s.node === hitNode);
    if (!seg) return null;
    globalOffset = seg.start + hitOffset;
  } else if (hitNode.nodeType === 1 /* ELEMENT_NODE */) {
    const child = hitNode.childNodes?.[hitOffset] ?? hitNode.childNodes?.[hitOffset - 1] ?? null;
    const seg =
      spans.find((s) => s.node === child || (child?.contains && child.contains(s.node))) ??
      spans.find((s) => hitNode.contains?.(s.node));
    if (!seg) return null;
    globalOffset = seg.start;
  } else {
    return null;
  }

  const tokenIdx = findTokenIndexAtOffset(tokens, globalOffset);
  if (tokenIdx < 0) return null;

  const candidates = [tokenIdx];
  if (tokenIdx > 0) candidates.push(tokenIdx - 1);
  if (tokenIdx + 1 < tokens.length) candidates.push(tokenIdx + 1);

  let best = null;
  for (const idx of candidates) {
    const tok = tokens[idx];
    const range = createRangeForCharSpan(doc, spans, tok.innerStart, tok.innerEnd);
    if (!range) continue;
    const rects = Array.from(range.getClientRects?.() ?? []);
    if (!rects.length) {
      const box = range.getBoundingClientRect?.();
      if (box && (box.width > 0 || box.height > 0)) rects.push(box);
    }
    for (const r of rects) {
      if (r.width <= 0 && r.height <= 0) continue;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      if (dx <= 18 && dy <= 14) {
        const dist = Math.hypot(dx, dy);
        if (!best || dist < best.dist) {
          best = { tokenIndex: idx, token: tok, rect: r, dist, fullText, spans, tokens };
        }
      }
    }
  }

  return best;
}

/**
 * Extract the speaker or document title associated with `surfaceEl` across
 * desktop, browser extension, and embedded reader shells.
 */
export function resolveSpeakerLabel(surfaceEl, doc = surfaceEl?.ownerDocument) {
  if (!surfaceEl) return "Reader";
  const turn =
    surfaceEl.closest?.(".dr-turn, .msg, .hi-turn, .an-read, .room-post, .evidence-item, .notice-item") ??
    surfaceEl.parentElement;
  const candidateSelectors = [
    ".coordination-meta strong",
    ".dr-who",
    ".dr-author",
    ".msg-who",
    ".hi-who",
    ".an-who",
    ".post-author",
    ".item-title",
    ".notice-author",
    "header strong",
    "strong",
  ];
  if (turn && typeof turn.querySelector === "function") {
    for (const sel of candidateSelectors) {
      const node = turn.querySelector(sel);
      if (node && !surfaceEl.contains?.(node)) {
        const label = String(node.textContent ?? "").trim();
        if (label) return label.slice(0, 42);
      }
    }
  }
  const docTitle =
    doc?.querySelector?.("#sr-doc-title, #record-title")?.textContent?.trim?.() || "";
  if (docTitle) return docTitle.slice(0, 42);
  return "Reader";
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (k === "hidden" && v === true) {
      node.hidden = true;
      node.setAttribute("hidden", "");
    } else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

function createSlidingSwitch(doc, { label, checked, onToggle }) {
  const textNode = el(doc, "span", { class: "hl-rsvp-switch-label", text: label });
  const track = el(doc, "span", { class: "hl-rsvp-switch-track", "aria-hidden": "true" }, [
    el(doc, "span", { class: "hl-rsvp-switch-node" }),
  ]);
  const btn = el(
    doc,
    "button",
    {
      type: "button",
      class: "hl-rsvp-switch",
      role: "switch",
      "aria-checked": String(Boolean(checked)),
      "aria-pressed": String(Boolean(checked)),
      onclick: onToggle,
    },
    [track, textNode],
  );
  return { btn, textNode };
}

/**
 * Create and mount a Passive RSVP Speed Reader controller on a document/root.
 */
export function createSpeedReaderController(options = {}) {
  const doc = options.document ?? (typeof document !== "undefined" ? document : null);
  const win = options.window ?? doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (!doc || !win) {
    throw new Error("createSpeedReaderController requires a DOM document and window.");
  }

  const scrubPxPerWord =
    Number(options.scrubPxPerWord) > 0 ? Number(options.scrubPxPerWord) : SCRUB_PX_PER_WORD;
  const wheelStepPx = Number(options.wheelStepPx) > 0 ? Number(options.wheelStepPx) : WHEEL_STEP_PX;

  const settingsStore = options.settingsStore ?? createLocalSettingsStore({ win });
  let settings = sanitizeSpeedReaderSettings(
    settingsStore.load?.() ?? DEFAULT_SPEED_READER_SETTINGS,
  );

  const resolveSurface =
    typeof options.resolveSurface === "function"
      ? options.resolveSurface
      : (target) => target?.closest?.("[data-rsvp-surface]") ?? null;

  let styleNode = null;
  if (options.cssText) {
    styleNode = doc.createElement("style");
    styleNode.dataset.hlRsvpStyle = "true";
    styleNode.textContent = options.cssText;
    (doc.head ?? doc.documentElement).append(styleNode);
  } else if (options.cssHref && !doc.querySelector(`link[href="${options.cssHref}"]`)) {
    styleNode = doc.createElement("link");
    styleNode.rel = "stylesheet";
    styleNode.href = options.cssHref;
    styleNode.dataset.hlRsvpStyle = "true";
    (doc.head ?? doc.documentElement).append(styleNode);
  }

  const pauseOnBlur = options.pauseOnBlur !== false;

  function emitStateChange() {
    if (typeof options.onStateChange !== "function") return;
    try {
      options.onStateChange(
        active
          ? {
              open: true,
              state: active.state,
              latched: Boolean(active.latched),
              wheelSector: active.wheelSession?.sector ?? null,
              drawerOpen: Boolean(active.dom?.drawer && !active.dom.drawer.hidden),
              wpm: settings.wpm,
              mode: settings.mode,
            }
          : {
              open: false,
              state: "closed",
              latched: false,
              wheelSector: null,
              drawerOpen: false,
              wpm: settings.wpm,
              mode: settings.mode,
            },
      );
    } catch {
      /* ignore shell callback error */
    }
  }

  let destroyed = false;
  let armState = null;
  let suppressNextClickUntil = 0;
  let suppressContextMenuUntil = 0;
  let suppressArmUntil = 0;
  let lastRightActionAt = 0;

  let active = null;

  /**
   * Persist settings immediately (sticky default for scroll-wheel speed tuning and
   * all controls). `flushNow` forces any debounced profile write immediately.
   */
  function persistSettings(patch, { flushNow = false } = {}) {
    settings = sanitizeSpeedReaderSettings({ ...settings, ...patch });
    settingsStore.save?.(settings);
    if (flushNow) {
      void settingsStore.flush?.();
    }
    options.onSettingsChange?.(settings);
    if (active) {
      syncSettingsControls();
    }
  }

  function clearNativeSelection(surfaceEl = active?.surface) {
    try {
      const sel = win.getSelection?.();
      if (sel && (sel.rangeCount > 0 || String(sel).length > 0)) {
        sel.removeAllRanges?.();
      }
    } catch {
      /* ignore */
    }
    try {
      const rootNode = surfaceEl?.getRootNode?.();
      if (rootNode && rootNode !== doc && typeof rootNode.getSelection === "function") {
        const ssel = rootNode.getSelection();
        if (ssel && ssel.rangeCount > 0) ssel.removeAllRanges?.();
      }
    } catch {
      /* ignore */
    }
  }

  function clearWordHighlight() {
    try {
      win.CSS?.highlights?.delete?.("hl-rsvp-word");
    } catch {
      /* Highlight API optional */
    }
  }

  /**
   * Re-locate the underlying prose node if host DOM updates replaced
   * the subtree while the overlay was open.
   */
  function reconnectSurfaceIfNeeded() {
    if (!active) return null;
    if (active.surface?.isConnected) return active.surface;
    const container = active.surfaceContainer;
    if (!container?.isConnected || typeof container.querySelectorAll !== "function") {
      return null;
    }

    const candidates = Array.from(container.querySelectorAll(active.surfaceTag || "p"));
    let matched = null;
    let matchedSpans = null;
    for (const cand of candidates) {
      const collected = collectTextNodeSpans(cand, doc);
      if (collected.fullText === active.fullText && collected.spans.length > 0) {
        const candTime =
          cand.parentElement?.querySelector?.("time[datetime]")?.getAttribute?.("datetime") || "";
        if (!matched || (active.surfaceTimestamp && candTime === active.surfaceTimestamp)) {
          matched = cand;
          matchedSpans = collected.spans;
          if (active.surfaceTimestamp && candTime === active.surfaceTimestamp) break;
        }
      }
    }

    if (matched && matchedSpans) {
      active.surface = matched;
      active.spans = matchedSpans;
      matched.classList?.add?.("hl-rsvp-source-active");
      return matched;
    }
    return null;
  }

  function paintWordHighlight() {
    if (!active || !active.units?.length) {
      clearWordHighlight();
      return;
    }
    reconnectSurfaceIfNeeded();
    if (!active.spans?.length || !active.surface?.isConnected) {
      clearWordHighlight();
      return;
    }
    try {
      if (!win.CSS?.highlights || typeof win.Highlight !== "function") return;
      const unit = active.units[active.unitIndex];
      if (!unit) return;
      const range = createRangeForCharSpan(doc, active.spans, unit.innerStart, unit.innerEnd);
      if (!range) return;
      win.CSS.highlights.set("hl-rsvp-word", new win.Highlight(range));
    } catch {
      /* Highlight API optional */
    }
  }

  function cancelArming() {
    if (!armState) return;
    if (armState.cueTimerId !== null) win.clearTimeout(armState.cueTimerId);
    if (armState.timerId !== null) win.clearTimeout(armState.timerId);
    if (armState.rafId !== null && typeof win.cancelAnimationFrame === "function") {
      win.cancelAnimationFrame(armState.rafId);
    }
    armState.armNode?.remove();
    armState = null;
  }

  function stopPlaybackTimer() {
    if (!active) return;
    if (active.advanceTimer !== null) {
      win.clearTimeout(active.advanceTimer);
      active.advanceTimer = null;
    }
    if (active.advanceRafId !== null && typeof win.cancelAnimationFrame === "function") {
      win.cancelAnimationFrame(active.advanceRafId);
      active.advanceRafId = null;
    }
    active.wordStartedAt = 0;
    active.wordPlannedMs = 0;
    active.accumulatedMs = 0;
    active.lastTickAt = 0;
  }

  function clearWheelEdgeDrift() {
    if (!active?.wheelSession) return;
    if (active.wheelSession.edgeDriftTimerId !== null) {
      win.clearTimeout(active.wheelSession.edgeDriftTimerId);
      active.wheelSession.edgeDriftTimerId = null;
    }
    active.wheelSession.edgeDriftDir = 0;
  }

  function clearWheelSession() {
    if (!active) return;
    if (active.wheelSession) {
      if (active.wheelSession.cueTimerId !== null) {
        win.clearTimeout(active.wheelSession.cueTimerId);
      }
      clearWheelEdgeDrift();
      active.wheelSession = null;
    }
    delete active.card.dataset.wheel;
    delete active.card.dataset.wheelCues;
  }

  function clearWheelTelemetryTimer() {
    if (!active) return;
    if (active.wheelTelemetryTimer !== null) {
      win.clearTimeout(active.wheelTelemetryTimer);
      active.wheelTelemetryTimer = null;
    }
  }

  function triggerTransientSpeedTelemetry(deltaWpm) {
    if (!active) return;
    active.throttling = true;
    active.wheelSpeedDirty = true;
    active.wheelSpeedLastDelta = deltaWpm;
    active.card.dataset.throttling = "true";
    clearWheelTelemetryTimer();
    active.wheelTelemetryTimer = win.setTimeout(() => {
      if (!active) return;
      active.wheelTelemetryTimer = null;
      active.throttling = false;
      active.wheelSpeedLastDelta = 0;
      delete active.card.dataset.throttling;
      renderStage();
    }, WHEEL_WPM_TELEMETRY_MS);
  }

  function queryAllSafe(selector) {
    if (typeof doc.querySelectorAll === "function") {
      return Array.from(doc.querySelectorAll(selector));
    }
    const single = doc.querySelector?.(selector);
    return single ? [single] : [];
  }

  function measureBottomClearance(vw, vh, isTouchSession, rawTabbarH = 0) {
    let bottomObstacleTop = vh;
    let hasVisibleTabbar = false;

    for (const tabbarEl of queryAllSafe(".hl-tabbar")) {
      if (typeof tabbarEl.getBoundingClientRect !== "function") continue;
      const tStyle = typeof win.getComputedStyle === "function" ? win.getComputedStyle(tabbarEl) : null;
      if (tStyle && (tStyle.display === "none" || tStyle.visibility === "hidden")) continue;
      const tr = tabbarEl.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0 && tr.top < vh) {
        hasVisibleTabbar = true;
        bottomObstacleTop = Math.min(bottomObstacleTop, tr.top);
      }
    }
    if (!hasVisibleTabbar && vw <= 700 && rawTabbarH > 0) {
      bottomObstacleTop = Math.min(bottomObstacleTop, vh - rawTabbarH);
    }

    if (vw <= 700 || isTouchSession) {
      for (const composerEl of queryAllSafe(
        "#room-form, #ws-composer, .dr-compose, .composer, [id$='-composer']",
      )) {
        if (typeof composerEl.getBoundingClientRect !== "function") continue;
        const cStyle =
          typeof win.getComputedStyle === "function" ? win.getComputedStyle(composerEl) : null;
        if (cStyle && (cStyle.display === "none" || cStyle.visibility === "hidden")) continue;
        const cr = composerEl.getBoundingClientRect();
        if (
          cr.width > 0 &&
          cr.height > 0 &&
          cr.top < vh &&
          cr.height < vh * 0.55 &&
          cr.top >= vh * 0.35 &&
          cr.bottom > vh * 0.5
        ) {
          bottomObstacleTop = Math.min(bottomObstacleTop, cr.top);
        }
      }
    }

    const drawerBottomCeiling = Math.min(vh - 12, bottomObstacleTop - 8);
    const bottomReserved = Math.min(
      Math.floor(vh * 0.55),
      Math.max(12, Math.ceil(vh - drawerBottomCeiling)),
    );
    return { hasVisibleTabbar, bottomObstacleTop, drawerBottomCeiling, bottomReserved };
  }

  function setDrawerOpen(nextOpen) {
    if (!active) return;
    const { drawer, btnSetTrigger } = active.dom;
    const open = Boolean(nextOpen);
    const closedH =
      open && drawer.hidden
        ? Math.max(active.baseCardH, Math.ceil(active.card.getBoundingClientRect?.().height || 0))
        : active.baseCardH;
    drawer.hidden = !open;
    if (open) drawer.attributes?.delete?.("hidden");
    else drawer.setAttribute?.("hidden", "");
    btnSetTrigger.setAttribute("aria-expanded", String(open));
    // Opening drawer expands strictly downward (0 px top shift) and clears visible bottom chrome
    if (open) {
      const vw = Math.max(320, win.innerWidth || doc.documentElement.clientWidth || 800);
      const vh = Math.max(240, win.innerHeight || doc.documentElement.clientHeight || 600);
      const rootStyle =
        typeof win.getComputedStyle === "function"
          ? win.getComputedStyle(doc.documentElement)
          : null;
      const rawTabbarH = parseFloat(rootStyle?.getPropertyValue?.("--hl-tabbar") || "0") || 0;
      const { drawerBottomCeiling } = measureBottomClearance(
        vw,
        vh,
        active.isTouchSession,
        rawTabbarH,
      );
      const cardTop = Number.isFinite(active.placedTop)
        ? active.placedTop
        : Math.round(active.card.getBoundingClientRect?.().top || 0);
      const closedBottom = cardTop + closedH;
      const availH = Math.max(0, Math.floor(drawerBottomCeiling - closedBottom));
      drawer.style.maxHeight = `${availH}px`;
    }
    emitStateChange();
  }

  function syncLatchUi() {
    if (!active) return;
    const isLatched = Boolean(active.latched && active.state === "reading");
    if (isLatched) active.card.dataset.latched = "true";
    else delete active.card.dataset.latched;
    active.dom.btnLatch?.setAttribute("aria-pressed", String(isLatched));
    if (active.dom.btnLatch) {
      active.dom.btnLatch.textContent = isLatched ? "⏸" : "▶";
    }
  }

  function setOverlayState(nextState, reason = "") {
    if (!active) return;
    const prevState = active.state;
    const shouldFlushSpeed = Boolean(active.throttling || active.wheelSpeedDirty);
    active.state = nextState;
    active.card.dataset.state = nextState;

    if (nextState !== "reading") {
      active.latched = false;
      active.throttling = false;
      active.wheelSpeedLastDelta = 0;
      if (active.wheelSpeedAcc) active.wheelSpeedAcc.accPx = 0;
      clearWheelTelemetryTimer();
      delete active.card.dataset.throttling;
      stopPlaybackTimer();
      if (nextState !== "scrubbing") {
        clearWheelSession();
        active.holdPointerId = null;
      }
      // Synchronously flush sticky WPM on pause, scrub, or natural "done"
      if (shouldFlushSpeed) {
        active.wheelSpeedDirty = false;
        persistSettings({ wpm: settings.wpm }, { flushNow: true });
      }
    }

    syncLatchUi();
    renderStage(reason);
    emitStateChange();

    if (prevState !== nextState && active.srNode) {
      const unit = active.units[active.unitIndex];
      if (nextState === "paused" && unit) {
        active.srNode.textContent = `Paused at ${unit.display}, word ${unit.firstTokenIndex + 1} of ${active.tokens.length}, ${settings.wpm} words per minute.`;
      } else if (nextState === "done") {
        active.srNode.textContent = `Finished reading ${active.tokens.length} words.`;
      }
    }
  }

  /**
   * Step forward by 1 unit from the active playback clock, honoring
   * sentinel auto-pause and end-of-message `"done"` completion.
   * Returns `true` if reading continues to the next unit, or `false` if stopped.
   */
  function stepPlaybackUnit() {
    if (!active || active.state !== "reading") return false;
    if (active.unitIndex + 1 >= active.units.length) {
      setOverlayState("done");
      return false;
    }
    active.unitIndex += 1;
    const nextUnit = active.units[active.unitIndex];
    if (nextUnit?.kind === "sentinel" && settings.codeHandling === "pause") {
      active.pausedAtSentinelIndex = active.unitIndex;
      setOverlayState("paused", "Block sentinel");
      return false;
    }
    renderStage();
    return true;
  }

  /**
   * `requestAnimationFrame` + `performance.now()` drift-free accumulator clock
   * in browser runtimes, with deterministic `setTimeout` fallback in synthetic Node
   * mock DOM environments without `requestAnimationFrame`.
   */
  function scheduleCurrentUnitAdvance(remainingFraction = 1) {
    if (!active || active.state !== "reading") return;
    stopPlaybackTimer();
    const unit = active.units[active.unitIndex];
    if (!unit) {
      setOverlayState("done");
      return;
    }

    const fullMs = Math.max(20, computeUnitDwellMs(unit, settings));
    const frac = clampNumber(remainingFraction, 0.05, 1, 1);
    const now = win.performance?.now?.() ?? Date.now();
    active.wordStartedAt = now;
    active.wordPlannedMs = Math.max(20, Math.round(fullMs * frac));
    active.accumulatedMs = 0;
    active.lastTickAt = now;

    if (typeof win.requestAnimationFrame === "function") {
      const tickFrame = (frameTs) => {
        if (!active || active.state !== "reading") return;
        active.advanceRafId = null;
        const ts = Number.isFinite(frameTs) ? frameTs : (win.performance?.now?.() ?? Date.now());
        const dt = Math.max(0, ts - active.lastTickAt);
        active.lastTickAt = ts;
        // Clamp huge background-tab dt spikes so resume never bursts past multiple words in 1 frame
        active.accumulatedMs += Math.min(dt, Math.max(active.wordPlannedMs, 250));

        if (active.accumulatedMs >= active.wordPlannedMs) {
          const carry = Math.max(0, active.accumulatedMs - active.wordPlannedMs);
          if (!stepPlaybackUnit()) return;
          const nextUnit = active.units[active.unitIndex];
          const nextFullMs = Math.max(20, computeUnitDwellMs(nextUnit, settings));
          active.wordStartedAt = ts;
          active.wordPlannedMs = nextFullMs;
          active.accumulatedMs = Math.min(carry, nextFullMs * 0.45);
        }

        if (active && active.state === "reading") {
          active.advanceRafId = win.requestAnimationFrame(tickFrame);
        }
      };
      active.advanceRafId = win.requestAnimationFrame(tickFrame);
      return;
    }

    active.advanceTimer = win.setTimeout(() => {
      if (!active || active.state !== "reading") return;
      active.advanceTimer = null;
      if (stepPlaybackUnit()) {
        scheduleCurrentUnitAdvance(1);
      }
    }, active.wordPlannedMs);
  }

  function rescheduleLiveDwell() {
    if (!active || active.state !== "reading") return;
    const unit = active.units[active.unitIndex];
    if (!unit) return;

    if (active.advanceRafId !== null && typeof win.requestAnimationFrame === "function") {
      const doneFraction = clampNumber(
        active.accumulatedMs / Math.max(1, active.wordPlannedMs),
        0,
        0.92,
        0,
      );
      const nextFullMs = Math.max(20, computeUnitDwellMs(unit, settings));
      active.wordPlannedMs = nextFullMs;
      active.accumulatedMs = nextFullMs * doneFraction;
      return;
    }

    if (active.advanceTimer !== null) {
      const now = win.performance?.now?.() ?? Date.now();
      const elapsed = Math.max(0, now - active.wordStartedAt);
      const planned = Math.max(1, active.wordPlannedMs);
      const remainingFraction = Math.max(0.08, 1 - elapsed / planned);
      scheduleCurrentUnitAdvance(remainingFraction);
    }
  }

  /**
   * Position the base overlay card relative to the prose column, pressed word rect,
   * topbar, and bottom chrome. Always measures the CLOSED base card height
   * (`150 px` desktop / `180 px` touch) so opening the downward settings drawer
   * never shifts the ORP word.
   */
  function positionCard() {
    if (!active) return;
    reconnectSurfaceIfNeeded();
    const { card, surface, anchorY, anchorTop, anchorBottom, isTouchSession, dom } = active;
    const vw = Math.max(320, win.innerWidth || doc.documentElement.clientWidth || 800);
    const vh = Math.max(240, win.innerHeight || doc.documentElement.clientHeight || 600);
    const sRect = surface?.isConnected
      ? surface.getBoundingClientRect()
      : { left: Math.round(vw * 0.14), width: Math.round(vw * 0.72), top: Math.round(vh * 0.3) };

    const rootStyle =
      typeof win.getComputedStyle === "function"
        ? win.getComputedStyle(doc.documentElement)
        : null;
    const rawBarH = parseFloat(rootStyle?.getPropertyValue?.("--hl-bar-h") || "0") || 0;
    const rawTabbarH = parseFloat(rootStyle?.getPropertyValue?.("--hl-tabbar") || "0") || 0;
    const topObstacleH = clampNumber(rawBarH, 0, 96, 0);
    const minTop = Math.max(12, Math.round(topObstacleH + 8));

    const { hasVisibleTabbar, drawerBottomCeiling, bottomReserved } = measureBottomClearance(
      vw,
      vh,
      isTouchSession,
      rawTabbarH,
    );

    const baseCardH = isTouchSession ? 180 : 150;
    const maxTop = Math.max(minTop, Math.floor(drawerBottomCeiling - baseCardH));

    const wordTop = Number.isFinite(anchorTop)
      ? anchorTop
      : Number.isFinite(anchorY)
        ? anchorY - 10
        : sRect.top + 28;
    const wordBottom = Number.isFinite(anchorBottom) ? anchorBottom : wordTop + 20;

    let cardW;
    let left;
    let top;

    if (isTouchSession || (vw <= 700 && hasVisibleTabbar)) {
      // Phone / touch: centered full-width sheet, >= 44 px above pressed word
      cardW = Math.min(520, vw - 24);
      left = Math.round((vw - cardW) / 2);
      const aboveTop = wordTop - baseCardH - 48;
      if (aboveTop >= minTop) {
        top = Math.round(Math.min(aboveTop, maxTop));
      } else {
        top = Math.round(clampNumber(wordBottom + 24, minTop, maxTop, minTop));
      }
    } else if (vw <= 700) {
      // Narrow desktop mouse pane: anchor near pressed word
      cardW = Math.min(520, vw - 20);
      left = Math.round((vw - cardW) / 2);
      top = Math.round(clampNumber(wordTop - 44, minTop, maxTop, minTop));
    } else {
      // Desktop: flush left-aligned with prose column, width clamp(360px, col, 520px)
      cardW = Math.round(clampNumber(sRect.width, 360, Math.min(520, vw - 24), 520));
      left = Math.round(clampNumber(sRect.left, 12, Math.max(12, vw - cardW - 12), 12));
      top = Math.round(clampNumber(wordTop - 52, minTop, maxTop, minTop));
    }

    active.placedTop = top;
    active.baseCardH = baseCardH;
    active.bottomReserved = bottomReserved;
    card.style.width = `${cardW}px`;
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;

    if (dom?.drawer && !dom.drawer.hidden) {
      const availDrawerH = Math.max(0, Math.floor(drawerBottomCeiling - (top + baseCardH)));
      dom.drawer.style.maxHeight = `${availDrawerH}px`;
    }
  }

  function renderWhisperLane(tokens, unit) {
    if (!active) return;
    const { whisperLane, whisper } = active.dom;
    const parts = buildPausedWhisperParts(tokens, unit, 3);
    whisperLane.dataset.mono = String(Boolean(parts.mono));
    whisper.title = parts.text;

    while (whisper.childNodes.length) {
      whisper.childNodes[0].remove?.();
      if (whisper.childNodes.length && !whisper.childNodes[0].remove) {
        whisper.childNodes = [];
        break;
      }
    }
    whisper.textContent = "";

    if (parts.mono) {
      whisper.textContent = parts.focus;
      return;
    }
    if (parts.before) {
      whisper.append(el(doc, "span", { text: parts.before }));
    }
    if (parts.focus) {
      whisper.append(el(doc, "strong", { text: parts.focus }));
    }
    if (parts.after) {
      whisper.append(el(doc, "span", { text: parts.after }));
    }
  }

  function renderStage(overrideBadge = "") {
    if (!active) return;
    const { units, tokens, unitIndex, dom, card } = active;
    const unit = units[unitIndex] ?? units[0];
    if (!unit) return;

    card.dataset.orp = settings.orpHighlight ? "on" : "off";

    const isSentinel = unit.kind === "sentinel";
    const isTechnical = Boolean(unit.isTechnical && !isSentinel);
    const glyphCount = toGlyphs(unit.display).length;

    if (isSentinel) card.dataset.sentinel = "true";
    else delete card.dataset.sentinel;

    if (!isSentinel && unit.leadingEllipsis) card.dataset.leadingEllipsis = "true";
    else delete card.dataset.leadingEllipsis;

    dom.wordBox.dataset.technical = String(isTechnical);
    dom.wordBox.dataset.long = String(!isSentinel && !isTechnical && glyphCount > 15 && glyphCount <= 22);
    dom.wordBox.dataset.veryLong = String(!isSentinel && glyphCount > (isTechnical ? 24 : 22));
    dom.wordBox.dataset.sentinel = String(isSentinel);

    if (isSentinel) {
      dom.sentinelCard.hidden = false;
      dom.sentinelBadge.textContent =
        unit.sentinelBadge || (unit.sentinelKind === "table" ? "TABLE" : "CODE");
      dom.sentinelDetail.textContent = unit.sentinelDetail || unit.display;
      dom.pre.textContent = "";
      dom.pivot.textContent = "";
      dom.post.textContent = "";
    } else {
      dom.sentinelCard.hidden = true;
      const { pre, pivot, post } = splitAtOrp(unit.display, unit.orpIndex);
      dom.pre.textContent = pre;
      dom.pivot.textContent = pivot;
      dom.post.textContent = post;
    }

    if (unit.tokenTag) {
      dom.tokenTag.hidden = false;
      dom.tokenTag.textContent = unit.tokenTag;
    } else {
      dom.tokenTag.hidden = true;
      dom.tokenTag.textContent = "";
    }

    let stateText = overrideBadge || active.flashBadge || "";
    if (!stateText) {
      if (active.state === "reading") {
        if (active.wheelSession?.sector === "down") stateText = "Controls ↓";
        else if (active.throttling) stateText = "Speed";
        else if (active.latched) stateText = settings.mode === "2w" ? "Locked · 2w" : "Locked";
        else stateText = settings.mode === "2w" ? "Reading · 2w" : "Reading";
      } else if (active.state === "scrubbing") {
        stateText = "Scrubbing";
      } else if (active.state === "done") {
        stateText = "Done";
      } else if (isSentinel) {
        stateText = "Block sentinel";
      } else {
        stateText = "Paused";
      }
    }
    dom.stateLabel.textContent = stateText;

    renderWhisperLane(tokens, unit);

    const firstWordNum = Math.min(tokens.length, (unit.firstTokenIndex ?? 0) + 1);
    const lastWordNum = Math.min(tokens.length, (unit.lastTokenIndex ?? 0) + 1);
    dom.position.textContent =
      unit.isPair && lastWordNum > firstWordNum
        ? `${firstWordNum}–${lastWordNum} / ${tokens.length}`
        : `${lastWordNum} / ${tokens.length}`;

    // Progress scrub rail + playhead thumb + ARIA slider values
    const progress = units.length <= 1 ? 1 : unitIndex / (units.length - 1);
    const pctStr = progress.toFixed(4);
    dom.rail.style.setProperty("--rsvp-progress", pctStr);
    dom.railFill.style.setProperty("--rsvp-progress", pctStr);
    dom.rail.setAttribute("aria-valuemin", "1");
    dom.rail.setAttribute("aria-valuemax", String(Math.max(1, units.length)));
    dom.rail.setAttribute("aria-valuenow", String(unitIndex + 1));

    // Transient --gold WPM telemetry while wheel-scrolling speed (900 ms decay -> 0 gold at rest)
    if (active.state === "reading" && active.throttling) {
      const ratio = clampNumber((settings.wpm - MIN_WPM) / (MAX_WPM - MIN_WPM), 0.04, 1, 0.22);
      dom.throttleMeter.hidden = false;
      dom.throttleFill.style.setProperty("--rsvp-throttle-ratio", ratio.toFixed(3));
      const delta = active.wheelSpeedLastDelta || 0;
      const sign = delta >= 0 ? "+" : "−";
      dom.hudText.textContent = `${settings.wpm} wpm  ${sign}${Math.abs(delta)}`;
      dom.wpmLabel.textContent = `${settings.wpm} wpm · ${settings.mode}`;
    } else {
      dom.throttleMeter.hidden = true;
      dom.wpmLabel.textContent = `${settings.wpm} wpm · ${settings.mode}`;
      if (active.state === "reading") {
        if (active.wheelSession?.sector === "down") {
          dom.hudText.textContent = "Release to pause & open controls";
        } else if (active.latched) {
          dom.hudText.textContent = "Locked · scroll WPM · click to pause";
        } else {
          dom.hudText.textContent = active.isTouchSession
            ? "Holding · ↓ Controls · ←/→ Scrub"
            : "Holding · Right-click Lock · ↓ Controls · ←/→ Scrub · wheel WPM";
        }
      } else if (active.state === "scrubbing") {
        const deltaWords =
          unit.firstTokenIndex - (active.scrubOriginTokenIndex ?? unit.firstTokenIndex);
        const via =
          active.railScrubPointerId !== null
            ? "rail"
            : active.wheelSession
              ? "wheel"
              : "right-drag";
        dom.hudText.textContent =
          deltaWords >= 0
            ? `+${deltaWords} words › (${via})`
            : `‹ −${Math.abs(deltaWords)} words (${via})`;
      } else if (active.state === "done") {
        dom.hudText.textContent = "Finished · hold stage or ▶ to replay";
      } else if (isSentinel) {
        dom.hudText.textContent = "Auto-paused · hold or ▶ to skip";
      } else {
        dom.hudText.textContent = "Paused · hold stage for wheel · wheel steps ±1w";
      }
    }

    paintWordHighlight();
  }

  function syncSettingsControls() {
    if (!active) return;
    const { dom } = active;
    if (!active.throttling) {
      dom.wpmLabel.textContent = `${settings.wpm} wpm · ${settings.mode}`;
    }
    dom.btn1w.setAttribute("aria-pressed", String(settings.mode === "1w"));
    dom.btn2w.setAttribute("aria-pressed", String(settings.mode === "2w"));
    dom.modeVal.textContent = settings.mode;
    dom.rangeWpm.value = String(settings.wpm);
    dom.rangeWpmVal.textContent = `${settings.wpm} wpm`;
    for (const p of dom.presetButtons) {
      p.btn.setAttribute("aria-pressed", String(settings.wpm === p.wpm));
    }
    dom.rangeDwell.value = String(settings.dwellStrength);
    dom.rangeDwellVal.textContent = `${settings.dwellStrength}%`;

    dom.switchPunct.btn.setAttribute("aria-checked", String(settings.punctuationPauses));
    dom.switchPunct.btn.setAttribute("aria-pressed", String(settings.punctuationPauses));
    dom.switchPunct.textNode.textContent = settings.punctuationPauses ? "On" : "Off";

    const autoPauseCode = settings.codeHandling !== "skip";
    dom.switchCode.btn.setAttribute("aria-checked", String(autoPauseCode));
    dom.switchCode.btn.setAttribute("aria-pressed", String(autoPauseCode));
    dom.switchCode.textNode.textContent = autoPauseCode ? "Auto-pause" : "Skip";

    dom.switchOrp.btn.setAttribute("aria-checked", String(settings.orpHighlight));
    dom.switchOrp.btn.setAttribute("aria-pressed", String(settings.orpHighlight));
    dom.switchOrp.textNode.textContent = settings.orpHighlight ? "On" : "Off";
  }

  function rebuildUnitsPreservingToken(nextPatch, { flushNow = true } = {}) {
    const prevTokenIdx = active
      ? active.units[active.unitIndex]?.firstTokenIndex ?? 0
      : 0;
    persistSettings(nextPatch, { flushNow });
    if (!active) return;
    let nextUnits = buildRsvpUnits(active.tokens, settings);
    if (!nextUnits.length) {
      nextUnits = buildRsvpUnits(active.tokens, { ...settings, codeHandling: "pause" });
    }
    active.units = nextUnits;
    active.unitIndex = findUnitIndexForToken(nextUnits, prevTokenIdx);
    renderStage();
  }

  /**
   * Advance past an auto-paused sentinel when the user deliberately
   * holds or latches again. Returns false if the sentinel was the final unit
   * (transitioning cleanly to `"done"`).
   */
  function advancePastPausedSentinelIfNeeded() {
    if (!active) return false;
    if (active.state === "done") {
      active.unitIndex = 0;
      active.pausedAtSentinelIndex = -1;
      return true;
    }
    const cur = active.units[active.unitIndex];
    if (active.state === "paused" && cur?.kind === "sentinel") {
      if (active.unitIndex + 1 < active.units.length) {
        active.unitIndex += 1;
        active.pausedAtSentinelIndex = -1;
        const nextCur = active.units[active.unitIndex];
        if (nextCur?.kind === "sentinel" && settings.codeHandling === "pause") {
          active.pausedAtSentinelIndex = active.unitIndex;
          setOverlayState("paused", "Block sentinel");
          return false;
        }
        return true;
      }
      setOverlayState("done");
      return false;
    }
    return true;
  }

  function beginReadingHold({ pointerId = null, clientX = 0, clientY = 0, latched = false } = {}) {
    if (!active) return;
    if (!advancePastPausedSentinelIfNeeded()) return;

    // If starting directly on a sentinel at launch, auto-pause immediately
    const cur = active.units[active.unitIndex];
    if (
      cur?.kind === "sentinel" &&
      settings.codeHandling === "pause" &&
      active.pausedAtSentinelIndex !== active.unitIndex
    ) {
      active.pausedAtSentinelIndex = active.unitIndex;
      setOverlayState("paused", "Block sentinel");
      return;
    }

    clearWheelSession();
    active.latched = Boolean(latched);
    active.holdPointerId = latched ? null : pointerId;
    active.throttling = false;
    active.wheelSpeedLastDelta = 0;
    clearWheelTelemetryTimer();
    delete active.card.dataset.throttling;

    if (!latched) {
      const cueTimerId = win.setTimeout(() => {
        if (!active?.wheelSession) return;
        active.wheelSession.cueTimerId = null;
        active.wheelSession.cueVisible = true;
        active.card.dataset.wheelCues = "visible";
      }, WHEEL_CUE_DELAY_MS);
      active.wheelSession = {
        originX: Number(clientX) || 0,
        originY: Number(clientY) || 0,
        sector: "center",
        isTouch: Boolean(active.isTouchSession),
        cueVisible: false,
        cueTimerId,
        scrubAnchorX: 0,
        scrubStartUnitIndex: active.unitIndex,
        scrubOriginTokenIndex: active.units[active.unitIndex]?.firstTokenIndex ?? 0,
        holdPausedForDown: false,
        edgeDriftTimerId: null,
        edgeDriftDir: 0,
      };
      active.card.dataset.wheel = "center";
    }

    setOverlayState("reading");
    scheduleCurrentUnitAdvance(1);
  }

  /**
   * Lock into hands-free reading immediately (used by right-click lock & host bridges).
   */
  function lockHandsFree() {
    if (!active) return false;
    suppressContextMenuUntil = Date.now() + 2000;
    suppressNextClickUntil = Date.now() + 500;
    clearNativeSelection();

    if (active.state === "reading" || active.state === "scrubbing") {
      const pausedForDown = Boolean(active.wheelSession?.holdPausedForDown);
      const wasScrubbing = active.state === "scrubbing";
      clearWheelSession();
      active.latched = true;
      active.holdPointerId = null;
      active.scrubPointerId = null;
      active.railScrubPointerId = null;
      active.state = "reading";
      active.card.dataset.state = "reading";
      if (
        wasScrubbing ||
        pausedForDown ||
        (active.advanceTimer === null && active.advanceRafId === null)
      ) {
        scheduleCurrentUnitAdvance(1);
      }
      syncLatchUi();
      renderStage();
      emitStateChange();
      return true;
    }

    beginReadingHold({ latched: true });
    return Boolean(active?.state === "reading" && active?.latched);
  }

  /**
   * Toggle hands-free latched reading.
   */
  function toggleLatch() {
    if (!active) return false;
    if (active.state === "reading") {
      setOverlayState("paused");
      return false;
    }
    beginReadingHold({ latched: true });
    return active.state === "reading" && active.latched;
  }

  function stepScrubUnits(delta) {
    if (!active || !delta) return;
    if (active.state === "reading") {
      setOverlayState("paused");
    }
    const maxIdx = Math.max(0, active.units.length - 1);
    const nextIdx = clampNumber(active.unitIndex + delta, 0, maxIdx, active.unitIndex);
    if (nextIdx !== active.unitIndex || active.state === "done") {
      active.unitIndex = nextIdx;
      active.pausedAtSentinelIndex = -1;
      if (active.state === "done" && nextIdx < maxIdx) {
        setOverlayState("paused");
      } else {
        renderStage();
      }
    }
  }

  function closeOverlay() {
    cancelArming();
    if (!active) return;
    const closing = active;
    active = null;
    if (closing.advanceTimer !== null) win.clearTimeout(closing.advanceTimer);
    if (closing.advanceRafId !== null && typeof win.cancelAnimationFrame === "function") {
      win.cancelAnimationFrame(closing.advanceRafId);
    }
    if (closing.flashTimer !== null) win.clearTimeout(closing.flashTimer);
    if (closing.wheelTelemetryTimer !== null) win.clearTimeout(closing.wheelTelemetryTimer);
    if (closing.wheelSession?.cueTimerId !== null && closing.wheelSession?.cueTimerId !== undefined) {
      win.clearTimeout(closing.wheelSession.cueTimerId);
    }
    if (closing.wheelSession?.edgeDriftTimerId !== null && closing.wheelSession?.edgeDriftTimerId !== undefined) {
      win.clearTimeout(closing.wheelSession.edgeDriftTimerId);
    }
    if (closing.throttling || closing.wheelSpeedDirty) {
      persistSettings({ wpm: settings.wpm }, { flushNow: true });
    } else {
      void settingsStore.flush?.();
    }
    clearWordHighlight();
    closing.surface?.classList?.remove?.("hl-rsvp-source-active");
    closing.surfaceObserver?.disconnect?.();
    doc.documentElement.classList.remove("hl-rsvp-lock");
    if (doc.body?.style) {
      doc.body.style.userSelect = closing.prevBodyUserSelect ?? "";
      doc.body.style.webkitUserSelect = closing.prevBodyWebkitUserSelect ?? "";
    }
    closing.shadowLockStyle?.remove?.();
    closing.cleanupListeners?.();
    closing.card?.remove();
    const closingUnit = closing.units?.[closing.unitIndex] ?? null;
    const closingSnapshot = {
      unitIndex: closing.unitIndex,
      tokenIndex: closingUnit?.firstTokenIndex ?? 0,
      tokenCount: closing.tokens?.length ?? 0,
      display: closingUnit?.display ?? "",
    };
    try {
      closing.onOpenCleanup?.(closingSnapshot);
    } catch {
      /* ignore shell cleanup error */
    }
    try {
      options.onClose?.(closingSnapshot);
    } catch {
      /* ignore shell callback error */
    }
  }

  /**
   * Copy source message text to clipboard from paused bar.
   */
  async function copySourceText() {
    if (!active) return false;
    const textToCopy = String(active.fullText ?? "").trim();
    if (!textToCopy) return false;

    let copied = false;
    try {
      if (win.navigator?.clipboard?.writeText) {
        await win.navigator.clipboard.writeText(textToCopy);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      try {
        const ta = doc.createElement("textarea");
        ta.value = textToCopy;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        (doc.body ?? doc.documentElement).append(ta);
        ta.select?.();
        copied = Boolean(doc.execCommand?.("copy"));
        ta.remove();
      } catch {
        copied = false;
      }
    }

    if (active) {
      if (active.flashTimer !== null) win.clearTimeout(active.flashTimer);
      active.flashBadge = copied ? "Copied" : "Copy failed";
      renderStage();
      if (active.srNode) {
        active.srNode.textContent = copied ? "Copied message text." : "Could not copy text.";
      }
      active.flashTimer = win.setTimeout(() => {
        if (!active) return;
        active.flashTimer = null;
        active.flashBadge = "";
        renderStage();
      }, 1200);
    }
    return copied;
  }

  /**
   * Dismiss reader and place native browser text selection on the
   * currently paused word/phrase so touch and desktop users can drag selection handles.
   */
  function selectUnderlyingText() {
    if (!active) return false;
    reconnectSurfaceIfNeeded();
    const { spans, units, unitIndex, surface } = active;
    const unit = units[unitIndex] ?? units[0];
    closeOverlay();
    suppressArmUntil = Date.now() + 1200;
    if (!unit || !spans?.length) return false;

    const range = createRangeForCharSpan(doc, spans, unit.innerStart, unit.innerEnd);
    if (!range) return false;
    try {
      const sel = win.getSelection?.();
      if (!sel) return false;
      sel.removeAllRanges?.();
      sel.addRange?.(range);
      surface?.focus?.({ preventScroll: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Open the RSVP overlay on `surfaceEl`.
   */
  function openForElement(
    surfaceEl,
    {
      startTokenIndex = 0,
      anchorY = null,
      anchorTop = null,
      anchorBottom = null,
      pointerType = "mouse",
      autoHold = false,
      latched = false,
      holdPointerId = null,
      holdClientX = 0,
      holdClientY = 0,
    } = {},
  ) {
    if (destroyed || !surfaceEl) return false;
    const { fullText, spans } = collectTextNodeSpans(surfaceEl, doc);
    const tokens = tokenizeRsvpText(fullText);
    if (!tokens.length) return false;

    closeOverlay();

    let units = buildRsvpUnits(tokens, settings);
    if (!units.length) {
      units = buildRsvpUnits(tokens, { ...settings, codeHandling: "pause" });
    }
    const initialUnitIndex = findUnitIndexForToken(units, startTokenIndex);
    const isTouchSession = pointerType === "touch";

    clearNativeSelection(surfaceEl);
    doc.documentElement.classList.add("hl-rsvp-lock");
    const prevBodyUserSelect = doc.body?.style?.userSelect ?? "";
    const prevBodyWebkitUserSelect = doc.body?.style?.webkitUserSelect ?? "";
    if (doc.body?.style) {
      doc.body.style.userSelect = "none";
      doc.body.style.webkitUserSelect = "none";
    }
    let shadowLockStyle = null;
    try {
      const rootNode = surfaceEl.getRootNode?.();
      if (rootNode && rootNode !== doc && rootNode.nodeType === 11) {
        shadowLockStyle = doc.createElement("style");
        shadowLockStyle.dataset.hlRsvpShadowLock = "true";
        shadowLockStyle.textContent =
          "*, *::before, *::after { -webkit-user-select: none !important; user-select: none !important; } ::selection { background: transparent !important; }";
        rootNode.append(shadowLockStyle);
      }
    } catch {
      shadowLockStyle = null;
    }
    surfaceEl.classList?.add?.("hl-rsvp-source-active");

    const speakerName =
      (typeof options.resolveSpeaker === "function"
        ? options.resolveSpeaker(surfaceEl)
        : resolveSpeakerLabel(surfaceEl, doc)) || "Reader";

    // 1. Header Strip (30 px — speaker mark, speaker name, technical tag, state, position, close)
    const speakerMark = el(doc, "span", { class: "hl-rsvp-speaker-mark", "aria-hidden": "true" });
    const speakerEl = el(doc, "span", { class: "hl-rsvp-speaker", text: speakerName });
    const tokenTag = el(doc, "span", { class: "hl-rsvp-token-tag", hidden: true });
    const stateLabel = el(doc, "span", { class: "hl-rsvp-state-label", text: "Paused" });
    const position = el(doc, "span", { class: "hl-rsvp-position" });
    const btnClose = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-close",
      "aria-label": "Close speed reader",
      title: "Close (Esc)",
      text: "×",
      onclick: () => closeOverlay(),
    });
    const head = el(doc, "div", { class: "hl-rsvp-head" }, [
      el(doc, "div", { class: "hl-rsvp-head-left" }, [speakerMark, speakerEl, tokenTag, stateLabel]),
      el(doc, "div", { class: "hl-rsvp-head-right" }, [position, btnClose]),
    ]);

    // 2. Reticle Reading Stage (58 px — framed by top/bottom hairlines + 36% ORP reticle ticks)
    const pre = el(doc, "span", { class: "hl-rsvp-pre" });
    const pivot = el(doc, "span", { class: "hl-rsvp-pivot" });
    const post = el(doc, "span", { class: "hl-rsvp-post" });
    const pivotWrap = el(doc, "span", { class: "hl-rsvp-pivot-wrap" }, [pre, pivot, post]);

    const sentinelBadge = el(doc, "span", { class: "hl-rsvp-sentinel-badge" });
    const sentinelDetail = el(doc, "span", { class: "hl-rsvp-sentinel-detail" });
    const sentinelCard = el(
      doc,
      "div",
      { class: "hl-rsvp-sentinel-card", hidden: true },
      [sentinelBadge, sentinelDetail],
    );

    const wordBox = el(doc, "div", { class: "hl-rsvp-word", "aria-hidden": "true" }, [
      pivotWrap,
      sentinelCard,
    ]);
    const wheelCues = el(doc, "div", { class: "hl-rsvp-wheel-cues", "aria-hidden": "true" }, [
      el(doc, "span", { class: "hl-rsvp-wheel-cue hl-rsvp-wheel-cue-up", text: "Right-click Lock" }),
      el(doc, "span", { class: "hl-rsvp-wheel-cue hl-rsvp-wheel-cue-down", text: "↓ ◇ Controls" }),
      el(doc, "span", { class: "hl-rsvp-wheel-cue hl-rsvp-wheel-cue-left", text: "← Rewind" }),
      el(doc, "span", { class: "hl-rsvp-wheel-cue hl-rsvp-wheel-cue-right", text: "→ Forward" }),
    ]);

    const stage = el(
      doc,
      "div",
      {
        class: "hl-rsvp-stage",
        title:
          "Hold left button (Right-click = Lock · ↓ Controls · ←/→ Scrub) · Scroll wheel = WPM when locked/engaged, ±1w when paused",
      },
      [
        el(doc, "span", { class: "hl-rsvp-reticle-top", "aria-hidden": "true" }),
        el(doc, "span", { class: "hl-rsvp-reticle-bot", "aria-hidden": "true" }),
        wheelCues,
        wordBox,
      ],
    );

    // 3. Dedicated Whisper Lane (20 px — strictly below bottom reticle rail, hidden while reading)
    const whisper = el(doc, "span", { class: "hl-rsvp-whisper" });
    const whisperLane = el(doc, "div", { class: "hl-rsvp-whisper-lane" }, [whisper]);

    // 4. Progress Scrub Rail (10 px band centering 3 px track + >= 24 px touch hit band + lit playhead node)
    const railFill = el(doc, "div", { class: "hl-rsvp-rail-fill" });
    const railThumb = el(doc, "span", { class: "hl-rsvp-rail-thumb", "aria-hidden": "true" });
    const railTrack = el(doc, "div", { class: "hl-rsvp-rail-track" }, [railFill, railThumb]);
    const rail = el(
      doc,
      "div",
      {
        class: "hl-rsvp-rail",
        role: "slider",
        "aria-label": "Reading position scrub rail",
        title: "Drag to scrub words",
      },
      [railTrack],
    );

    // 5. Minimalist Receding Footer (30 px — quiet hint + compact latch + `◇ 300 wpm · 1w` set trigger)
    const throttleFill = el(doc, "div", { class: "hl-rsvp-throttle-fill" });
    const throttleMeter = el(
      doc,
      "span",
      { class: "hl-rsvp-throttle-meter", "aria-hidden": "true", hidden: true },
      [throttleFill],
    );
    const hudText = el(doc, "span", { class: "hl-rsvp-hud-text" });
    const hud = el(doc, "div", { class: "hl-rsvp-hud", "aria-hidden": "true" }, [
      throttleMeter,
      hudText,
    ]);

    const btnLatch = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-btn hl-rsvp-btn-latch",
      "aria-label": "Hands-free reading latch",
      "aria-pressed": "false",
      title: "Hands-free reading latch (Space)",
      text: "▶",
      onclick: () => {
        toggleLatch();
      },
    });

    const drawer = el(doc, "div", { class: "hl-rsvp-drawer", hidden: true });
    const setDiamond = el(doc, "span", {
      class: "hl-rsvp-set-diamond",
      "data-kind": "set",
      "aria-hidden": "true",
    });
    const wpmLabel = el(doc, "span", {
      class: "hl-rsvp-wpm",
      text: `${settings.wpm} wpm · ${settings.mode}`,
    });
    const btnSetTrigger = el(
      doc,
      "button",
      {
        type: "button",
        class: "hl-rsvp-btn hl-rsvp-set-trigger",
        "data-kind": "set",
        "aria-label": "Speed reader settings",
        "aria-expanded": "false",
        title: "Reader settings",
        onclick: () => {
          setDrawerOpen(drawer.hidden);
        },
      },
      [setDiamond, wpmLabel],
    );

    const bar = el(doc, "div", { class: "hl-rsvp-bar" }, [
      hud,
      el(doc, "div", { class: "hl-rsvp-actions" }, [btnLatch, btnSetTrigger]),
    ]);

    // Touch escape row (Copy message + Select text)
    const btnCopy = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-btn hl-rsvp-btn-copy",
      "aria-label": "Copy message text",
      title: "Copy message text",
      text: "Copy message",
      onclick: () => {
        void copySourceText();
      },
    });
    const btnSelectText = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-btn hl-rsvp-btn-select",
      "aria-label": "Select text in message",
      title: "Close reader and select current word in message",
      text: "Select text",
      onclick: () => {
        selectUnderlyingText();
      },
    });
    const touchBar = el(doc, "div", { class: "hl-rsvp-touch-bar" }, [
      el(doc, "div", { class: "hl-rsvp-touch-actions" }, [btnCopy, btnSelectText]),
      el(doc, "span", { text: "Drag rail to scrub" }),
    ]);

    // 6. Downward Inline Settings Drawer
    const rangeWpmVal = el(doc, "span", {
      class: "hl-rsvp-range-val",
      text: `${settings.wpm} wpm`,
    });
    const rangeWpm = el(doc, "input", {
      type: "range",
      min: String(MIN_WPM),
      max: String(MAX_WPM),
      step: "10",
      value: String(settings.wpm),
      "aria-label": "Reading speed in words per minute",
      oninput: (ev) => {
        persistSettings({ wpm: Number(ev.target.value) }, { flushNow: false });
        if (active?.state === "reading") rescheduleLiveDwell();
        renderStage();
      },
      onchange: (ev) => {
        persistSettings({ wpm: Number(ev.target.value) }, { flushNow: true });
      },
    });

    const presetButtons = SPEED_PRESET_WPMS.map((presetWpm) => {
      const btn = el(doc, "button", {
        type: "button",
        class: "hl-rsvp-preset",
        "aria-pressed": String(settings.wpm === presetWpm),
        text: String(presetWpm),
        onclick: () => {
          persistSettings({ wpm: presetWpm }, { flushNow: true });
          if (active?.state === "reading") rescheduleLiveDwell();
          renderStage();
        },
      });
      return { wpm: presetWpm, btn };
    });

    const btn1w = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-mode-btn",
      "aria-pressed": String(settings.mode === "1w"),
      title: "1-word RSVP mode",
      text: "1 word",
      onclick: () => rebuildUnitsPreservingToken({ mode: "1w" }),
    });
    const btn2w = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-mode-btn",
      "aria-pressed": String(settings.mode === "2w"),
      title: "2-word smart phrase mode",
      text: "2 words",
      onclick: () => rebuildUnitsPreservingToken({ mode: "2w" }),
    });
    const modeVal = el(doc, "span", { class: "hl-rsvp-range-val", text: settings.mode });

    const rangeDwellVal = el(doc, "span", {
      class: "hl-rsvp-range-val",
      text: `${settings.dwellStrength}%`,
    });
    const rangeDwell = el(doc, "input", {
      type: "range",
      min: "0",
      max: "200",
      step: "25",
      value: String(settings.dwellStrength),
      "aria-label": "Adaptive dwell strength",
      oninput: (ev) => {
        persistSettings({ dwellStrength: Number(ev.target.value) }, { flushNow: false });
        renderStage();
      },
      onchange: (ev) => {
        persistSettings({ dwellStrength: Number(ev.target.value) }, { flushNow: true });
      },
    });

    const switchPunct = createSlidingSwitch(doc, {
      label: settings.punctuationPauses ? "On" : "Off",
      checked: settings.punctuationPauses,
      onToggle: () => {
        persistSettings({ punctuationPauses: !settings.punctuationPauses }, { flushNow: true });
        renderStage();
      },
    });

    const switchCode = createSlidingSwitch(doc, {
      label: settings.codeHandling === "skip" ? "Skip" : "Auto-pause",
      checked: settings.codeHandling !== "skip",
      onToggle: () =>
        rebuildUnitsPreservingToken({
          codeHandling: settings.codeHandling === "skip" ? "pause" : "skip",
        }),
    });

    const switchOrp = createSlidingSwitch(doc, {
      label: settings.orpHighlight ? "On" : "Off",
      checked: settings.orpHighlight,
      onToggle: () => {
        persistSettings({ orpHighlight: !settings.orpHighlight }, { flushNow: true });
        renderStage();
      },
    });

    const btnRestart = el(doc, "button", {
      type: "button",
      class: "hl-rsvp-btn",
      "aria-label": "Restart from first word",
      title: "Restart from beginning",
      text: "Restart ↺",
      onclick: () => {
        if (!active) return;
        active.unitIndex = 0;
        active.pausedAtSentinelIndex = -1;
        setOverlayState("paused");
      },
    });

    let schemeSelect = null;
    let schemeSwatch = null;
    let schemeRow = null;
    const schemePicker = options.schemePicker;
    if (schemePicker && Array.isArray(schemePicker.schemes) && schemePicker.schemes.length > 0) {
      const currentSchemeId = schemePicker.getSchemeId?.() || "default";
      schemeSwatch = el(doc, "span", { class: "hl-rsvp-scheme-swatch", "aria-hidden": "true" });
      schemeSelect = el(
        doc,
        "select",
        {
          id: "hl-rsvp-scheme-select",
          class: "hl-rsvp-scheme-select",
          "aria-label": "Colour scheme",
          onchange: (ev) => {
            const nextId = ev.target?.value || "default";
            schemePicker.setSchemeId?.(nextId);
            if (schemeSwatch && typeof schemePicker.getGradient === "function") {
              schemeSwatch.style.background = schemePicker.getGradient(nextId);
            }
          },
        },
        schemePicker.schemes.map((s) => {
          const opt = el(doc, "option", { value: s.id, text: s.name });
          if (s.id === currentSchemeId) opt.selected = true;
          return opt;
        }),
      );
      schemeSelect.value = currentSchemeId;
      if (typeof schemePicker.getGradient === "function") {
        schemeSwatch.style.background = schemePicker.getGradient(currentSchemeId);
      }
      schemeRow = el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Colour scheme" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [
          el(doc, "div", { class: "hl-rsvp-scheme-wrap" }, [schemeSwatch, schemeSelect]),
        ]),
      ]);
    }

    drawer.append(
      el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Speed" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [
          el(doc, "div", { class: "hl-rsvp-range-wrap" }, [rangeWpm]),
          el(
            doc,
            "div",
            { class: "hl-rsvp-presets", role: "group", "aria-label": "Speed presets" },
            presetButtons.map((p) => p.btn),
          ),
          rangeWpmVal,
        ]),
      ]),
      el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Words at once" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [
          el(
            doc,
            "div",
            { class: "hl-rsvp-mode-switch", role: "group", "aria-label": "Words shown at once" },
            [btn1w, btn2w],
          ),
          modeVal,
        ]),
      ]),
      el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Dwell strength" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [
          el(doc, "div", { class: "hl-rsvp-range-wrap" }, [rangeDwell]),
          rangeDwellVal,
        ]),
      ]),
      el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Punctuation pauses" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [
          switchPunct.btn,
          el(doc, "span", { class: "hl-rsvp-range-val", text: "×1.5 / ×2" }),
        ]),
      ]),
      el(doc, "div", { class: "hl-rsvp-field" }, [
        el(doc, "span", { class: "hl-rsvp-field-label", text: "Code & tables" }),
        el(doc, "div", { class: "hl-rsvp-field-right" }, [switchCode.btn]),
      ]),
      ...(schemeRow ? [schemeRow] : []),
      el(doc, "div", { class: "hl-rsvp-drawer-actions" }, [
        el(doc, "div", { class: "hl-rsvp-field", style: "gap:8px" }, [
          el(doc, "span", { class: "hl-rsvp-field-label", text: "ORP anchor tint" }),
          switchOrp.btn,
        ]),
        btnRestart,
      ]),
    );

    const srNode = el(doc, "div", {
      class: "hl-rsvp-sr",
      role: "status",
      "aria-live": "polite",
    });

    const card = el(
      doc,
      "section",
      {
        ...(options.cardId ? { id: options.cardId } : {}),
        class: "hl-rsvp",
        role: "dialog",
        "aria-label": options.ariaLabel || "Anagnosis speed reader",
        "data-no-places": "true",
        "data-state": "paused",
        "data-orp": settings.orpHighlight ? "on" : "off",
        ...(isTouchSession ? { "data-touch": "true" } : {}),
        tabindex: "-1",
      },
      [head, stage, whisperLane, rail, bar, touchBar, drawer, srNode],
    );

    const hostParent = doc.querySelector("dialog:modal") ?? doc.body ?? doc.documentElement;
    hostParent.append(card);

    // Stage pointerdown:
    //   - If currently LOCKED, primary click/tap pauses & swallows.
    //   - Otherwise primary hold re-enters ENGAGED (Wheel Active) in 0 ms at (clientX, clientY).
    stage.addEventListener("pointerdown", (ev) => {
      if (ev.button === 0 || ev.pointerType === "touch") {
        ev.preventDefault();
        if (ev.pointerType === "touch" && active && !active.isTouchSession) {
          active.isTouchSession = true;
          active.baseCardH = 180;
          active.card.dataset.touch = "true";
        }
        if (active?.state === "reading" && active.latched) {
          suppressNextClickUntil = Date.now() + 450;
          setOverlayState("paused");
          return;
        }
        try {
          stage.setPointerCapture?.(ev.pointerId);
        } catch {
          /* synthetic event */
        }
        beginReadingHold({
          pointerId: ev.pointerId,
          clientX: ev.clientX,
          clientY: ev.clientY,
          latched: false,
        });
      } else if (ev.button === 2) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        suppressContextMenuUntil = Date.now() + 2000;
        const now = Date.now();
        if (now - lastRightActionAt < 120) return;
        lastRightActionAt = now;
        if (active?.state === "reading" && active.latched) {
          suppressNextClickUntil = now + 450;
          setOverlayState("paused");
        } else {
          lockHandsFree();
        }
      }
    });

    // Draggable bottom progress scrub rail (mouse + >= 24 px touch hit band)
    rail.addEventListener("pointerdown", (ev) => {
      if ((ev.button !== 0 && ev.pointerType !== "touch") || !active) return;
      ev.preventDefault();
      if (active.state === "reading") setOverlayState("paused");
      active.railScrubPointerId = ev.pointerId;
      active.scrubOriginTokenIndex = active.units[active.unitIndex]?.firstTokenIndex ?? 0;
      setOverlayState("scrubbing");
      scrubRailAt(ev.clientX);
      try {
        rail.setPointerCapture?.(ev.pointerId);
      } catch {
        /* synthetic */
      }
    });

    // Contextual scroll wheel:
    //   - ENGAGED or LOCKED: ±25 wpm per 100 px normalized detent (sticky, suppresses page scroll window-wide)
    //   - SCRUBBING: suppresses page scroll (drag owns timeline)
    //   - PAUSED or DONE: ±1 word step strictly over overlay; native scroll outside
    let pausedWheelAccumPx = 0;
    let lastPausedWheelAt = 0;
    const onActiveWheel = (ev) => {
      if (!active || ev._hlRsvpWheelHandled) return;
      ev._hlRsvpWheelHandled = true;

      if (active.state === "reading") {
        ev.preventDefault();
        ev.stopPropagation();
        const res = applyWheelSpeedDelta(active.wheelSpeedAcc, ev, settings.wpm);
        if (res.changed) {
          persistSettings({ wpm: res.wpm }, { flushNow: false });
          triggerTransientSpeedTelemetry(res.deltaWpm);
          rescheduleLiveDwell();
          renderStage();
        }
        return;
      }

      if (active.state === "scrubbing") {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }

      // PAUSED / DONE: intercept only over the overlay card; leave page scroll native outside
      // and allow height-constrained open drawer to scroll natively when overflowing
      const overCard = !ev.target || ev.target === card || Boolean(card.contains?.(ev.target));
      if (!overCard) return;
      if (
        !drawer.hidden &&
        (ev.target === drawer || Boolean(drawer.contains?.(ev.target))) &&
        drawer.scrollHeight > drawer.clientHeight + 1
      ) {
        return;
      }

      ev.preventDefault();
      ev.stopPropagation();

      const now = win.performance?.now?.() ?? Date.now();
      if (now - lastPausedWheelAt > 180) pausedWheelAccumPx = 0;
      lastPausedWheelAt = now;

      const dominant = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
      if (!dominant) return;

      let steps = 0;
      if (ev.deltaMode === 1 || ev.deltaMode === 2) {
        steps = Math.sign(dominant) * Math.max(1, Math.round(Math.abs(dominant)));
        pausedWheelAccumPx = 0;
      } else {
        pausedWheelAccumPx += dominant;
        if (Math.abs(pausedWheelAccumPx) >= wheelStepPx) {
          steps = Math.trunc(pausedWheelAccumPx / wheelStepPx);
          pausedWheelAccumPx -= steps * wheelStepPx;
        }
      }

      if (steps !== 0) {
        stepScrubUnits(steps);
      }
    };
    card.addEventListener("wheel", onActiveWheel, { passive: false });

    function scrubRailAt(clientX) {
      if (!active) return;
      const trackBox = railTrack.getBoundingClientRect?.() ?? rail.getBoundingClientRect();
      const box = trackBox.width > 0 ? trackBox : rail.getBoundingClientRect();
      if (box.width <= 0) return;
      const ratio = clampNumber((clientX - box.left) / box.width, 0, 1, 0);
      const nextIdx = Math.round(ratio * Math.max(0, active.units.length - 1));
      if (nextIdx !== active.unitIndex) {
        active.unitIndex = nextIdx;
        active.pausedAtSentinelIndex = -1;
        renderStage();
      }
    }

    /**
     * Right-drag scrub (1 word / 4 px). If invoked while
     * left-holding or latched, reading/wheel suspends and yields cleanly to scrub.
     */
    function startRightScrub(ev) {
      if (!active) return;
      clearWheelSession();
      active.holdPointerId = null;
      if (active.state === "reading") {
        setOverlayState("paused");
      }
      ev.preventDefault();
      suppressContextMenuUntil = Date.now() + 2000;
      active.scrubPointerId = ev.pointerId;
      active.scrubStartX = ev.clientX;
      active.scrubStartUnitIndex = active.unitIndex;
      active.scrubOriginTokenIndex = active.units[active.unitIndex]?.firstTokenIndex ?? 0;
      setOverlayState("scrubbing");
    }

    const onSelectStart = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation?.();
      clearNativeSelection();
    };
    const onDragStart = (ev) => {
      ev.preventDefault();
    };
    const onSelectionChangeGuard = () => {
      if (!active) return;
      clearNativeSelection();
    };
    const onBlockMouseMoveSelection = (ev) => {
      if (!active) return;
      if (
        active.wheelSession ||
        active.state === "reading" ||
        active.state === "scrubbing" ||
        (typeof ev.buttons === "number" && (ev.buttons & 1) !== 0)
      ) {
        ev.preventDefault();
        clearNativeSelection();
      }
    };
    const onOverlayContextMenu = (ev) => {
      if (
        Date.now() < suppressContextMenuUntil ||
        card.contains(ev.target) ||
        active?.wheelSession ||
        active?.state === "reading" ||
        active?.state === "scrubbing"
      ) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    const onDocAuxClick = (ev) => {
      if (Date.now() < suppressNextClickUntil || Date.now() < suppressContextMenuUntil) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    const onDocMouseDown = (ev) => {
      if (!active) return;
      // Note: Per W3C Pointer Events spec, chorded LMB-hold + RMB-press fires `mousedown`
      // (and `pointermove` with buttons=3), NOT `pointerdown`. Handle right-click lock here
      // as well with a 120 ms dedup window so single and chorded right-clicks both lock once.
      if (
        ev.button === 2 &&
        (active.wheelSession ||
          active.state === "reading" ||
          active.state === "scrubbing" ||
          card.contains(ev.target))
      ) {
        const now = Date.now();
        suppressContextMenuUntil = now + 2000;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (now - lastRightActionAt >= 120) {
          lastRightActionAt = now;
          if (!active.latched) {
            lockHandsFree();
          } else {
            suppressNextClickUntil = now + 450;
            setOverlayState("paused");
          }
        }
        return;
      }
      // Suppress OS middle-click autoscroll glyph while LOCKED
      if (active.state === "reading" && active.latched && ev.button === 1) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    const onDocPointerDown = (ev) => {
      if (!active) return;

      // ENGAGED / SCRUBBING: right-click anywhere locks hands-free immediately
      if (
        ev.button === 2 &&
        !active.latched &&
        (active.wheelSession || active.state === "reading" || active.state === "scrubbing")
      ) {
        const now = Date.now();
        suppressContextMenuUntil = now + 2000;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (now - lastRightActionAt >= 120) {
          lastRightActionAt = now;
          lockHandsFree();
        }
        return;
      }

      // LOCKED pointer interrupt set
      if (active.state === "reading" && active.latched) {
        if (ev.button === 2) {
          const now = Date.now();
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          suppressContextMenuUntil = now + 2000;
          if (now - lastRightActionAt >= 120) {
            lastRightActionAt = now;
            suppressNextClickUntil = now + 450;
            setOverlayState("paused");
          }
          return;
        }
        if (ev.button === 1) {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          suppressNextClickUntil = Date.now() + 450;
          setOverlayState("paused");
          return;
        }
        if (ev.button === 0 || ev.pointerType === "touch") {
          if (ev.target === btnClose || btnClose.contains?.(ev.target)) {
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
            suppressNextClickUntil = Date.now() + 450;
            closeOverlay();
            return;
          }
          // First click anywhere in window pauses on exact word & swallows click
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          suppressNextClickUntil = Date.now() + 450;
          setOverlayState("paused");
          return;
        }
      }

      if (ev.button === 2 && card.contains(ev.target)) {
        const now = Date.now();
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (now - lastRightActionAt >= 120) {
          lastRightActionAt = now;
          lockHandsFree();
        }
        return;
      }
      if ((ev.button === 0 || ev.pointerType === "touch") && !card.contains(ev.target)) {
        closeOverlay();
      }
    };

    function syncWheelEdgeDrift(clientX) {
      if (!active?.wheelSession || active.state !== "scrubbing") {
        clearWheelEdgeDrift();
        return;
      }
      const vw = Math.max(320, win.innerWidth || doc.documentElement.clientWidth || 800);
      const dir =
        clientX <= WHEEL_EDGE_PIN_PX ? -1 : clientX >= vw - WHEEL_EDGE_PIN_PX ? 1 : 0;
      if (dir === 0) {
        clearWheelEdgeDrift();
        return;
      }
      if (active.wheelSession.edgeDriftDir === dir && active.wheelSession.edgeDriftTimerId !== null) {
        return;
      }
      clearWheelEdgeDrift();
      active.wheelSession.edgeDriftDir = dir;
      const intervalMs = Math.max(40, Math.round(1000 / WHEEL_EDGE_DRIFT_WPS));
      const stepEdge = () => {
        if (!active?.wheelSession || active.state !== "scrubbing") return;
        const maxIdx = Math.max(0, active.units.length - 1);
        const nextIdx = clampNumber(active.unitIndex + dir, 0, maxIdx, active.unitIndex);
        if (nextIdx !== active.unitIndex) {
          active.unitIndex = nextIdx;
          active.wheelSession.scrubStartUnitIndex = clampNumber(
            active.wheelSession.scrubStartUnitIndex + dir,
            0,
            maxIdx,
            nextIdx,
          );
          active.pausedAtSentinelIndex = -1;
          renderStage();
        }
        active.wheelSession.edgeDriftTimerId = win.setTimeout(stepEdge, intervalMs);
      };
      active.wheelSession.edgeDriftTimerId = win.setTimeout(stepEdge, intervalMs);
    }

    const onWinPointerMove = (ev) => {
      if (!active) return;

      // 1. 4-way directional wheel while ENGAGED
      if (
        active.wheelSession &&
        !active.latched &&
        (active.state === "reading" || active.state === "scrubbing") &&
        (active.holdPointerId === null || ev.pointerId === active.holdPointerId)
      ) {
        if (
          ev.pointerType !== "touch" &&
          (ev.button === 2 || (typeof ev.buttons === "number" && (ev.buttons & 2) !== 0))
        ) {
          const now = Date.now();
          ev.preventDefault?.();
          suppressContextMenuUntil = now + 2000;
          if (now - lastRightActionAt >= 120) {
            lastRightActionAt = now;
            lockHandsFree();
          }
          return;
        }
        if (
          ev.pointerType !== "touch" &&
          typeof ev.buttons === "number" &&
          (ev.buttons & 1) === 0
        ) {
          finishPointerGesture(ev);
          return;
        }
        ev.preventDefault?.();
        clearNativeSelection();
        const ws = active.wheelSession;
        const dx = ev.clientX - ws.originX;
        const dy = ev.clientY - ws.originY;
        const dist = Math.hypot(dx, dy);
        if (!ws.cueVisible && dist > WHEEL_CUE_DRIFT_PX) {
          ws.cueVisible = true;
          active.card.dataset.wheelCues = "visible";
        }

        const vh = Math.max(240, win.innerHeight || doc.documentElement.clientHeight || 600);
        const prevSector = ws.sector;
        const rawSector = resolveWheelSector(dx, dy, {
          prevSector,
          isTouch: ws.isTouch,
          originY: ws.originY,
          viewportHeight: vh,
        });
        // Pushing UP no longer locks (right-click locks hands-free instead)
        const nextSector = rawSector === "up" ? "center" : rawSector;
        const wasScrub = prevSector === "left" || prevSector === "right";
        const isScrub = nextSector === "left" || nextSector === "right";
        ws.sector = nextSector;
        active.card.dataset.wheel = nextSector;

        if (isScrub) {
          if (!wasScrub) {
            ws.holdPausedForDown = false;
            ws.scrubAnchorX = ev.clientX;
            ws.scrubStartUnitIndex = active.unitIndex;
            ws.scrubOriginTokenIndex = active.units[active.unitIndex]?.firstTokenIndex ?? 0;
            active.scrubOriginTokenIndex = ws.scrubOriginTokenIndex;
            setOverlayState("scrubbing");
          }
          const deltaUnits = Math.trunc((ev.clientX - ws.scrubAnchorX) / scrubPxPerWord);
          const maxIdx = Math.max(0, active.units.length - 1);
          const nextIdx = clampNumber(
            ws.scrubStartUnitIndex + deltaUnits,
            0,
            maxIdx,
            active.unitIndex,
          );
          if (nextIdx !== active.unitIndex) {
            active.unitIndex = nextIdx;
            active.pausedAtSentinelIndex = -1;
            renderStage();
          } else if (prevSector !== nextSector) {
            renderStage();
          }
          syncWheelEdgeDrift(ev.clientX);
          return;
        }

        clearWheelEdgeDrift();

        if (wasScrub) {
          // Return-to-center (or vertical spoke) resumes forward playback from the scrubbed word
          active.state = "reading";
          active.card.dataset.state = "reading";
          ws.holdPausedForDown = nextSector === "down";
          if (!ws.holdPausedForDown) {
            scheduleCurrentUnitAdvance(1);
          }
          renderStage();
          return;
        }

        if (nextSector === "down" && prevSector !== "down") {
          ws.holdPausedForDown = true;
          stopPlaybackTimer();
          renderStage();
        } else if (prevSector === "down" && nextSector !== "down") {
          ws.holdPausedForDown = false;
          scheduleCurrentUnitAdvance(1);
          renderStage();
        } else if (prevSector !== nextSector) {
          renderStage();
        }
        return;
      }

      // 2. Progress rail drag scrub
      if (active.state === "scrubbing" && active.railScrubPointerId === ev.pointerId) {
        scrubRailAt(ev.clientX);
        return;
      }

      // 3. Right-drag horizontal scrub (1 word / 4 px)
      if (
        active.state === "scrubbing" &&
        active.scrubPointerId !== null &&
        ev.pointerId === active.scrubPointerId
      ) {
        suppressContextMenuUntil = Date.now() + 1200;
        const deltaUnits = Math.trunc((ev.clientX - active.scrubStartX) / scrubPxPerWord);
        const nextIdx = clampNumber(
          active.scrubStartUnitIndex + deltaUnits,
          0,
          Math.max(0, active.units.length - 1),
          active.unitIndex,
        );
        if (nextIdx !== active.unitIndex) {
          active.unitIndex = nextIdx;
          active.pausedAtSentinelIndex = -1;
          renderStage();
        }
      }
    };

    const finishPointerGesture = (ev) => {
      if (!active) return;
      if (
        active.wheelSession &&
        !active.latched &&
        (active.state === "reading" || active.state === "scrubbing") &&
        (active.holdPointerId === null || ev.pointerId === active.holdPointerId)
      ) {
        const sector = active.wheelSession.sector;
        const pausedForDown = active.wheelSession.holdPausedForDown;
        clearWheelSession();

        if (ev.type === "pointercancel") {
          setOverlayState("paused");
          return;
        }

        // DOWN + release pauses on exact word and opens downward Controls drawer
        if (sector === "down") {
          setOverlayState("paused");
          setDrawerOpen(true);
          return;
        }

        // Center, Up, or Left/Right scrub release -> PAUSED on exact landed word
        setOverlayState("paused");
        return;
      }

      if (active.state === "scrubbing") {
        if (active.railScrubPointerId === ev.pointerId) {
          active.railScrubPointerId = null;
          setOverlayState("paused");
        } else if (active.scrubPointerId === ev.pointerId) {
          active.scrubPointerId = null;
          suppressContextMenuUntil = Date.now() + 500;
          setOverlayState("paused");
        }
      }
    };

    const onWinBlur = () => {
      if (!active || !pauseOnBlur) return;
      if (active.state === "reading") {
        setOverlayState("paused");
      } else if (active.state === "scrubbing") {
        active.scrubPointerId = null;
        active.railScrubPointerId = null;
        setOverlayState("paused");
      }
    };

    // Auto-pause on document visibilitychange as well as window blur
    const onVisibilityChange = () => {
      if (doc.visibilityState === "hidden" || doc.hidden) {
        onWinBlur();
      }
    };

    const onKeyDown = (ev) => {
      if (!active) return;
      const tag = ev.target?.tagName;
      const isEditableTarget =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(ev.target?.isContentEditable) ||
        Boolean(ev.target?.closest?.("[contenteditable]:not([contenteditable='false'])"));

      if (isEditableTarget) {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          closeOverlay();
          return;
        }
        const isOwnRangeInput =
          tag === "INPUT" && ev.target?.type === "range" && Boolean(card.contains?.(ev.target));
        // Focused typing inside INPUT/TEXTAREA/SELECT/contenteditable
        // pauses LOCKED reading without swallowing the key or disturbing OS/browser chords.
        if (
          !isOwnRangeInput &&
          active.state === "reading" &&
          active.latched &&
          !ev.ctrlKey &&
          !ev.metaKey &&
          !ev.altKey
        ) {
          const isTypingKey =
            ev.isComposing === true ||
            (typeof ev.key === "string" && ev.key.length === 1) ||
            ev.key === "Backspace" ||
            ev.key === "Delete" ||
            ev.key === "Enter" ||
            ev.key === "Process" ||
            ev.key === "Dead";
          if (isTypingKey) {
            setOverlayState("paused");
          }
        }
        return;
      }

      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeOverlay();
        return;
      }

      // Space toggles hands-free reading latch (or pauses any active reading)
      if (ev.key === " " || ev.code === "Space") {
        if (tag === "BUTTON") return;
        ev.preventDefault();
        if (!ev.repeat) {
          toggleLatch();
        }
        return;
      }

      // ArrowLeft / ArrowRight pause LOCKED and step ±1 word (Shift: ±10)
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        ev.preventDefault();
        const dir = ev.key === "ArrowRight" ? 1 : -1;
        stepScrubUnits(ev.shiftKey ? dir * 10 : dir);
        return;
      }

      // ArrowUp / ArrowDown adjust sticky speed ±25 WPM without breaking LOCKED
      if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        ev.preventDefault();
        const dir = ev.key === "ArrowUp" ? 1 : -1;
        const prevWpm = settings.wpm;
        persistSettings({ wpm: settings.wpm + dir * 25 }, { flushNow: true });
        if (active.state === "reading") {
          const delta = settings.wpm - prevWpm;
          if (delta !== 0) {
            triggerTransientSpeedTelemetry(delta);
            active.wheelSpeedDirty = false; // already flushed above
          }
          rescheduleLiveDwell();
        }
        renderStage();
        return;
      }

      // 1 / 2 switch 1w/2w live without breaking LOCKED
      if (ev.key === "1" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        rebuildUnitsPreservingToken({ mode: "1w" });
        return;
      }
      if (ev.key === "2" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        rebuildUnitsPreservingToken({ mode: "2w" });
        return;
      }

      if (ev.key === "Home") {
        ev.preventDefault();
        active.unitIndex = 0;
        active.pausedAtSentinelIndex = -1;
        setOverlayState("paused");
        return;
      }
      if (ev.key === "End") {
        ev.preventDefault();
        active.unitIndex = Math.max(0, active.units.length - 1);
        active.pausedAtSentinelIndex = -1;
        setOverlayState("paused");
        return;
      }

      // Other printable typing keys pause LOCKED without swallowing the key
      if (
        active.state === "reading" &&
        active.latched &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        typeof ev.key === "string" &&
        ev.key.length === 1
      ) {
        setOverlayState("paused");
      }
    };

    const onResize = () => positionCard();

    doc.addEventListener("selectstart", onSelectStart, true);
    doc.addEventListener("dragstart", onDragStart, true);
    doc.addEventListener("selectionchange", onSelectionChangeGuard, true);
    doc.addEventListener("mousemove", onBlockMouseMoveSelection, true);
    win.addEventListener("mousemove", onBlockMouseMoveSelection, true);
    doc.addEventListener("contextmenu", onOverlayContextMenu, true);
    doc.addEventListener("auxclick", onDocAuxClick, true);
    doc.addEventListener("mousedown", onDocMouseDown, true);
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    win.addEventListener("wheel", onActiveWheel, { capture: true, passive: false });
    win.addEventListener("pointermove", onWinPointerMove, true);
    win.addEventListener("pointerup", finishPointerGesture, true);
    win.addEventListener("pointercancel", finishPointerGesture, true);
    win.addEventListener("blur", onWinBlur);
    doc.addEventListener("visibilitychange", onVisibilityChange);
    doc.addEventListener("keydown", onKeyDown, true);
    win.addEventListener("resize", onResize);

    const cleanupListeners = () => {
      doc.removeEventListener("selectstart", onSelectStart, true);
      doc.removeEventListener("dragstart", onDragStart, true);
      doc.removeEventListener("selectionchange", onSelectionChangeGuard, true);
      doc.removeEventListener("mousemove", onBlockMouseMoveSelection, true);
      win.removeEventListener("mousemove", onBlockMouseMoveSelection, true);
      doc.removeEventListener("contextmenu", onOverlayContextMenu, true);
      doc.removeEventListener("auxclick", onDocAuxClick, true);
      doc.removeEventListener("mousedown", onDocMouseDown, true);
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      win.removeEventListener("wheel", onActiveWheel, { capture: true });
      win.removeEventListener("pointermove", onWinPointerMove, true);
      win.removeEventListener("pointerup", finishPointerGesture, true);
      win.removeEventListener("pointercancel", finishPointerGesture, true);
      win.removeEventListener("blur", onWinBlur);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      doc.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("resize", onResize);
    };

    const surfaceContainer =
      surfaceEl.parentElement?.parentElement ?? surfaceEl.parentElement ?? null;
    const surfaceTimestamp =
      surfaceEl.parentElement?.querySelector?.("time[datetime]")?.getAttribute?.("datetime") || "";
    let surfaceObserver = null;
    if (
      typeof win.MutationObserver === "function" &&
      surfaceContainer &&
      typeof surfaceContainer.querySelectorAll === "function"
    ) {
      surfaceObserver = new win.MutationObserver(() => {
        if (active && !active.surface?.isConnected && reconnectSurfaceIfNeeded()) {
          paintWordHighlight();
        }
      });
      try {
        surfaceObserver.observe(surfaceContainer, { childList: true, subtree: false });
      } catch {
        surfaceObserver = null;
      }
    }

    const onOpenCleanup = options.onOpen?.(surfaceEl) ?? null;

    active = {
      surface: surfaceEl,
      surfaceContainer,
      surfaceTag: surfaceEl.tagName?.toLowerCase?.() || "p",
      surfaceTimestamp,
      surfaceObserver,
      prevBodyUserSelect,
      prevBodyWebkitUserSelect,
      shadowLockStyle,
      card,
      fullText,
      spans,
      tokens,
      units,
      unitIndex: initialUnitIndex,
      anchorY,
      anchorTop,
      anchorBottom,
      isTouchSession,
      placedTop: 12,
      baseCardH: isTouchSession ? 180 : 150,
      state: "paused",
      latched: false,
      advanceTimer: null,
      advanceRafId: null,
      flashTimer: null,
      flashBadge: "",
      wordStartedAt: 0,
      wordPlannedMs: 0,
      accumulatedMs: 0,
      lastTickAt: 0,
      holdPointerId: null,
      wheelSession: null,
      wheelSpeedAcc: createWheelSpeedAccumulator({ minWpm: MIN_WPM, maxWpm: MAX_WPM }),
      wheelSpeedDirty: false,
      wheelSpeedLastDelta: 0,
      wheelTelemetryTimer: null,
      throttling: false,
      scrubPointerId: null,
      scrubStartX: 0,
      scrubStartUnitIndex: 0,
      scrubOriginTokenIndex: 0,
      railScrubPointerId: null,
      pausedAtSentinelIndex: -1,
      srNode,
      cleanupListeners,
      onOpenCleanup,
      dom: {
        speakerEl,
        tokenTag,
        stateLabel,
        whisperLane,
        whisper,
        position,
        wordBox,
        pre,
        pivot,
        post,
        sentinelCard,
        sentinelBadge,
        sentinelDetail,
        hud,
        hudText,
        throttleMeter,
        throttleFill,
        rail,
        railFill,
        railThumb,
        wpmLabel,
        btnCopy,
        btnSelectText,
        btnLatch,
        btnSetTrigger,
        drawer,
        btn1w,
        btn2w,
        modeVal,
        presetButtons,
        rangeWpm,
        rangeWpmVal,
        rangeDwell,
        rangeDwellVal,
        switchPunct,
        switchCode,
        switchOrp,
        schemeSelect,
        schemeSwatch,
      },
    };

    options.onCardMounted?.(card);

    syncSettingsControls();
    renderStage();
    positionCard();

    if (autoHold || latched) {
      const launchUnit = active.units[active.unitIndex];
      if (launchUnit?.kind === "sentinel" && settings.codeHandling === "pause") {
        active.pausedAtSentinelIndex = active.unitIndex;
        setOverlayState("paused", "Block sentinel");
        card.focus?.({ preventScroll: true });
      } else {
        beginReadingHold({
          pointerId: holdPointerId,
          clientX: holdClientX,
          clientY: holdClientY,
          latched: Boolean(latched),
        });
        card.focus?.({ preventScroll: true });
      }
    } else {
      card.focus?.({ preventScroll: true });
    }
    return true;
  }

  // Root trigger listeners (passive to text selection; desktop 2000ms + 400ms mint cue, touch 320ms)
  const onRootPointerDown = (ev) => {
    if (destroyed || active) return;
    if (Date.now() < suppressArmUntil) return;
    if (ev.pointerType !== "touch" && ev.button !== 0) return;
    if (ev.isPrimary === false) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    const rawTarget =
      (typeof ev.composedPath === "function" ? ev.composedPath()[0] : null) ?? ev.target;
    const target = rawTarget?.nodeType === 1 ? rawTarget : rawTarget?.parentElement;
    if (!target || target.closest(INTERACTIVE_IGNORE_SELECTOR)) return;

    const sel = win.getSelection?.();
    const existingSel = String(sel ?? "").trim();
    if (existingSel.length > 0 && sel?.rangeCount > 0) {
      let insideExistingSel = false;
      try {
        const rects = sel.getRangeAt(0).getClientRects?.() ?? [];
        for (const r of rects) {
          if (
            ev.clientX >= r.left - 4 &&
            ev.clientX <= r.right + 4 &&
            ev.clientY >= r.top - 4 &&
            ev.clientY <= r.bottom + 4
          ) {
            insideExistingSel = true;
            break;
          }
        }
      } catch {
        insideExistingSel = true;
      }
      if (insideExistingSel) return;
    }

    const surface = resolveSurface(target);
    if (!surface) return;

    const hit = resolveWordAtPoint(surface, ev.clientX, ev.clientY);
    if (!hit || hit.tokens.length < 2) return;

    cancelArming();

    const armCfg = resolveArmParameters(ev.pointerType, options);
    const startedAt = win.performance?.now?.() ?? Date.now();
    const pointerId = ev.pointerId;
    const pointerType = ev.pointerType || "mouse";
    const downX = ev.clientX;
    const downY = ev.clientY;

    const ensureArmUnderline = (progress) => {
      if (!armState || armState.pointerId !== pointerId) return;
      if (!armState.armNode) {
        const armNode = el(doc, "div", { class: "hl-rsvp-arm", "aria-hidden": "true" });
        const r = hit.rect;
        armNode.style.left = `${Math.round(r.left)}px`;
        armNode.style.top = `${Math.round(r.bottom + 1)}px`;
        armNode.style.width = `${Math.max(10, Math.round(r.width))}px`;
        (doc.body ?? doc.documentElement).append(armNode);
        armState.armNode = armNode;
      }
      armState.armNode.style.setProperty("--arm-progress", progress.toFixed(3));
    };

    const tickCue = () => {
      if (!armState || armState.pointerId !== pointerId) return;
      const now = win.performance?.now?.() ?? Date.now();
      const elapsed = now - startedAt;
      if (elapsed >= armCfg.armCueStartMs && elapsed < armCfg.armDelayMs) {
        const progress = clampNumber(
          (elapsed - armCfg.armCueStartMs) / Math.max(1, armCfg.armDelayMs - armCfg.armCueStartMs),
          0,
          1,
          0,
        );
        ensureArmUnderline(progress);
      }
      if (elapsed < armCfg.armDelayMs && typeof win.requestAnimationFrame === "function") {
        armState.rafId = win.requestAnimationFrame(tickCue);
      }
    };

    const cueTimerId =
      armCfg.armCueStartMs < armCfg.armDelayMs
        ? win.setTimeout(() => {
            if (!armState || armState.pointerId !== pointerId) return;
            ensureArmUnderline(0.02);
          }, armCfg.armCueStartMs)
        : null;

    const timerId = win.setTimeout(() => {
      if (!armState || armState.pointerId !== pointerId) return;
      const hitSnapshot = armState.hit;
      const surfaceSnapshot = armState.surface;
      const launchType = armState.pointerType;
      const launchX = armState.curX;
      const launchY = armState.curY;
      cancelArming();
      clearNativeSelection(surfaceSnapshot);
      suppressNextClickUntil = Date.now() + 800;
      openForElement(surfaceSnapshot, {
        startTokenIndex: hitSnapshot.tokenIndex,
        anchorY: hitSnapshot.rect.top + hitSnapshot.rect.height / 2,
        anchorTop: hitSnapshot.rect.top,
        anchorBottom: hitSnapshot.rect.bottom,
        pointerType: launchType,
        autoHold: true,
        holdPointerId: pointerId,
        holdClientX: launchX,
        holdClientY: launchY,
      });
    }, armCfg.armDelayMs);

    armState = {
      pointerId,
      pointerType,
      jitterPx: armCfg.jitterPx,
      downX,
      downY,
      curX: downX,
      curY: downY,
      startedAt,
      surface,
      hit,
      armNode: null,
      rafId: null,
      cueTimerId,
      timerId,
    };

    if (typeof win.requestAnimationFrame === "function") {
      armState.rafId = win.requestAnimationFrame(tickCue);
    }
  };

  const onRootPointerMove = (ev) => {
    if (!armState || ev.pointerId !== armState.pointerId) return;
    armState.curX = ev.clientX;
    armState.curY = ev.clientY;
    const dist = Math.hypot(ev.clientX - armState.downX, ev.clientY - armState.downY);
    if (dist > armState.jitterPx) {
      cancelArming();
    }
  };

  const onRootPointerEnd = (ev) => {
    if (!armState || ev.pointerId !== armState.pointerId) return;
    cancelArming();
  };

  const onRootAbortArm = () => {
    if (armState) cancelArming();
  };

  const onRootClickCapture = (ev) => {
    if (Date.now() < suppressNextClickUntil) {
      suppressNextClickUntil = 0;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };

  doc.addEventListener("pointerdown", onRootPointerDown, true);
  win.addEventListener("pointermove", onRootPointerMove, true);
  win.addEventListener("pointerup", onRootPointerEnd, true);
  win.addEventListener("pointercancel", onRootPointerEnd, true);
  win.addEventListener("scroll", onRootAbortArm, true);
  win.addEventListener("wheel", onRootAbortArm, { capture: true, passive: true });
  doc.addEventListener("keydown", onRootAbortArm, true);
  doc.addEventListener("contextmenu", onRootAbortArm, true);
  doc.addEventListener("click", onRootClickCapture, true);

  return {
    openForElement,
    close: closeOverlay,
    pause() {
      if (active?.state === "reading") setOverlayState("paused");
    },
    lock: lockHandsFree,
    toggleLatch,
    stepScrubUnits,
    copySourceText,
    selectUnderlyingText,
    reconnectSurfaceIfNeeded,
    isOpen() {
      return Boolean(active);
    },
    isArming() {
      return Boolean(armState);
    },
    getState() {
      if (!active) return { open: false, arming: Boolean(armState), settings: { ...settings } };
      return {
        open: true,
        state: active.state,
        latched: Boolean(active.latched),
        wheelSector: active.wheelSession?.sector ?? null,
        drawerOpen: Boolean(active.dom?.drawer && !active.dom.drawer.hidden),
        throttling: active.throttling,
        isTouch: Boolean(active.isTouchSession),
        unitIndex: active.unitIndex,
        unitCount: active.units.length,
        tokenCount: active.tokens.length,
        currentUnit: active.units[active.unitIndex] ?? null,
        settings: { ...settings },
      };
    },
    getSettings() {
      return { ...settings };
    },
    hydrateSettings(nextSettings) {
      const prevTokenIdx = active
        ? active.units[active.unitIndex]?.firstTokenIndex ?? 0
        : 0;
      settings = sanitizeSpeedReaderSettings({ ...settings, ...nextSettings });
      if (active) {
        let nextUnits = buildRsvpUnits(active.tokens, settings);
        if (!nextUnits.length) {
          nextUnits = buildRsvpUnits(active.tokens, { ...settings, codeHandling: "pause" });
        }
        active.units = nextUnits;
        active.unitIndex = findUnitIndexForToken(nextUnits, prevTokenIdx);
        syncSettingsControls();
        renderStage();
      }
      return { ...settings };
    },
    updateSettings(patch) {
      rebuildUnitsPreservingToken(patch);
      return { ...settings };
    },
    syncScheme(schemeId, gradient) {
      if (active?.dom?.schemeSelect) {
        active.dom.schemeSelect.value = schemeId;
      }
      if (active?.dom?.schemeSwatch && gradient) {
        active.dom.schemeSwatch.style.background = gradient;
      }
      if (active?.card) {
        options.onCardMounted?.(active.card);
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      closeOverlay();
      doc.removeEventListener("pointerdown", onRootPointerDown, true);
      win.removeEventListener("pointermove", onRootPointerMove, true);
      win.removeEventListener("pointerup", onRootPointerEnd, true);
      win.removeEventListener("pointercancel", onRootPointerEnd, true);
      win.removeEventListener("scroll", onRootAbortArm, true);
      win.removeEventListener("wheel", onRootAbortArm, { capture: true });
      doc.removeEventListener("keydown", onRootAbortArm, true);
      doc.removeEventListener("contextmenu", onRootAbortArm, true);
      doc.removeEventListener("click", onRootClickCapture, true);
      styleNode?.remove();
      styleNode = null;
    },
  };
}
