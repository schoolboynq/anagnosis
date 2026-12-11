import {
  ALL_COLOUR_SCHEMES,
  DEFAULT_SCHEME_ID,
  applySchemeToDocument,
  gradientOf,
  resolveSchemeId,
} from "../../src/shared/speed-reader/colour-schemes.mjs";
import {
  DEFAULT_SPEED_READER_SETTINGS,
  sanitizeSpeedReaderSettings,
} from "../../src/shared/speed-reader/rsvp-core.mjs";

const ENABLED_KEY = "anagnosisEnabled";
const DISABLED_HOSTS_KEY = "anagnosisDisabledHosts";
const SETTINGS_KEY = "anagnosisSettings";
const SCHEME_KEY = "anagnosisScheme";

const chkGlobal = document.getElementById("chk-global");
const chkSitePause = document.getElementById("chk-site-pause");
const lblSite = document.getElementById("lbl-site");
const btnReadNow = document.getElementById("btn-read-now");
const btnScratchpad = document.getElementById("btn-scratchpad");
const extPill = document.getElementById("ext-pill");
const extStatus = document.getElementById("ext-status");
const rngWpm = document.getElementById("rng-wpm");
const btnMode1w = document.getElementById("btn-mode-1w");
const btnMode2w = document.getElementById("btn-mode-2w");
const selScheme = document.getElementById("sel-scheme");
const themeSwatch = document.getElementById("ext-theme-swatch");
const presetBtns = Array.from(document.querySelectorAll(".ext-chip[data-wpm]"));

let activeTabId = null;
let activeTabUrl = "";
let activeHost = "";
let currentSettings = sanitizeSpeedReaderSettings(DEFAULT_SPEED_READER_SETTINGS);

function showStatus(msg) {
  if (!extStatus) return;
  extStatus.textContent = msg;
  extStatus.hidden = !msg;
}

function renderSettingsUi() {
  if (extPill) extPill.textContent = `${currentSettings.wpm} wpm · ${currentSettings.mode}`;
  if (rngWpm) rngWpm.value = String(currentSettings.wpm);
  if (btnMode1w) btnMode1w.setAttribute("aria-pressed", String(currentSettings.mode === "1w"));
  if (btnMode2w) btnMode2w.setAttribute("aria-pressed", String(currentSettings.mode === "2w"));
  for (const b of presetBtns) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.wpm) === currentSettings.wpm));
  }
}

function saveSettingsPatch(patch) {
  currentSettings = sanitizeSpeedReaderSettings({ ...currentSettings, ...patch });
  renderSettingsUi();
  chrome.storage.local.set({ [SETTINGS_KEY]: currentSettings });
}

function applyThemeUi(schemeId, { persist = false } = {}) {
  const clean = resolveSchemeId(schemeId);
  applySchemeToDocument(document, clean);
  if (selScheme) selScheme.value = clean;
  if (themeSwatch) themeSwatch.style.background = gradientOf(clean);
  if (persist) chrome.storage.local.set({ [SCHEME_KEY]: clean });
}

async function init() {
  if (selScheme) {
    selScheme.textContent = "";
    for (const s of ALL_COLOUR_SCHEMES) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      selScheme.append(opt);
    }
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  activeTabUrl = tab?.url || "";
  try {
    activeHost = activeTabUrl ? new URL(activeTabUrl).hostname : "";
  } catch {
    activeHost = "";
  }

  const isWebTab = /^(?:https?|file):\/\//i.test(activeTabUrl);
  if (lblSite && activeHost && isWebTab) {
    lblSite.textContent = `Pause on ${activeHost}`;
  } else if (chkSitePause) {
    chkSitePause.disabled = true;
    if (lblSite) lblSite.textContent = "Pause on this site (browser page)";
  }

  const stored = await chrome.storage.local.get([
    ENABLED_KEY,
    DISABLED_HOSTS_KEY,
    SETTINGS_KEY,
    SCHEME_KEY,
  ]);
  const enabled = stored?.[ENABLED_KEY] !== false;
  const disabledHosts = Array.isArray(stored?.[DISABLED_HOSTS_KEY]) ? stored[DISABLED_HOSTS_KEY] : [];
  currentSettings = sanitizeSpeedReaderSettings(stored?.[SETTINGS_KEY] || DEFAULT_SPEED_READER_SETTINGS);
  const schemeId = resolveSchemeId(stored?.[SCHEME_KEY] || DEFAULT_SCHEME_ID);

  if (chkGlobal) chkGlobal.checked = enabled;
  if (chkSitePause && activeHost && isWebTab) chkSitePause.checked = disabledHosts.includes(activeHost);
  renderSettingsUi();
  applyThemeUi(schemeId, { persist: false });

  rngWpm?.addEventListener("input", () => {
    saveSettingsPatch({ wpm: Number(rngWpm.value) });
  });

  for (const b of presetBtns) {
    b.addEventListener("click", () => {
      saveSettingsPatch({ wpm: Number(b.dataset.wpm) });
    });
  }

  btnMode1w?.addEventListener("click", () => saveSettingsPatch({ mode: "1w" }));
  btnMode2w?.addEventListener("click", () => saveSettingsPatch({ mode: "2w" }));

  selScheme?.addEventListener("change", () => {
    applyThemeUi(selScheme.value, { persist: true });
  });

  chkGlobal?.addEventListener("change", () => {
    chrome.storage.local.set({ [ENABLED_KEY]: Boolean(chkGlobal.checked) });
  });

  chkSitePause?.addEventListener("change", async () => {
    if (!activeHost) return;
    const cur = await chrome.storage.local.get([DISABLED_HOSTS_KEY]);
    const list = new Set(Array.isArray(cur?.[DISABLED_HOSTS_KEY]) ? cur[DISABLED_HOSTS_KEY] : []);
    if (chkSitePause.checked) list.add(activeHost);
    else list.delete(activeHost);
    await chrome.storage.local.set({ [DISABLED_HOSTS_KEY]: Array.from(list) });
  });

  btnReadNow?.addEventListener("click", async () => {
    if (activeTabId === null || !isWebTab) {
      showStatus("This browser page restricts extensions — opening Scratchpad Reader instead.");
      await chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") });
      window.close();
      return;
    }
    try {
      const resp = await chrome.runtime.sendMessage({
        type: "anagnosis:injectAndRead",
        tabId: activeTabId,
      });
      if (resp?.ok) {
        window.close();
      } else {
        showStatus("No readable text found on this tab — try highlighting text first or open Scratchpad Reader.");
      }
    } catch {
      showStatus("Could not attach to this tab — try Scratchpad Reader.");
    }
  });

  btnScratchpad?.addEventListener("click", async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") });
    window.close();
  });
}

void init();
