const ENABLED_KEY = "anagnosisEnabled";
const DISABLED_HOSTS_KEY = "anagnosisDisabledHosts";
const SETTINGS_KEY = "anagnosisSettings";

const chkGlobal = document.getElementById("chk-global");
const chkSitePause = document.getElementById("chk-site-pause");
const lblSite = document.getElementById("lbl-site");
const btnReadNow = document.getElementById("btn-read-now");
const extPill = document.getElementById("ext-pill");
const extStatus = document.getElementById("ext-status");

let activeTabId = null;
let activeHost = "";

function showStatus(msg) {
  if (!extStatus) return;
  extStatus.textContent = msg;
  extStatus.hidden = !msg;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  try {
    activeHost = tab?.url ? new URL(tab.url).hostname : "";
  } catch {
    activeHost = "";
  }

  if (lblSite && activeHost) {
    lblSite.textContent = `Pause on ${activeHost}`;
  } else if (chkSitePause) {
    chkSitePause.disabled = true;
  }

  const stored = await chrome.storage.local.get([ENABLED_KEY, DISABLED_HOSTS_KEY, SETTINGS_KEY]);
  const enabled = stored?.[ENABLED_KEY] !== false;
  const disabledHosts = Array.isArray(stored?.[DISABLED_HOSTS_KEY]) ? stored[DISABLED_HOSTS_KEY] : [];
  const cfg = stored?.[SETTINGS_KEY] || { wpm: 300, mode: "1w" };

  if (chkGlobal) chkGlobal.checked = enabled;
  if (chkSitePause && activeHost) chkSitePause.checked = disabledHosts.includes(activeHost);
  if (extPill) extPill.textContent = `${cfg.wpm || 300} wpm · ${cfg.mode || "1w"}`;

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
    if (activeTabId === null) return;
    try {
      const resp = await chrome.tabs.sendMessage(activeTabId, { type: "anagnosis:readNow" });
      if (resp?.ok) {
        window.close();
      } else {
        showStatus("No readable prose found on this page.");
      }
    } catch {
      showStatus("Reload this tab once or open a standard web page.");
    }
  });
}

void init();
