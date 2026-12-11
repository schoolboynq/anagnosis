/**
 * Anagnosis Perceptual Colour Schemes (`src/shared/speed-reader/colour-schemes.mjs`).
 *
 * 21 dark-mode palettes (`Default (Mint)` plus 20 curated 5-stop schemes).
 * Every palette derives surfaces, reading accent (`--mint`), scrub/control accent
 * (`--gold`), and technical sentinel tone (`--tone-tool`) while enforcing WCAG AA+
 * contrast (`>= 5.2:1` accents, `>= 10.5:1` primary ink) and clear visual separation
 * (`hueGap >= 45 deg`, `rgbDistance >= 60`) between reading and scrubbing states.
 */

const scheme = (id, name, stops, tagline) =>
  Object.freeze({ id, name, stops: Object.freeze(stops), tagline });

export const DEFAULT_SCHEME_ID = "default";
export const DEFAULT_SCHEME_NAME = "Default (Mint)";
export const SCHEME_STORAGE_KEY = "anagnosis.speed-reader.scheme.v1";
export const SCHEME_EVENT_NAME = "anagnosis:speed-reader-scheme";
export const STOP_POSITIONS = Object.freeze([0, 25, 50, 75, 100]);

export const CURATED_COLOUR_SCHEMES = Object.freeze([
  scheme("red-horizon", "Red horizon", ["#0B0B0B", "#7A2621", "#D7585E", "#EEB0BD", "#C2C6CD"], "Crimson & ash"),
  scheme("shrine-gate", "Shrine gate", ["#11131C", "#2D1827", "#7C2D32", "#C57B71", "#E2D3CE"], "Vermilion dusk"),
  scheme("plum-ember", "Plum ember", ["#24121A", "#8F302B", "#BB866C", "#8CBBC4", "#D8D3DC"], "Plum & sea glass"),
  scheme("persimmon-haze", "Persimmon haze", ["#C4C8CF", "#D3BEB8", "#E0A68F", "#E28058", "#D45530"], "Warm persimmon"),
  scheme("tottori-dunes", "Tottori dunes", ["#1E2A47", "#476285", "#B2B4AF", "#CCA371", "#A9733F"], "Slate & sand"),
  scheme("autumn-ridge", "Autumn ridge", ["#1C1512", "#5D2E1C", "#A45631", "#D38D5C", "#EAC08C"], "Copper & amber"),
  scheme("lantern-dusk", "Lantern dusk", ["#2B3350", "#65637A", "#C1AC9A", "#BDA6A3", "#8E939E"], "Twilight lilac"),
  scheme("snow-country", "Snow country", ["#D3D6DA", "#C7CDD4", "#9BA2AC", "#59606B", "#252A32"], "Monochrome frost"),
  scheme("fuji-morning", "Fuji morning", ["#EEE4DC", "#ECC8B8", "#C0B7BE", "#7989A7", "#3E5079"], "Dawn mist"),
  scheme("low-tide", "Low tide", ["#C5CFC3", "#86B1AC", "#3E767E", "#173C4A", "#0A1A24"], "Coastal teal"),
  scheme("sage-horizon", "Sage horizon", ["#141B33", "#2B4872", "#7C9FC4", "#9DBB87", "#6F9658"], "Navy & sage"),
  scheme("kelp-forest", "Kelp forest", ["#0E1716", "#15332F", "#51664D", "#A5A36E", "#E3D7A4"], "Deep pine"),
  scheme("aurora-field", "Aurora field", ["#8FA6D4", "#9BC79F", "#487F48", "#0F271A", "#050807"], "Northern green"),
  scheme("yuzu-grove", "Yuzu grove", ["#F0EDD6", "#E9DEA1", "#CFC770", "#99A454", "#5B6E3B"], "Citrus moss"),
  scheme("moss-light", "Moss light", ["#DDDFD2", "#A6B79C", "#5D765D", "#223225", "#090D0A"], "Forest canopy"),
  scheme("harbor-dawn", "Harbor dawn", ["#141A30", "#263953", "#62687C", "#B28887", "#D9AB9E"], "Indigo & rose"),
  scheme("kyoto-dusk", "Kyoto dusk", ["#141C40", "#1E3D6E", "#8294A8", "#EBAE7E", "#E66C27"], "Cobalt & sunset"),
  scheme("moon-haze", "Moon haze", ["#3A3F4F", "#A19D98", "#E2D8C7", "#747883", "#232836"], "Silver ink"),
  scheme("indigo-hour", "Indigo hour", ["#2A2A4D", "#403D6E", "#826897", "#DBA29E", "#F4C99E"], "Violet & peach"),
  scheme("cedar-smoke", "Cedar smoke", ["#1B1917", "#3A312A", "#685B50", "#A09487", "#CFC6BA"], "Warm charcoal"),
]);

export const DEFAULT_SCHEME_ENTRY = Object.freeze({
  id: DEFAULT_SCHEME_ID,
  name: DEFAULT_SCHEME_NAME,
  stops: Object.freeze(["#1e3130", "#14262f", "#0b1012", "#173035", "#a4dfc0"]),
  tagline: "Obsidian & mint",
});

export const ALL_COLOUR_SCHEMES = Object.freeze([
  DEFAULT_SCHEME_ENTRY,
  ...CURATED_COLOUR_SCHEMES,
]);

const BY_ID = new Map(ALL_COLOUR_SCHEMES.map((entry) => [entry.id, entry]));

export function resolveSchemeId(id) {
  if (typeof id !== "string") return DEFAULT_SCHEME_ID;
  return BY_ID.has(id) ? id : DEFAULT_SCHEME_ID;
}

export function getSchemeEntry(id) {
  return BY_ID.get(resolveSchemeId(id)) ?? DEFAULT_SCHEME_ENTRY;
}

export function gradientOf(entry, angle = "135deg") {
  const target = typeof entry === "string" ? getSchemeEntry(entry) : entry;
  return `linear-gradient(${angle}, ${target.stops.map((stop, idx) => `${stop} ${STOP_POSITIONS[idx]}%`).join(", ")})`;
}

export function rgbOf(hex) {
  const n = Number.parseInt(String(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function hexOf([r, g, b]) {
  return `#${[r, g, b]
    .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function rgbaOf(hex, alpha) {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const toLinear = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const fromLinear = (v) =>
  255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export function luminance(hex) {
  const [r, g, b] = rgbOf(hex).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

export function mix(a, b, t) {
  const [p, q] = [rgbOf(a), rgbOf(b)];
  return hexOf(p.map((v, i) => v + (q[i] - v) * t));
}

export function rgbDistance(a, b) {
  const p = rgbOf(a);
  const q = rgbOf(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

function hslOf(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m0 = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return hexOf([(r + m0) * 255, (g + m0) * 255, (b + m0) * 255]);
}

const chroma = (hex) => {
  const { s, l } = hslOf(hex);
  return s * (1 - Math.abs(2 * l - 1));
};

export function hueGap(a, b) {
  const d = Math.abs(hslOf(a).h - hslOf(b).h) % 360;
  return d > 180 ? 360 - d : d;
}

function withinLuminance(hex, low, high) {
  const now = luminance(hex);
  if (now >= low && now <= high) return hex.toLowerCase();
  const target = now < low ? low : high;
  let linear = rgbOf(hex).map(toLinear);
  if (now <= 1e-6) {
    linear = [target, target, target];
  } else {
    const scaled = linear.map((v) => v * (target / now));
    if (Math.max(...scaled) <= 1) {
      linear = scaled;
    } else {
      let lo = 0;
      let hi = 1;
      for (let step = 0; step < 30; step += 1) {
        const t = (lo + hi) / 2;
        const tried = linear.map((v) => v + (1 - v) * t);
        const lum = 0.2126 * tried[0] + 0.7152 * tried[1] + 0.0722 * tried[2];
        if (lum < target) lo = t;
        else hi = t;
      }
      linear = linear.map((v) => v + (1 - v) * hi);
    }
  }
  return hexOf(linear.map(fromLinear));
}

function liftTo(hex, against, ratio) {
  let colour = hex.toLowerCase();
  for (let step = 0; step < 40 && contrast(colour, against) < ratio; step += 1) {
    colour = mix(colour, "#ffffff", 0.08);
  }
  return contrast(colour, against) >= ratio ? colour : "#ffffff";
}

const BASE_INK = "#edf3ef";
const BASE_QUIETER_INK = "#aabcb5";
const BASE_QUIET_INK = "#8a9c95";
const BASE_SURFACE = "#11191c";
const TEXT_CONTRAST = 4.5;
const QUIET_CONTRAST = 3;
const HORIZON_LIGHTEST = 0.05;

export const SCHEME_CSS_VAR_NAMES = Object.freeze([
  "--bg-deep",
  "--bg-panel",
  "--menu-bg",
  "--menu-line",
  "--head-tone",
  "--head-line",
  "--lit-edge",
  "--hair",
  "--hair-strong",
  "--ink",
  "--ink-2",
  "--ink-3",
  "--muted",
  "--faint",
  "--mint",
  "--gold",
  "--tone-tool",
  "--scheme-gradient",
  "--scheme-ambient-top",
  "--scheme-ambient-bot",
]);

const PALETTE_CACHE = new Map();

export function computeSchemePalette(id) {
  const cleanId = resolveSchemeId(id);
  if (PALETTE_CACHE.has(cleanId)) return PALETTE_CACHE.get(cleanId);

  const entry = getSchemeEntry(cleanId);
  if (cleanId === DEFAULT_SCHEME_ID) {
    const def = Object.freeze({
      id: DEFAULT_SCHEME_ID,
      name: DEFAULT_SCHEME_NAME,
      tagline: entry.tagline,
      isDefault: true,
      cardBg: "#14262f",
      bgDeep: "#091013",
      bgPanel: "#101c22",
      ink: "#edf3ef",
      ink2: "#aabcb5",
      ink3: "#8a9c95",
      readAccent: "#a4dfc0",
      controlAccent: "#dcc68e",
      toolTone: "#9cc6d8",
      gradient: gradientOf(entry),
      vars: Object.freeze({
        "--bg-deep": "#091013",
        "--bg-panel": "#101c22",
        "--menu-bg": "rgba(20, 38, 47, 0.97)",
        "--menu-line": "rgba(164, 223, 192, 0.22)",
        "--head-tone": "rgba(164, 223, 192, 0.04)",
        "--head-line": "rgba(164, 223, 192, 0.14)",
        "--lit-edge":
          "linear-gradient(90deg, transparent 4%, rgba(164, 223, 192, 0.3) 30%, rgba(164, 223, 192, 0.3) 70%, transparent 96%)",
        "--hair": "rgba(231, 237, 233, 0.09)",
        "--hair-strong": "rgba(231, 237, 233, 0.18)",
        "--ink": "#edf3ef",
        "--ink-2": "#aabcb5",
        "--ink-3": "#8a9c95",
        "--muted": "#aabcb5",
        "--faint": "#8a9c95",
        "--mint": "#a4dfc0",
        "--gold": "#dcc68e",
        "--tone-tool": "#9cc6d8",
        "--scheme-gradient": gradientOf(entry),
        "--scheme-ambient-top": "rgba(164, 223, 192, 0.09)",
        "--scheme-ambient-bot": "rgba(156, 198, 216, 0.04)",
      }),
    });
    PALETTE_CACHE.set(cleanId, def);
    return def;
  }

  const stops = entry.stops.map((s) => s.toLowerCase());
  const byLight = [...stops].sort((a, b) => luminance(a) - luminance(b));
  const horizon = withinLuminance(stops[2], 0.006, HORIZON_LIGHTEST);
  const surface = withinLuminance(byLight[0], 0.008, 0.035);
  const coloured = [...stops].sort((a, b) => chroma(b) - chroma(a));
  const accentStop = coloured[0];
  const accent = liftTo(withinLuminance(accentStop, 0.2, 1), horizon, TEXT_CONTRAST);
  const rest = coloured.slice(1).filter((s) => chroma(s) > 0.08);
  const warmStop =
    rest.sort((a, b) => hueGap(a, "#e8a84a") - hueGap(b, "#e8a84a"))[0] ??
    mix(accentStop, "#e8cf8f", 0.5);
  const warm = liftTo(withinLuminance(warmStop, 0.25, 1), horizon, TEXT_CONTRAST);
  const uiAccent = liftTo(accent, BASE_SURFACE, TEXT_CONTRAST);
  const uiWarm = liftTo(warm, BASE_SURFACE, TEXT_CONTRAST);

  const bgDeep = withinLuminance(surface, 0.006, 0.018);
  const bgPanel = withinLuminance(mix(surface, horizon, 0.22), 0.01, 0.026);
  const cardBg = withinLuminance(mix(surface, horizon, 0.3), 0.012, 0.032);
  const readAccent = liftTo(uiAccent, cardBg, 5.2);

  const candidates = [
    uiWarm,
    ...stops.map((s) => liftTo(withinLuminance(s, 0.25, 0.78), cardBg, 5.2)),
  ];
  let controlAccent = candidates.find(
    (c) => rgbDistance(readAccent, c) >= 85 && hueGap(readAccent, c) >= 45,
  );
  if (!controlAccent) {
    const rh = hslOf(readAccent);
    const targetH = rh.h >= 340 || rh.h <= 75 ? 195 : 44;
    controlAccent = liftTo(hslToHex(targetH, 0.56, 0.72), cardBg, 5.2);
  }

  const toolBase =
    stops
      .map((s) => liftTo(withinLuminance(s, 0.28, 0.72), cardBg, 4.8))
      .find((c) => rgbDistance(c, readAccent) >= 40 && rgbDistance(c, controlAccent) >= 40) ??
    liftTo(mix(readAccent, "#9cc6d8", 0.65), cardBg, 4.8);

  const ink = liftTo(mix(BASE_INK, byLight[4], 0.14), cardBg, 10.5);
  const ink2 = liftTo(mix(BASE_QUIETER_INK, byLight[3], 0.16), cardBg, 5.2);
  const ink3 = liftTo(mix(BASE_QUIET_INK, byLight[2], 0.14), cardBg, Math.max(QUIET_CONTRAST, 3.6));

  const grad = gradientOf(entry);
  const palette = Object.freeze({
    id: entry.id,
    name: entry.name,
    tagline: entry.tagline,
    isDefault: false,
    cardBg,
    bgDeep,
    bgPanel,
    ink,
    ink2,
    ink3,
    readAccent,
    controlAccent,
    toolTone: toolBase,
    gradient: grad,
    vars: Object.freeze({
      "--bg-deep": bgDeep,
      "--bg-panel": bgPanel,
      "--menu-bg": rgbaOf(cardBg, 0.96),
      "--menu-line": rgbaOf(readAccent, 0.28),
      "--head-tone": rgbaOf(readAccent, 0.055),
      "--head-line": rgbaOf(readAccent, 0.16),
      "--lit-edge": `linear-gradient(90deg, transparent 4%, ${rgbaOf(readAccent, 0.34)} 30%, ${rgbaOf(readAccent, 0.34)} 70%, transparent 96%)`,
      "--hair": rgbaOf(ink, 0.1),
      "--hair-strong": rgbaOf(ink, 0.2),
      "--ink": ink,
      "--ink-2": ink2,
      "--ink-3": ink3,
      "--muted": ink2,
      "--faint": ink3,
      "--mint": readAccent,
      "--gold": controlAccent,
      "--tone-tool": toolBase,
      "--scheme-gradient": grad,
      "--scheme-ambient-top": rgbaOf(readAccent, 0.11),
      "--scheme-ambient-bot": rgbaOf(controlAccent, 0.05),
    }),
  });

  PALETTE_CACHE.set(cleanId, palette);
  return palette;
}

/**
 * Apply a scheme's CSS custom properties to a specific DOM element (such as
 * an injected `.hl-rsvp` overlay card on a third-party web page) without
 * modifying the host page's `:root`.
 */
export function applySchemeToElement(element, id) {
  const palette = computeSchemePalette(id);
  if (!element) return palette;
  if (element.dataset) element.dataset.scheme = palette.id;
  element.setAttribute?.("data-scheme", palette.id);
  if (element.style) {
    for (const [name, value] of Object.entries(palette.vars)) {
      element.style.setProperty?.(name, value);
    }
  }
  return palette;
}

/**
 * Apply a scheme instantaneously to `doc.documentElement`.
 */
export function applySchemeToDocument(doc, id, { solidPopup = false } = {}) {
  const palette = computeSchemePalette(id);
  const root = doc?.documentElement;
  if (!root) return palette;

  if (root.dataset) root.dataset.scheme = palette.id;
  root.setAttribute?.("data-scheme", palette.id);

  if (root.style) {
    for (const [name, value] of Object.entries(palette.vars)) {
      if (solidPopup && name === "--menu-bg") {
        root.style.setProperty?.(name, palette.cardBg);
      } else {
        root.style.setProperty?.(name, value);
      }
    }
  }
  return palette;
}

export function createLocalSchemeStore({
  win = typeof window !== "undefined" ? window : null,
  storageKey = SCHEME_STORAGE_KEY,
} = {}) {
  return {
    load() {
      try {
        const raw = win?.localStorage?.getItem(storageKey);
        if (!raw) return DEFAULT_SCHEME_ID;
        try {
          const parsed = JSON.parse(raw);
          return resolveSchemeId(typeof parsed === "string" ? parsed : parsed?.id);
        } catch {
          return resolveSchemeId(raw);
        }
      } catch {
        return DEFAULT_SCHEME_ID;
      }
    },
    save(id) {
      const clean = resolveSchemeId(id);
      try {
        win?.localStorage?.setItem(storageKey, JSON.stringify({ id: clean }));
      } catch {
        /* storage unavailable */
      }
      try {
        win?.dispatchEvent?.(new win.CustomEvent(SCHEME_EVENT_NAME, { detail: { id: clean } }));
      } catch {
        /* non-DOM test environment */
      }
      return clean;
    },
  };
}
