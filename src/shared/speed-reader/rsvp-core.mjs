/**
 * Shared Passive RSVP Speed Reader Core Engine (`rsvp-core.mjs`).
 *
 * Pure, deterministic, zero-dependency tokenization, source character-offset
 * mapping, optimal recognition point (ORP) calculation, smart 2-word chunking,
 * adaptive per-word dwell timing, 4-way Wheel-Mode sector classification, and
 * normalized scroll-wheel speed accumulation.
 *
 * Design summary:
 *   - Press-point start: Desktop 2,000 ms stillness (<= 3 px) + mint charging underline
 *     from 400 ms; Touch 320 ms stillness (<= 6 px) + Copy / Select text actions on the
 *     paused touch escape row.
 *   - Sticky speed: Speed adjustments (scroll wheel in LOCKED/ENGAGED & controls) write
 *     directly to the user's saved default (pure Live Throttle helpers retained).
 *   - Hands-free LOCKED state: Wheel UP + release, `Space`, or paused-bar `▶` toggle
 *     (hold-to-read remains launch default).
 *   - Block sentinels: Fenced code blocks & pipe tables collapse to semantic sentinel cards
 *     (`[CODE · ts] 18 lines · fenced block`, `[TABLE] 4 rows · markdown table`) that
 *     auto-pause on arrival with ORP reticle ticks hidden.
 *   - Scrubbing: Desktop right-drag scrub (1 word / 4 px) + draggable paused progress
 *     rail (>= 24 px touch hit band) + Left/Right/Shift-Arrow keys + paused wheel step.
 *   - 4-way directional wheel: Post-engagement wheel (r > 28 px mouse / 36 px touch,
 *     ±8° hysteresis, 14 px viewport-edge clamp): UP = Lock-In (hands-free),
 *     DOWN = Pause + Controls drawer, LEFT/RIGHT = Scrub (~1 word / 4 px + ~8 w/s edge
 *     drift, gold + whisper); while LOCKED, 1st click anywhere pauses & swallows, 2nd
 *     outside dismisses, Esc dismisses; contextual scroll wheel adjusts ±25 wpm/100px
 *     detent while LOCKED/ENGAGED and steps ±1 word while PAUSED.
 *   - Color language: Mint (`--mint`) for reading ORP/reticle/hairline & LOCKED at rest;
 *     Gold (`--gold`) reserved for scrubbing, transient wheel/key speed telemetry (900 ms
 *     decay), active Down Controls / L/R Scrub spokes, and `set` (`◇`) controls;
 *     `--tone-tool` for technical/sentinel tags.
 *   - Minimalist receding footer (0.44 opacity while reading or LOCKED; compass cues
 *     vanish on LOCKED) + downward inline controls drawer.
 */

export const MIN_WPM = 100;
export const MAX_WPM = 1000;
export const DEFAULT_WPM = 300;

/** Horizontal live-throttle calibration: 1 WPM per 2 px horizontal pointer travel. */
export const THROTTLE_PX_PER_WPM = 2;
/** Micro-tremor deadzone before horizontal hold movement engages Live Throttle. */
export const THROTTLE_DEADZONE_PX = 8;

/** Desktop press-point arming: 2,000 ms motionless press before arming. */
export const LONG_PRESS_ARM_MS = 2000;
/** Desktop press-point arming: mint charging underline begins at 400 ms (0–400 ms invisible). */
export const ARM_CUE_START_MS = 400;
/** Desktop press-point arming: maximum pointer drift (px) during 2,000 ms stillness window. */
export const STILLNESS_JITTER_PX = 3;

/** Touch press-point arming: 320 ms stillness before OS ~450–500 ms selection hijack. */
export const TOUCH_ARM_MS = 320;
/** Touch press-point arming: subtle charging underline window on touch. */
export const TOUCH_ARM_CUE_START_MS = 110;
/** Touch press-point arming: touch finger jitter tolerance (px). */
export const TOUCH_JITTER_PX = 6;

/** Right-drag horizontal scrub calibration: 1 word per 4 px. */
export const SCRUB_PX_PER_WORD = 4;
/** Trackpad / pixel-wheel accumulator threshold per 1-word step while PAUSED. */
export const WHEEL_STEP_PX = 28;

/** 4-way wheel geometry, hysteresis, and scroll-wheel speed constants. */
export const WHEEL_DEADZONE_MOUSE_PX = 28;
export const WHEEL_DEADZONE_TOUCH_PX = 36;
export const WHEEL_EDGE_CLAMP_PX = 14;
export const WHEEL_HYSTERESIS_DEG = 8;
export const WHEEL_CUE_DELAY_MS = 150;
export const WHEEL_CUE_DRIFT_PX = 8;
export const WHEEL_EDGE_DRIFT_WPS = 8;
export const WHEEL_EDGE_PIN_PX = 4;
export const WHEEL_WPM_STEP = 25;
export const WHEEL_WPM_FINE_STEP = 10;
export const WHEEL_DETENT_PX = 100;
export const WHEEL_WPM_TELEMETRY_MS = 900;
export const WHEEL_PROFILE_DEBOUNCE_MS = 350;

/** Downward drawer speed presets. */
export const SPEED_PRESET_WPMS = Object.freeze([240, 300, 420, 600]);

export const DEFAULT_SPEED_READER_SETTINGS = Object.freeze({
  wpm: DEFAULT_WPM,
  mode: "1w",
  dwellStrength: 100,
  punctuationPauses: true,
  codeHandling: "pause",
  orpHighlight: true,
});

/**
 * Resolve arming thresholds by pointerType (`"touch"` vs desktop `"mouse"`/`"pen"`).
 */
export function resolveArmParameters(pointerType, overrides = {}) {
  const isTouch = pointerType === "touch";
  if (isTouch) {
    return {
      isTouch: true,
      armDelayMs: Number.isFinite(overrides.touchArmDelayMs)
        ? Math.max(0, overrides.touchArmDelayMs)
        : TOUCH_ARM_MS,
      armCueStartMs: Number.isFinite(overrides.touchArmCueStartMs)
        ? Math.max(0, overrides.touchArmCueStartMs)
        : TOUCH_ARM_CUE_START_MS,
      jitterPx: Number.isFinite(overrides.touchJitterPx)
        ? Math.max(0, overrides.touchJitterPx)
        : TOUCH_JITTER_PX,
    };
  }
  return {
    isTouch: false,
    armDelayMs: Number.isFinite(overrides.armDelayMs)
      ? Math.max(0, overrides.armDelayMs)
      : LONG_PRESS_ARM_MS,
    armCueStartMs: Number.isFinite(overrides.armCueStartMs)
      ? Math.max(0, overrides.armCueStartMs)
      : ARM_CUE_START_MS,
    jitterPx: Number.isFinite(overrides.jitterPx)
      ? Math.max(0, overrides.jitterPx)
      : STILLNESS_JITTER_PX,
  };
}

/**
 * Clamp a numeric value into [min, max], returning fallback when non-finite.
 */
export function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Sanitize an untrusted settings object into valid RSVP reader preferences.
 */
export function sanitizeSpeedReaderSettings(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  return {
    wpm: Math.round(clampNumber(src.wpm, MIN_WPM, MAX_WPM, DEFAULT_SPEED_READER_SETTINGS.wpm)),
    mode: src.mode === "2w" ? "2w" : "1w",
    dwellStrength: Math.round(
      clampNumber(src.dwellStrength, 0, 200, DEFAULT_SPEED_READER_SETTINGS.dwellStrength),
    ),
    punctuationPauses:
      typeof src.punctuationPauses === "boolean"
        ? src.punctuationPauses
        : DEFAULT_SPEED_READER_SETTINGS.punctuationPauses,
    codeHandling: src.codeHandling === "skip" ? "skip" : "pause",
    orpHighlight:
      typeof src.orpHighlight === "boolean"
        ? src.orpHighlight
        : DEFAULT_SPEED_READER_SETTINGS.orpHighlight,
  };
}

const LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u;
const CLOSING_WRAPPERS_RE = /['"”’)\]}]+$/u;

const ABBREVIATIONS = new Set([
  "e.g.",
  "i.e.",
  "vs.",
  "etc.",
  "cf.",
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "prof.",
  "st.",
  "fig.",
  "eq.",
  "no.",
  "vol.",
  "approx.",
  "inc.",
  "ltd.",
  "jr.",
  "sr.",
]);

const URL_RE = /^https?:\/\/\S+$/i;
const HEX_SHA_RE = /^(?:0x)?[0-9a-f]{12,64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WIN_PATH_RE = /^[A-Za-z]:\\(?:[^\\/:*?"<>|\s]+\\)+[^\\/:*?"<>|\s]+$/;
const POSIX_OR_REL_PATH_RE = /^(?:\/|~\/|\.{1,2}\/)?(?:[\w.-]+\/){2,}[\w.-]+$/;
const SHORT_CODE_PATH_RE = /^(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}$/;
const CODE_FILENAME_RE = /^[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|css|scss|html|json|jsonl|md|py|rs|go|cs|cpp|c|h|toml|yaml|yml|sh|ps1|exe|dll|wasm)$/i;
const ID_TOKEN_RE = /^(?:id|req|job|task|run|turn|act|pkt|evt|msg|ref)_[A-Za-z0-9_-]{6,}$/;

/**
 * Compute codepoint array safely for any Unicode word.
 */
export function toGlyphs(text) {
  return Array.from(String(text ?? ""));
}

/**
 * Optimal Recognition Point (ORP) glyph index (~1/3 into alphanumeric core,
 * capped at index 4 on 14+ letter words so long technical words anchor early).
 */
export function computeOrpIndex(displayWord) {
  const glyphs = toGlyphs(displayWord);
  if (glyphs.length <= 1) return 0;

  let firstCore = -1;
  let lastCore = -1;
  for (let i = 0; i < glyphs.length; i += 1) {
    if (LETTER_OR_DIGIT_RE.test(glyphs[i])) {
      if (firstCore === -1) firstCore = i;
      lastCore = i;
    }
  }
  if (firstCore === -1) {
    return Math.min(glyphs.length - 1, Math.max(0, Math.floor((glyphs.length - 1) / 3)));
  }

  const coreLen = lastCore - firstCore + 1;
  let coreOffset = 0;
  if (coreLen <= 1) coreOffset = 0;
  else if (coreLen <= 5) coreOffset = 1;
  else if (coreLen <= 9) coreOffset = 2;
  else if (coreLen <= 13) coreOffset = 3;
  else coreOffset = 4;

  let idx = Math.min(glyphs.length - 1, firstCore + coreOffset);
  if (!LETTER_OR_DIGIT_RE.test(glyphs[idx])) {
    if (idx > 0 && LETTER_OR_DIGIT_RE.test(glyphs[idx - 1])) idx -= 1;
    else if (idx + 1 < glyphs.length && LETTER_OR_DIGIT_RE.test(glyphs[idx + 1])) idx += 1;
  }
  return idx;
}

/**
 * Split a display token into { pre, pivot, post } around its ORP glyph index.
 */
export function splitAtOrp(displayWord, orpIndex = computeOrpIndex(displayWord)) {
  const glyphs = toGlyphs(displayWord);
  if (glyphs.length === 0) return { pre: "", pivot: "", post: "" };
  const clamped = Math.min(glyphs.length - 1, Math.max(0, orpIndex));
  return {
    pre: glyphs.slice(0, clamped).join(""),
    pivot: glyphs[clamped] ?? "",
    post: glyphs.slice(clamped + 1).join(""),
  };
}

function middleEllipsize(text, maxChars = 72) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return s;
  const keepHead = Math.ceil((maxChars - 1) * 0.45);
  const keepTail = Math.max(8, maxChars - 1 - keepHead);
  return `${s.slice(0, keepHead)}…${s.slice(-keepTail)}`;
}

/**
 * Strip balanced inline Markdown wrappers while returning exact inner offsets
 * relative to the raw slice so hit-testing and highlight ranges remain exact.
 */
function unwrapInlineMarkdown(rawSlice) {
  let text = rawSlice;
  let leadTrim = 0;
  let tailTrim = 0;
  let linkTarget = "";
  let wasInlineCode = false;

  const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(text);
  if (linkMatch) {
    const fullLen = text.length;
    const label = linkMatch[1];
    linkTarget = linkMatch[2];
    return {
      text: label,
      leadTrim: 1,
      tailTrim: fullLen - 1 - label.length,
      linkTarget,
      wasInlineCode: false,
    };
  }

  let suffix = "";
  const trailMatch = /([.,;:!?\u2026]+)$/.exec(text);
  if (trailMatch && text.length > trailMatch[1].length + 2) {
    suffix = trailMatch[1];
    text = text.slice(0, -suffix.length);
  }

  const pairs = [
    ["***", "***"],
    ["___", "___"],
    ["**", "**"],
    ["__", "__"],
    ["~~", "~~"],
    ["``", "``"],
    ["`", "`"],
    ["*", "*"],
    ["_", "_"],
  ];

  let changed = true;
  while (changed && text.length >= 3) {
    changed = false;
    for (const [open, close] of pairs) {
      if (
        text.length > open.length + close.length &&
        text.startsWith(open) &&
        text.endsWith(close)
      ) {
        if (open.startsWith("`")) wasInlineCode = true;
        text = text.slice(open.length, text.length - close.length);
        leadTrim += open.length;
        tailTrim += close.length;
        changed = true;
        break;
      }
    }
  }

  for (const marker of ["***", "**", "~~", "`"]) {
    if (text.length > marker.length && text.startsWith(marker) && !text.endsWith(marker)) {
      if (marker === "`") wasInlineCode = true;
      text = text.slice(marker.length);
      leadTrim += marker.length;
    } else if (text.length > marker.length && text.endsWith(marker) && !text.startsWith(marker)) {
      if (marker === "`") wasInlineCode = true;
      text = text.slice(0, -marker.length);
      tailTrim += marker.length;
    }
  }

  return {
    text: text + suffix,
    leadTrim,
    tailTrim: Math.max(0, tailTrim),
    linkTarget,
    wasInlineCode,
  };
}

/**
 * Condense long URLs, file paths, hex SHAs, and UUIDs for clean stage display
 * while preserving the full token in `whisper` and assigning technical metadata
 * (`tokenTag`, `leadingEllipsis`, `isTechnical` for Geist Mono rendering).
 */
function condenseTechnicalToken(cleanWord, linkTarget = "", wasInlineCode = false) {
  let trail = "";
  let core = cleanWord;
  const punctMatch = /([.,;:!?)\]}'"]+)$/.exec(core);
  if (punctMatch && core.length > punctMatch[1].length + 4) {
    trail = punctMatch[1];
    core = core.slice(0, -trail.length);
  }

  if (URL_RE.test(core)) {
    try {
      const u = new URL(core);
      const parts = u.pathname.split("/").filter(Boolean);
      let short = u.host;
      if (parts.length === 1) short = `${u.host}/${parts[0]}`;
      else if (parts.length > 1) short = `${u.host}/…/${parts[parts.length - 1]}`;
      if (short.length > 26) short = `${u.host}/…`;
      return {
        display: short + trail,
        whisper: middleEllipsize(core, 76),
        isTechnical: true,
        isDigitsOrHash: true,
        tokenTag: "URL",
        leadingEllipsis: false,
      };
    } catch {
      return {
        display: middleEllipsize(core, 22) + trail,
        whisper: middleEllipsize(core, 76),
        isTechnical: true,
        isDigitsOrHash: true,
        tokenTag: "URL",
        leadingEllipsis: false,
      };
    }
  }

  if (WIN_PATH_RE.test(core)) {
    const parts = core.split("\\").filter(Boolean);
    if (core.length > 22 && parts.length >= 3) {
      const drive = parts[0];
      const last = parts[parts.length - 1];
      const prev = parts[parts.length - 2];
      const candidate = `${drive}\\…\\${prev}\\${last}`;
      const short = candidate.length <= 26 ? candidate : `${drive}\\…\\${last}`;
      return {
        display: short + trail,
        whisper: middleEllipsize(core, 76),
        isTechnical: true,
        isDigitsOrHash: true,
        tokenTag: "PATH",
        leadingEllipsis: true,
      };
    }
    return {
      display: cleanWord,
      whisper: core,
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "PATH",
      leadingEllipsis: false,
    };
  }

  if (POSIX_OR_REL_PATH_RE.test(core)) {
    const parts = core.split("/").filter(Boolean);
    if (core.length > 22 && parts.length >= 3) {
      const last = parts[parts.length - 1];
      const prev = parts[parts.length - 2];
      const candidate = `…/${prev}/${last}`;
      const short = candidate.length <= 26 ? candidate : `…/${last}`;
      return {
        display: short + trail,
        whisper: middleEllipsize(core, 76),
        isTechnical: true,
        isDigitsOrHash: true,
        tokenTag: "PATH",
        leadingEllipsis: true,
      };
    }
    return {
      display: cleanWord,
      whisper: core,
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "PATH",
      leadingEllipsis: false,
    };
  }

  if (SHORT_CODE_PATH_RE.test(core)) {
    return {
      display: cleanWord,
      whisper: core,
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "PATH",
      leadingEllipsis: false,
    };
  }

  if (UUID_RE.test(core)) {
    return {
      display: `${core.slice(0, 8)}…${core.slice(-4)}${trail}`,
      whisper: core,
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "ID",
      leadingEllipsis: false,
    };
  }

  if (HEX_SHA_RE.test(core)) {
    const has0x = core.startsWith("0x") || core.startsWith("0X");
    const rawHex = has0x ? core.slice(2) : core;
    let shortHex;
    if (rawHex.length >= 24) {
      // Full git SHAs condense to `head8…tail8` (or `0xhead6…tail6`)
      shortHex = has0x
        ? `${core.slice(0, 8)}…${core.slice(-6)}`
        : `${core.slice(0, 8)}…${core.slice(-8)}`;
    } else {
      const prefixLen = has0x ? 9 : 8;
      shortHex = `${core.slice(0, prefixLen)}…`;
    }
    return {
      display: `${shortHex}${trail}`,
      whisper: core,
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "HASH",
      leadingEllipsis: false,
    };
  }

  if (ID_TOKEN_RE.test(core)) {
    const short = core.length > 18 ? `${core.slice(0, 12)}…` : core;
    return {
      display: `${short}${trail}`,
      whisper: middleEllipsize(core, 76),
      isTechnical: true,
      isDigitsOrHash: true,
      tokenTag: "ID",
      leadingEllipsis: false,
    };
  }

  if (wasInlineCode || CODE_FILENAME_RE.test(core)) {
    return {
      display: cleanWord,
      whisper: linkTarget ? middleEllipsize(linkTarget, 76) : "",
      isTechnical: true,
      isDigitsOrHash: /\d/.test(core) || wasInlineCode,
      tokenTag: CODE_FILENAME_RE.test(core) ? "PATH" : null,
      leadingEllipsis: false,
    };
  }

  const hasDigits = /\d/.test(core);
  return {
    display: cleanWord,
    whisper: linkTarget ? middleEllipsize(linkTarget, 76) : "",
    isTechnical: false,
    isDigitsOrHash: hasDigits,
    tokenTag: null,
    leadingEllipsis: false,
  };
}

/**
 * Classify trailing punctuation pause weight (`"none" | "clause" | "sentence"`)
 * with false-dot protection on file extensions (`server.ts`), versions (`v0.9.40`),
 * abbreviations (`e.g.`), single initials (`A.`), and list numbers (`1.`).
 */
export function classifyPunctuation(rawWord) {
  const stripped = String(rawWord ?? "").replace(CLOSING_WRAPPERS_RE, "");
  if (!stripped) return "none";

  if (/[!?\u2026]$/.test(stripped)) return "sentence";
  if (/[,;:\u2014\u2013]$/.test(stripped)) return "clause";

  if (stripped.endsWith(".")) {
    const lower = stripped.toLowerCase();
    if (ABBREVIATIONS.has(lower)) return "none";
    if (/^\d+\.$/.test(stripped)) return "none";
    if (/^[A-Z]\.$/.test(stripped)) return "none";
    const withoutFinalDot = stripped.slice(0, -1);
    if (/\.\w+$/.test(withoutFinalDot) && /\d/.test(withoutFinalDot)) return "none";
    return "sentence";
  }

  return "none";
}

/**
 * Scan raw text for fenced code blocks (``` ... ```) and Markdown
 * pipe tables so they collapse into single semantic sentinel cards
 * (`[CODE · ts] 18 lines · fenced block` / `[TABLE] 4 rows · markdown table`)
 * that auto-pause on arrival.
 */
function findStructuredRegions(text) {
  const regions = [];
  const fenceRe = /(^|\r?\n)([ \t]*`{3,}([^\r\n`]*)\r?\n(?:[\s\S]*?\r?\n)?[ \t]*`{3,}[ \t]*)(?=\r?\n|$)/g;
  for (let m = fenceRe.exec(text); m; m = fenceRe.exec(text)) {
    const leadLen = m[1].length;
    const blockText = m[2];
    const lang = (m[3] || "").trim().split(/\s+/)[0] || "";
    const start = m.index + leadLen;
    const end = start + blockText.length;
    const lineCount = Math.max(0, blockText.split(/\r?\n/).length - 2);
    const lineWords = `${lineCount} line${lineCount === 1 ? "" : "s"}`;
    const display = lang ? `CODE · ${lang} · ${lineWords}` : `CODE · ${lineWords}`;
    const sentinelBadge = lang ? `CODE · ${lang}` : "CODE";
    const sentinelDetail = `${lineWords} · fenced block`;
    regions.push({
      kind: "code",
      start,
      end,
      display,
      sentinelBadge,
      sentinelDetail,
      tokenTag: "CODE",
      whisper: lang
        ? `fenced ${lang} (${lineWords}) — hold or ▶ to skip`
        : `fenced code (${lineWords}) — hold or ▶ to skip`,
    });
  }

  const isInsideFence = (pos) => regions.some((r) => pos >= r.start && pos < r.end);
  const lines = [];
  let cursor = 0;
  for (const part of text.split(/(\r?\n)/)) {
    if (part === "\n" || part === "\r\n") {
      if (lines.length) lines[lines.length - 1].endWithBreak = cursor + part.length;
    } else {
      lines.push({
        text: part,
        start: cursor,
        end: cursor + part.length,
        endWithBreak: cursor + part.length,
      });
    }
    cursor += part.length;
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!isInsideFence(line.start) && /^\s*\|.+\|\s*$/.test(line.text)) {
      let j = i + 1;
      let hasDivider = /^\s*\|[\s:|-]+\|\s*$/.test(line.text);
      while (j < lines.length && !isInsideFence(lines[j].start) && /^\s*\|.+\|\s*$/.test(lines[j].text)) {
        if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[j].text)) hasDivider = true;
        j += 1;
      }
      if (j - i >= 2 && hasDivider) {
        const start = lines[i].start;
        const end = lines[j - 1].end;
        const dataRows = Math.max(1, j - i - 1);
        const rowWords = `${dataRows} row${dataRows === 1 ? "" : "s"}`;
        regions.push({
          kind: "table",
          start,
          end,
          display: `TABLE · ${rowWords}`,
          sentinelBadge: "TABLE",
          sentinelDetail: `${rowWords} · markdown table`,
          tokenTag: "TABLE",
          whisper: `markdown table (${rowWords}) — hold or ▶ to skip`,
        });
        i = j;
        continue;
      }
    }
    i += 1;
  }

  return regions.sort((a, b) => a.start - b.start);
}

function tokenizeProseSpan(fullText, spanStart, spanEnd, tokensOut) {
  const slice = fullText.slice(spanStart, spanEnd);
  const wordRe = /\S+/g;
  for (let m = wordRe.exec(slice); m; m = wordRe.exec(slice)) {
    const rawWord = m[0];
    const rawStart = spanStart + m.index;
    const rawEnd = rawStart + rawWord.length;

    if (tokensOut.length > 0) {
      const prev = tokensOut[tokensOut.length - 1];
      const between = fullText.slice(prev.rawEnd, rawStart);
      if (/\r?\n[ \t]*\r?\n/.test(between)) {
        prev.paragraphEnd = true;
        if (prev.punct !== "sentence") prev.punct = "sentence";
      }
    }

    const linePrefix = fullText.slice(Math.max(0, fullText.lastIndexOf("\n", rawStart - 1) + 1), rawStart);
    const atLineStart = /^[ \t]*$/.test(linePrefix);
    if (atLineStart && /^(?:#{1,6}|>|[-*+]|---+|===+)$/.test(rawWord)) {
      continue;
    }

    if ((rawWord === "—" || rawWord === "–" || rawWord === "--") && tokensOut.length > 0) {
      const prev = tokensOut[tokensOut.length - 1];
      if (prev.punct === "none") prev.punct = "clause";
      continue;
    }

    const unwrapped = unwrapInlineMarkdown(rawWord);
    if (!unwrapped.text) continue;

    const condensed = condenseTechnicalToken(
      unwrapped.text,
      unwrapped.linkTarget,
      unwrapped.wasInlineCode,
    );
    const display = condensed.display;
    if (!display) continue;

    const innerStart = Math.min(rawEnd, rawStart + unwrapped.leadTrim);
    const innerEnd = Math.max(innerStart, rawEnd - unwrapped.tailTrim);
    const punct = classifyPunctuation(unwrapped.text);

    tokensOut.push({
      index: tokensOut.length,
      kind: "word",
      sentinelKind: null,
      sentinelBadge: null,
      sentinelDetail: null,
      tokenTag: condensed.tokenTag,
      leadingEllipsis: Boolean(condensed.leadingEllipsis),
      raw: rawWord,
      display,
      whisper: condensed.whisper,
      orpIndex: computeOrpIndex(display),
      rawStart,
      rawEnd,
      innerStart,
      innerEnd,
      isTechnical: condensed.isTechnical,
      isDigitsOrHash: condensed.isDigitsOrHash,
      punct,
      paragraphEnd: false,
    });
  }
}

/**
 * Tokenize raw message/document text into RSVP word & sentinel tokens while
 * preserving exact `[rawStart, rawEnd]` character offsets into `rawText`.
 */
export function tokenizeRsvpText(rawText) {
  const text = String(rawText ?? "");
  if (!text.trim()) return [];

  const regions = findStructuredRegions(text);
  const tokens = [];
  let cursor = 0;

  for (const region of regions) {
    if (region.start > cursor) {
      tokenizeProseSpan(text, cursor, region.start, tokens);
    }
    if (tokens.length > 0) {
      const prev = tokens[tokens.length - 1];
      if (/\r?\n/.test(text.slice(prev.rawEnd, region.start))) {
        prev.paragraphEnd = true;
        prev.punct = "sentence";
      }
    }
    tokens.push({
      index: tokens.length,
      kind: "sentinel",
      sentinelKind: region.kind,
      sentinelBadge: region.sentinelBadge,
      sentinelDetail: region.sentinelDetail,
      tokenTag: region.tokenTag,
      leadingEllipsis: false,
      raw: text.slice(region.start, region.end),
      display: region.display,
      whisper: region.whisper,
      orpIndex: computeOrpIndex(region.display),
      rawStart: region.start,
      rawEnd: region.end,
      innerStart: region.start,
      innerEnd: region.end,
      isTechnical: true,
      isDigitsOrHash: false,
      punct: "sentence",
      paragraphEnd: true,
    });
    cursor = region.end;
  }

  if (cursor < text.length) {
    tokenizeProseSpan(text, cursor, text.length, tokens);
  }

  return tokens;
}

/**
 * Compute ORP index for a 2-word smart pair, nudging off the inter-word space
 * onto an adjacent alphanumeric glyph.
 */
export function computePairOrpIndex(firstDisplay, secondDisplay) {
  const combined = `${firstDisplay} ${secondDisplay}`;
  const g1 = toGlyphs(firstDisplay);
  const g2 = toGlyphs(secondDisplay);
  const spaceIdx = g1.length;
  let idx = computeOrpIndex(combined);
  if (idx === spaceIdx) {
    idx = g1.length >= g2.length ? Math.max(0, spaceIdx - 1) : Math.min(g1.length + g2.length, spaceIdx + 1);
  }
  return idx;
}

/**
 * Build display units from tokens according to `settings.mode` (`"1w"` or `"2w"`)
 * and `settings.codeHandling` (`"pause"` default, or `"skip"`).
 */
export function buildRsvpUnits(tokens, settings = DEFAULT_SPEED_READER_SETTINGS) {
  const cfg = sanitizeSpeedReaderSettings(settings);
  const list = Array.isArray(tokens) ? tokens : [];
  const units = [];

  let i = 0;
  while (i < list.length) {
    const t0 = list[i];
    if (t0.kind === "sentinel" && cfg.codeHandling === "skip") {
      i += 1;
      continue;
    }

    if (cfg.mode === "2w" && t0.kind === "word" && i + 1 < list.length) {
      const t1 = list[i + 1];
      const len0 = toGlyphs(t0.display).length;
      const len1 = toGlyphs(t1.display).length;
      const canPair =
        t1.kind === "word" &&
        t0.punct === "none" &&
        !t0.paragraphEnd &&
        !t0.isTechnical &&
        !t1.isTechnical &&
        len0 + 1 + len1 <= 14;

      if (canPair) {
        const display = `${t0.display} ${t1.display}`;
        units.push({
          unitIndex: units.length,
          isPair: true,
          kind: "word",
          sentinelKind: null,
          sentinelBadge: null,
          sentinelDetail: null,
          tokenTag: null,
          leadingEllipsis: false,
          display,
          whisper: t0.whisper || t1.whisper || "",
          orpIndex: computePairOrpIndex(t0.display, t1.display),
          firstTokenIndex: t0.index,
          lastTokenIndex: t1.index,
          rawStart: t0.rawStart,
          rawEnd: t1.rawEnd,
          innerStart: t0.innerStart,
          innerEnd: t1.innerEnd,
          isTechnical: false,
          isDigitsOrHash: t0.isDigitsOrHash || t1.isDigitsOrHash,
          punct: t1.punct,
          paragraphEnd: t1.paragraphEnd,
          charCount: len0 + len1,
        });
        i += 2;
        continue;
      }
    }

    units.push({
      unitIndex: units.length,
      isPair: false,
      kind: t0.kind,
      sentinelKind: t0.sentinelKind,
      sentinelBadge: t0.sentinelBadge ?? null,
      sentinelDetail: t0.sentinelDetail ?? null,
      tokenTag: t0.tokenTag ?? null,
      leadingEllipsis: Boolean(t0.leadingEllipsis),
      display: t0.display,
      whisper: t0.whisper,
      orpIndex: t0.orpIndex,
      firstTokenIndex: t0.index,
      lastTokenIndex: t0.index,
      rawStart: t0.rawStart,
      rawEnd: t0.rawEnd,
      innerStart: t0.innerStart,
      innerEnd: t0.innerEnd,
      isTechnical: t0.isTechnical,
      isDigitsOrHash: t0.isDigitsOrHash,
      punct: t0.punct,
      paragraphEnd: t0.paragraphEnd,
      charCount:
        toGlyphs(t0.display).filter((g) => LETTER_OR_DIGIT_RE.test(g)).length ||
        toGlyphs(t0.display).length,
    });
    i += 1;
  }

  return units;
}

/**
 * Build structured paused/scrubbing whisper parts (`{ mono, before, focus, after, text }`)
 * for the dedicated 20 px Whisper Lane below the reticle stage.
 */
export function buildPausedWhisperParts(tokens, unit, radius = 3) {
  if (!unit) return { mono: false, before: "", focus: "", after: "", text: "" };
  if (unit.whisper) {
    return {
      mono: unit.kind !== "sentinel",
      before: "",
      focus: unit.whisper,
      after: "",
      text: unit.whisper,
    };
  }
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { mono: false, before: "", focus: unit.display || "", after: "", text: unit.display || "" };
  }

  const first = Math.max(0, unit.firstTokenIndex ?? 0);
  const last = Math.min(tokens.length - 1, unit.lastTokenIndex ?? first);
  const start = Math.max(0, first - radius);
  const end = Math.min(tokens.length - 1, last + radius);

  const beforeWords = tokens
    .slice(start, first)
    .map((t) => t.display)
    .join(" ");
  const focus = tokens
    .slice(first, last + 1)
    .map((t) => t.display)
    .join(" ");
  const afterWords = tokens
    .slice(last + 1, end + 1)
    .map((t) => t.display)
    .join(" ");

  const before = beforeWords ? `${start > 0 ? "…" : ""}${beforeWords} ` : start > 0 ? "…" : "";
  const after = afterWords ? ` ${afterWords}${end < tokens.length - 1 ? "…" : ""}` : end < tokens.length - 1 ? "…" : "";
  const bracketed = [
    beforeWords ? `${start > 0 ? "…" : ""}${beforeWords}` : "",
    `[${focus}]`,
    afterWords ? `${afterWords}${end < tokens.length - 1 ? "…" : ""}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    mono: false,
    before,
    focus,
    after,
    text: bracketed || focus,
  };
}

/**
 * Build paused/scrubbing context whisper string (`±radius` neighboring words,
 * or full technical/sentinel whisper when present).
 */
export function buildPausedContextWhisper(tokens, unit, radius = 3) {
  return buildPausedWhisperParts(tokens, unit, radius).text;
}

/**
 * Find the token index matching a raw character offset inside `rawText`.
 */
export function findTokenIndexAtOffset(tokens, charOffset) {
  if (!Array.isArray(tokens) || tokens.length === 0) return -1;
  const off = Math.max(0, Number(charOffset) || 0);

  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tok = tokens[mid];
    if (off < tok.rawStart) {
      hi = mid - 1;
    } else if (off > tok.rawEnd) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }

  const after = lo < tokens.length ? tokens[lo] : null;
  const before = hi >= 0 ? tokens[hi] : null;
  if (after && before) {
    return off - before.rawEnd <= after.rawStart - off ? hi : lo;
  }
  return after ? lo : hi;
}

/**
 * Map a `tokenIndex` onto its enclosing `unitIndex` in `units`.
 */
export function findUnitIndexForToken(units, tokenIndex) {
  if (!Array.isArray(units) || units.length === 0) return 0;
  const target = Math.max(0, Number(tokenIndex) || 0);
  for (let i = 0; i < units.length; i += 1) {
    if (target >= units[i].firstTokenIndex && target <= units[i].lastTokenIndex) return i;
    if (units[i].firstTokenIndex > target) return i;
  }
  return units.length - 1;
}

/**
 * Adaptive per-unit dwell duration in milliseconds around `settings.wpm`:
 *   - `dwellStrength` (0–200%) scales ONLY the word-length bonus (`lenMult`).
 *   - `techMult` (1.35x on digit/hash/code tokens) is independent of `dwellStrength`.
 *   - `punctMult` (1.5x clause, 2.0x sentence, 2.2x paragraph end) is controlled by
 *     `settings.punctuationPauses` and is never killed by `dwellStrength = 0%` nor
 *     inflated to 3x by `dwellStrength = 200%`.
 *   - Combined multiplier caps at 3.5x `unitBaseMs`.
 */
export function computeUnitDwellMs(unit, settings = DEFAULT_SPEED_READER_SETTINGS) {
  const cfg = sanitizeSpeedReaderSettings(settings);
  const baseSingleMs = 60000 / cfg.wpm;
  const unitBaseMs = baseSingleMs * (unit?.isPair ? 1.85 : 1.0);
  if (!unit) return Math.round(unitBaseMs);

  const strength = cfg.dwellStrength / 100;
  const effectiveChars = unit.isPair ? Math.round((unit.charCount || 0) * 0.58) : unit.charCount || 0;
  const rawLenBonus = Math.min(0.6, Math.max(0, effectiveChars - 5) * 0.08);
  const lenMult = 1 + rawLenBonus * strength;

  const techMult = unit.isDigitsOrHash ? 1.35 : 1.0;

  let punctMult = 1.0;
  if (cfg.punctuationPauses) {
    if (unit.paragraphEnd) punctMult = 2.2;
    else if (unit.punct === "sentence") punctMult = 2.0;
    else if (unit.punct === "clause") punctMult = 1.5;
  }

  const combinedMult = Math.min(3.5, lenMult * techMult * punctMult);
  return Math.max(25, Math.round(unitBaseMs * combinedMult));
}

/**
 * Estimate remaining reading time in milliseconds from `fromUnitIndex` to end.
 */
export function estimateRemainingMs(units, fromUnitIndex, settings = DEFAULT_SPEED_READER_SETTINGS) {
  if (!Array.isArray(units) || units.length === 0) return 0;
  let total = 0;
  const start = Math.max(0, Math.min(units.length, Number(fromUnitIndex) || 0));
  for (let i = start; i < units.length; i += 1) {
    total += computeUnitDwellMs(units[i], settings);
  }
  return total;
}

/**
 * Format remaining duration cleanly (`18s`, `1m 12s`).
 */
export function formatRemainingTime(ms) {
  const sec = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}

/**
 * Create a Live Throttle pointer session anchored at `startX` and `initialWpm`.
 */
export function createLiveThrottleSession(startX, initialWpm, options = {}) {
  const pxPerWpm = Number(options.pxPerWpm) > 0 ? Number(options.pxPerWpm) : THROTTLE_PX_PER_WPM;
  const deadzonePx = Number.isFinite(options.deadzonePx) ? Math.max(0, Number(options.deadzonePx)) : THROTTLE_DEADZONE_PX;
  const minWpm = Number.isFinite(options.minWpm) ? Number(options.minWpm) : MIN_WPM;
  const maxWpm = Number.isFinite(options.maxWpm) ? Number(options.maxWpm) : MAX_WPM;

  return {
    anchorX: Number(startX) || 0,
    anchorWpm: clampNumber(initialWpm, minWpm, maxWpm, DEFAULT_WPM),
    currentWpm: clampNumber(initialWpm, minWpm, maxWpm, DEFAULT_WPM),
    engaged: deadzonePx === 0,
    pxPerWpm,
    deadzonePx,
    minWpm,
    maxWpm,
  };
}

/**
 * Update Live Throttle state for a new horizontal pointer coordinate `clientX`.
 */
export function updateLiveThrottleSession(session, clientX) {
  if (!session) return { wpm: DEFAULT_WPM, deltaWpm: 0, engaged: false, changed: false };
  const x = Number(clientX) || 0;
  const rawDx = x - session.anchorX;

  if (!session.engaged) {
    if (Math.abs(rawDx) <= session.deadzonePx) {
      return { wpm: session.currentWpm, deltaWpm: 0, engaged: false, changed: false };
    }
    session.anchorX += rawDx > 0 ? session.deadzonePx : -session.deadzonePx;
    session.engaged = true;
  }

  const effectiveDx = x - session.anchorX;
  const unclamped = session.anchorWpm + effectiveDx / session.pxPerWpm;
  const nextWpm = Math.round(clampNumber(unclamped, session.minWpm, session.maxWpm, session.currentWpm));

  if (unclamped > session.maxWpm) {
    session.anchorWpm = session.maxWpm;
    session.anchorX = x;
  } else if (unclamped < session.minWpm) {
    session.anchorWpm = session.minWpm;
    session.anchorX = x;
  }

  const prev = session.currentWpm;
  session.currentWpm = nextWpm;
  return {
    wpm: nextWpm,
    deltaWpm: nextWpm - prev,
    engaged: session.engaged,
    changed: nextWpm !== prev,
  };
}

/**
 * 4-way wheel classification: map `(dx, dy)` relative to wheel origin `(x0, y0)`
 * into `"center" | "up" | "down" | "left" | "right"` with Euclidean deadzone
 * (`28 px` mouse / `36 px` touch), `14 px` top/bottom viewport-edge clamp, and
 * `±8°` angular hysteresis on the diagonal boundaries (`±45°`, `±135°`).
 */
export function resolveWheelSector(dx, dy, options = {}) {
  const x = Number(dx) || 0;
  const y = Number(dy) || 0;
  const isTouch = Boolean(options.isTouch);
  const baseR =
    Number.isFinite(options.deadzonePx) && options.deadzonePx > 0
      ? Number(options.deadzonePx)
      : isTouch
        ? WHEEL_DEADZONE_TOUCH_PX
        : WHEEL_DEADZONE_MOUSE_PX;
  const edgeClamp =
    Number.isFinite(options.edgeClampPx) && options.edgeClampPx > 0
      ? Number(options.edgeClampPx)
      : WHEEL_EDGE_CLAMP_PX;
  const h = Number.isFinite(options.hysteresisDeg)
    ? Math.max(0, Math.min(20, Number(options.hysteresisDeg)))
    : WHEEL_HYSTERESIS_DEG;

  const originY = Number.isFinite(options.originY) ? Number(options.originY) : null;
  const vh = Number.isFinite(options.viewportHeight) ? Number(options.viewportHeight) : null;

  const nearTopEdge = originY !== null && originY <= baseR;
  const nearBottomEdge = originY !== null && vh !== null && vh - originY <= baseR;

  const r = Math.hypot(x, y);
  const topClampedActive = nearTopEdge && y < -edgeClamp && Math.abs(y) >= Math.abs(x);
  const bottomClampedActive = nearBottomEdge && y > edgeClamp && Math.abs(y) >= Math.abs(x);

  if (!topClampedActive && !bottomClampedActive && r <= baseR) {
    return "center";
  }

  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  const prev = options.prevSector || "center";

  if (prev === "up" && deg >= -135 - h && deg <= -45 + h) return "up";
  if (prev === "down" && deg >= 45 - h && deg <= 135 + h) return "down";
  if (prev === "right" && deg >= -45 - h && deg <= 45 + h) return "right";
  if (prev === "left" && (deg >= 135 - h || deg <= -135 + h)) return "left";

  if (deg >= -135 && deg <= -45) return "up";
  if (deg >= 45 && deg <= 135) return "down";
  if (deg > -45 && deg < 45) return "right";
  return "left";
}

/**
 * Create a trackpad/wheel accumulator for `LOCKED`/`ENGAGED`
 * WPM tuning (`±25 wpm` per `100 px` normalized detent, `Shift` = `±10 wpm`,
 * zero slack on sign reversal).
 */
export function createWheelSpeedAccumulator(options = {}) {
  return {
    accPx: 0,
    detentPx:
      Number(options.detentPx) > 0 ? Number(options.detentPx) : WHEEL_DETENT_PX,
    stepWpm: Number(options.stepWpm) > 0 ? Number(options.stepWpm) : WHEEL_WPM_STEP,
    fineStepWpm:
      Number(options.fineStepWpm) > 0 ? Number(options.fineStepWpm) : WHEEL_WPM_FINE_STEP,
    minWpm: Number.isFinite(options.minWpm) ? Number(options.minWpm) : MIN_WPM,
    maxWpm: Number.isFinite(options.maxWpm) ? Number(options.maxWpm) : MAX_WPM,
  };
}

/**
 * Apply a single wheel event `{ deltaX, deltaY, deltaMode, shiftKey }` to `acc`
 * and return `{ wpm, deltaWpm, detents, changed, ignored }`.
 */
export function applyWheelSpeedDelta(acc, ev, currentWpm) {
  const baseWpm = clampNumber(currentWpm, acc?.minWpm ?? MIN_WPM, acc?.maxWpm ?? MAX_WPM, DEFAULT_WPM);
  if (!acc || !ev) {
    return { wpm: baseWpm, deltaWpm: 0, detents: 0, changed: false, ignored: true };
  }

  const rawX = Number(ev.deltaX) || 0;
  const rawY = Number(ev.deltaY) || 0;
  // Ignore dominant horizontal wheel/trackpad noise in LOCKED/ENGAGED
  if (rawY === 0 || Math.abs(rawX) > Math.abs(rawY)) {
    return { wpm: baseWpm, deltaWpm: 0, detents: 0, changed: false, ignored: true };
  }

  let normY = rawY;
  if (ev.deltaMode === 1) {
    normY = rawY * 33;
  } else if (ev.deltaMode === 2) {
    normY = Math.sign(rawY) * acc.detentPx;
  }

  // Zero accumulator immediately on sign reversal for zero dead slack
  if (acc.accPx !== 0 && Math.sign(normY) !== Math.sign(acc.accPx)) {
    acc.accPx = 0;
  }

  acc.accPx += normY;
  const whole = Math.trunc(Math.abs(acc.accPx) / acc.detentPx);
  if (whole === 0) {
    return { wpm: baseWpm, deltaWpm: 0, detents: 0, changed: false, ignored: false };
  }

  // Web sign convention: deltaY < 0 (wheel UP) = faster (+WPM); deltaY > 0 (wheel DOWN) = slower (-WPM)
  const dir = acc.accPx < 0 ? 1 : -1;
  acc.accPx -= Math.sign(acc.accPx) * whole * acc.detentPx;
  const detents = dir * whole;
  const step = ev.shiftKey ? acc.fineStepWpm : acc.stepWpm;
  const nextWpm = clampNumber(baseWpm + detents * step, acc.minWpm, acc.maxWpm, baseWpm);
  return {
    wpm: nextWpm,
    deltaWpm: nextWpm - baseWpm,
    detents,
    changed: nextWpm !== baseWpm,
    ignored: false,
  };
}
