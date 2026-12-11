import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALL_COLOUR_SCHEMES,
  DEFAULT_SCHEME_ID,
  computeSchemePalette,
  contrast,
  hueGap,
  rgbDistance,
} from "../src/shared/speed-reader/colour-schemes.mjs";
import {
  applyWheelSpeedDelta,
  buildRsvpUnits,
  createWheelSpeedAccumulator,
  findTokenIndexAtOffset,
  resolveWheelSector,
  tokenizeRsvpText,
} from "../src/shared/speed-reader/rsvp-core.mjs";
import { mountPopupHost } from "../packaging/speed-reader-win/popup-app.mjs";
import { buildArArchive, buildUstarTar } from "../scripts/package-speed-reader-linux.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("rsvp-core tokenizes prose, sentinels, and condenses technical tokens", () => {
  const sample = [
    "Review commit c38f460c2453b1d8299c528a77b10fbbb5da6d22 before shipping.",
    "",
    "```ts",
    "const x = 42;",
    "```",
    "",
    "| Key | Value |",
    "| --- | --- |",
    "| Mode | 1w |",
    "",
    "Done reading.",
  ].join("\n");

  const tokens = tokenizeRsvpText(sample);
  const sha = tokens.find((t) => t.tokenTag === "HASH");
  assert.ok(sha, "full git SHA should be tagged HASH");
  assert.ok(sha.display.includes("…"), "SHA should condense on stage");
  assert.equal(sha.whisper, "c38f460c2453b1d8299c528a77b10fbbb5da6d22");

  const sentinels = tokens.filter((t) => t.kind === "sentinel");
  assert.equal(sentinels.length, 2, "expected 1 code sentinel and 1 table sentinel");
  assert.equal(sentinels[0].sentinelKind, "code");
  assert.equal(sentinels[1].sentinelKind, "table");

  const unitsPause = buildRsvpUnits(tokens, { mode: "1w", codeHandling: "pause" });
  const unitsSkip = buildRsvpUnits(tokens, { mode: "1w", codeHandling: "skip" });
  assert.equal(unitsPause.length - unitsSkip.length, 2);

  const off = sample.indexOf("shipping");
  const idx = findTokenIndexAtOffset(tokens, off);
  assert.equal(tokens[idx].display, "shipping.");
});

test("4-way wheel sectors and sticky scroll-wheel WPM tuning", () => {
  assert.equal(resolveWheelSector(0, 0), "center");
  assert.equal(resolveWheelSector(0, -50), "up");
  assert.equal(resolveWheelSector(0, 50), "down");
  assert.equal(resolveWheelSector(-50, 0), "left");
  assert.equal(resolveWheelSector(50, 0), "right");

  const acc = createWheelSpeedAccumulator({ minWpm: 100, maxWpm: 1000 });
  const faster = applyWheelSpeedDelta(acc, { deltaY: -120, deltaX: 0, deltaMode: 0, shiftKey: false }, 300);
  assert.equal(faster.wpm, 325);
  const fine = applyWheelSpeedDelta(acc, { deltaY: 120, deltaX: 0, deltaMode: 0, shiftKey: true }, 325);
  assert.equal(fine.wpm, 315);
});

test("all 21 colour schemes meet WCAG AA+ contrast and reading-vs-scrub separation", () => {
  assert.equal(ALL_COLOUR_SCHEMES.length, 21);
  const def = computeSchemePalette(DEFAULT_SCHEME_ID);
  assert.equal(def.readAccent, "#a4dfc0");
  assert.equal(def.controlAccent, "#dcc68e");

  for (const entry of ALL_COLOUR_SCHEMES) {
    const p = computeSchemePalette(entry.id);
    assert.ok(contrast(p.ink, p.cardBg) >= 10, `${entry.id}: ink contrast >= 10:1`);
    assert.ok(contrast(p.readAccent, p.cardBg) >= 5.2, `${entry.id}: readAccent contrast >= 5.2:1`);
    assert.ok(contrast(p.controlAccent, p.cardBg) >= 5.2, `${entry.id}: controlAccent contrast >= 5.2:1`);
    assert.ok(hueGap(p.readAccent, p.controlAccent) >= 45, `${entry.id}: hueGap >= 45deg`);
    assert.ok(rgbDistance(p.readAccent, p.controlAccent) >= 60, `${entry.id}: rgbDistance >= 60`);
  }
});

test("popup host bridge drives global 4-way wheel, sticky WPM, controls drawer, and theme sync", () => {
  class MockTarget {
    constructor() { this._l = new Map(); }
    addEventListener(t, fn) { if (!this._l.has(t)) this._l.set(t, new Set()); this._l.get(t).add(fn); }
    removeEventListener(t, fn) { this._l.get(t)?.delete(fn); }
    dispatchEvent(ev) {
      ev.target = ev.target ?? this;
      ev.preventDefault = ev.preventDefault ?? (() => {});
      ev.stopPropagation = ev.stopPropagation ?? (() => {});
      ev.stopImmediatePropagation = ev.stopImmediatePropagation ?? (() => {});
      for (const fn of Array.from(this._l.get(ev.type) || [])) fn(ev);
      return true;
    }
  }
  class MockNode extends MockTarget {
    constructor(nodeType, tagName, text = "") {
      super();
      this.nodeType = nodeType;
      this.tagName = tagName;
      this._text = text;
      this._className = "";
      this.childNodes = [];
      this.parentNode = null;
      this.parentElement = null;
      this.dataset = {};
      this.attributes = new Map();
      this.hidden = false;
      this.style = { setProperty: () => {}, removeProperty: () => {}, maxHeight: "", background: "" };
      this.classList = {
        _set: new Set(),
        add(...xs) { xs.forEach((x) => this._set.add(x)); },
        remove(...xs) { xs.forEach((x) => this._set.delete(x)); },
        contains(x) { return this._set.has(x); },
      };
    }
    set className(v) {
      this._className = String(v ?? "");
      this.classList._set.clear();
      this._className.split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    }
    get className() { return this._className; }
    get nodeValue() { return this.nodeType === 3 ? this._text : null; }
    get textContent() { return this.nodeType === 3 ? this._text : this.childNodes.map((c) => c.textContent).join(""); }
    set textContent(v) {
      if (this.nodeType === 3) { this._text = String(v ?? ""); return; }
      this.childNodes = [];
      if (v) this.append(new MockNode(3, "#text", String(v)));
    }
    get isConnected() { return true; }
    append(...kids) {
      for (const k of kids) {
        const n = typeof k === "string" ? new MockNode(3, "#text", k) : k;
        n.parentNode = this;
        n.parentElement = this.nodeType === 1 ? this : null;
        this.childNodes.push(n);
      }
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === "id") this.id = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    contains(o) { let c = o; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
    closest() { return null; }
    focus() {}
    getBoundingClientRect() {
      const open = this.childNodes.some((c) => c.classList?.contains("hl-rsvp-drawer") && !c.hidden);
      return { left: 0, top: 0, width: 520, height: open ? 380 : 150, bottom: open ? 380 : 150, right: 520 };
    }
    get offsetHeight() { return this.getBoundingClientRect().height; }
    querySelector(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (cls && c.classList?.contains(cls)) return c;
          const r = walk(c);
          if (r) return r;
        }
        return null;
      };
      return walk(this);
    }
  }
  class MockDoc extends MockNode {
    constructor() {
      super(9, "#document");
      this.documentElement = new MockNode(1, "HTML");
      this.head = new MockNode(1, "HEAD");
      this.body = new MockNode(1, "BODY");
      this.documentElement.append(this.head, this.body);
      this.surface = new MockNode(1, "DIV");
      this.surface.id = "sr-popup-surface";
      this.body.append(this.surface);
    }
    getElementById(id) { return id === "sr-popup-surface" ? this.surface : null; }
    createElement(tag) { return new MockNode(1, tag.toUpperCase()); }
    createTextNode(t) { return new MockNode(3, "#text", t); }
    createTreeWalker(rootEl) {
      const list = [];
      const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) list.push(c); else walk(c); } };
      walk(rootEl);
      let i = -1;
      return { nextNode() { i += 1; return list[i] ?? null; } };
    }
    querySelector(sel) { return sel === "dialog:modal" ? null : this.body.querySelector(sel); }
  }

  const posted = [];
  const store = new Map();
  const doc = new MockDoc();
  const win = new MockTarget();
  win.innerWidth = 520;
  win.innerHeight = 150;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.performance = performance;
  win.Element = MockNode;
  win.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  win.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  globalThis.window = win;
  globalThis.PointerEvent = class { constructor(type, init = {}) { Object.assign(this, { type }, init); } };
  globalThis.WheelEvent = class { constructor(type, init = {}) { Object.assign(this, { type }, init); } };
  globalThis.KeyboardEvent = class { constructor(type, init = {}) { Object.assign(this, { type }, init); } };
  win.chrome = { webview: { postMessage: (m) => posted.push(m), addEventListener: () => {} } };

  const host = mountPopupHost({ doc, win });
  const text = "Anagnosis reads long agent output using rapid speed presentation cleanly.";
  host.handleHostMessage({
    type: "open",
    text,
    charOffset: text.indexOf("speed"),
    speaker: "VS Code",
    autoHold: true,
    latched: false,
    holdScreenX: 600,
    holdScreenY: 400,
    monitorTop: 0,
    monitorBottom: 1080,
  });

  assert.equal(host.getState().currentUnit.display, "speed");
  // Pushing UP + releasing must NOT lock anymore (pauses instead)
  host.handleHostMessage({ type: "globalPointerMove", screenX: 600, screenY: 340 });
  host.handleHostMessage({ type: "globalPointerUp", screenX: 600, screenY: 340, canceled: false });
  assert.equal(host.getState().latched, false);
  assert.equal(host.getState().state, "paused");

  // Re-open engaged and lock via right-click
  host.handleHostMessage({
    type: "open",
    text,
    charOffset: text.indexOf("speed"),
    speaker: "VS Code",
    autoHold: true,
    latched: false,
    holdScreenX: 600,
    holdScreenY: 400,
    monitorTop: 0,
    monitorBottom: 1080,
  });
  host.handleHostMessage({ type: "globalRightClickLock" });
  assert.equal(host.getState().latched, true);
  assert.equal(host.getState().state, "reading");

  host.handleHostMessage({ type: "globalWheel", deltaY: -120, deltaX: 0, shiftKey: false });
  assert.equal(host.getState().settings.wpm, 325);

  host.applyScheme("kyoto-dusk");
  assert.ok(posted.some((m) => m.type === "theme" && m.schemeId === "kyoto-dusk"));

  host.handleHostMessage({ type: "dismiss" });
  assert.equal(host.getState().open, false);
});

test("Windows global hooks lock on right-click and block mouse-move text highlighting", () => {
  const hookSrc = readFileSync(resolve(root, "packaging/speed-reader-win/GlobalInputHooks.cs"), "utf8");
  assert.ok(hookSrc.includes("EngagedRightClickLock"));
  assert.ok(hookSrc.includes("WM_RBUTTONUP"));
  assert.ok(hookSrc.includes("WM_CANCELMODE"));
  assert.ok(hookSrc.includes("_swallowNextLButtonUp"));
  assert.ok(hookSrc.includes("_swallowNextRButtonUp"));
  const compSrc = readFileSync(resolve(root, "src/shared/speed-reader/speed-reader-component.mjs"), "utf8");
  assert.ok(compSrc.includes("selectionchange"));
  assert.ok(compSrc.includes("onBlockMouseMoveSelection"));
  assert.ok(compSrc.includes("lockHandsFree"));
});

test("extension manifest declares standalone MV3 background, commands, and resources", () => {
  const manifestPath = resolve(root, "extension/manifest.json");
  assert.ok(existsSync(manifestPath));
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.service_worker, "background.js");
  assert.ok(manifest.permissions.includes("scripting"));
  assert.ok(manifest.permissions.includes("contextMenus"));
  assert.ok(manifest.commands?.["read-with-anagnosis"]);
});

test("Windows installer exposes Chrome/Edge extension install option and CLI flags", () => {
  const setupSrc = readFileSync(resolve(root, "packaging/speed-reader-win/SpeedReaderSetup.cs"), "utf8");
  assert.ok(setupSrc.includes("Also install the Chrome / Edge browser extension"));
  assert.ok(setupSrc.includes("chrome://extensions"));
  assert.ok(setupSrc.includes("edge://extensions"));
  assert.ok(setupSrc.includes("--install-extension"));
  assert.ok(setupSrc.includes("--no-extension"));
});

test("Linux release packager writes valid USTAR tar and Debian ar headers", () => {
  const tarBuf = buildUstarTar([
    { name: "anagnosis-test/bin/anagnosis", mode: 0o755, typeflag: "0", data: Buffer.from("#!/usr/bin/env python3\n") },
  ]);
  assert.equal(tarBuf.length % 512, 0);
  assert.equal(tarBuf.subarray(257, 263).toString("ascii"), "ustar\0");
  assert.equal(tarBuf.subarray(0, 28).toString("ascii"), "anagnosis-test/bin/anagnosis");

  const arBuf = buildArArchive([
    { name: "debian-binary", data: Buffer.from("2.0\n", "ascii"), mode: "100644" },
    { name: "odd", data: Buffer.from("abc", "ascii"), mode: "100644" },
  ]);
  assert.equal(arBuf.subarray(0, 8).toString("ascii"), "!<arch>\n");
  assert.equal(arBuf.subarray(8, 24).toString("ascii"), "debian-binary   ");
  assert.equal(arBuf.subarray(66, 68).toString("ascii"), "`\n");
  assert.equal(arBuf.length % 2, 0);

  const linuxPy = readFileSync(resolve(root, "packaging/speed-reader-linux/anagnosis.py"), "utf8");
  assert.ok(linuxPy.includes("script-message-received::anagnosis"));
  assert.ok(linuxPy.includes("--self-test"));
  assert.ok(linuxPy.includes("decide-policy"));
  const popupSrc = readFileSync(resolve(root, "packaging/speed-reader-win/popup-app.mjs"), "utf8");
  assert.ok(popupSrc.includes("webkit?.messageHandlers?.anagnosis?.postMessage"));
});
