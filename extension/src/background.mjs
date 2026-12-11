/**
 * Anagnosis MV3 Background Service Worker (`extension/src/background.mjs`).
 *
 * - Retroactively injects `content.css` + `content.js` into open http/https tabs on install
 *   so 2-second hold works immediately without reloading tabs.
 * - Registers the "Read with Anagnosis" right-click context menu.
 * - Handles the `Alt+Shift+R` keyboard command and on-demand injection from the toolbar popup.
 */

const CONTEXT_MENU_ID = "anagnosis-read-context";

function isInjectableUrl(url) {
  return typeof url === "string" && /^(?:https?|file):\/\//i.test(url);
}

async function injectIntoTab(tabId) {
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
  } catch {
    /* ignore restricted pages */
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return true;
  } catch {
    return false;
  }
}

async function ensureInjectedAndSend(tabId, message) {
  if (typeof tabId !== "number") return { ok: false, error: "no-tab" };
  try {
    const resp = await chrome.tabs.sendMessage(tabId, message);
    if (resp) return resp;
  } catch {
    /* tab did not have content script yet */
  }

  const injected = await injectIntoTab(tabId);
  if (!injected) return { ok: false, error: "cannot-inject" };

  await new Promise((r) => setTimeout(r, 90));
  try {
    const resp = await chrome.tabs.sendMessage(tabId, message);
    return resp || { ok: false, error: "no-response" };
  } catch {
    return { ok: false, error: "send-failed" };
  }
}

function registerContextMenu() {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: "Read with Anagnosis",
        contexts: ["selection", "page"],
      });
    });
  } catch {
    /* ignore */
  }
}

async function injectOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number" && isInjectableUrl(tab.url)) {
        void injectIntoTab(tab.id);
      }
    }
  } catch {
    /* ignore */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
  void injectOpenTabs();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || typeof tab?.id !== "number") return;
  void ensureInjectedAndSend(tab.id, {
    type: "anagnosis:readNow",
    selectionText: info.selectionText || "",
  });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "read-with-anagnosis") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (typeof tab?.id !== "number") return;
  if (!isInjectableUrl(tab.url)) {
    await chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") });
    return;
  }
  await ensureInjectedAndSend(tab.id, { type: "anagnosis:readNow" });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "anagnosis:injectAndRead" && typeof msg.tabId === "number") {
    void ensureInjectedAndSend(msg.tabId, {
      type: "anagnosis:readNow",
      selectionText: msg.selectionText || "",
    }).then((resp) => sendResponse(resp));
    return true;
  }
  return false;
});
