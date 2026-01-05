const DEFAULT_SETTINGS = {
  enabled: true,
  autoAnalyze: true,
  backendBaseUrl: "http://localhost:8080"
};

const sessionMap = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  await chrome.storage.local.set({ ...DEFAULT_SETTINGS, ...existing });
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "TRIGGER_ANALYZE" }).catch(() => {
    // Content script might not be injected on restricted pages.
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "GET_SETTINGS": {
        const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
        sendResponse({ ...DEFAULT_SETTINGS, ...stored });
        break;
      }
      case "SET_SETTING": {
        const { key, value } = message;
        await chrome.storage.local.set({ [key]: value });
        sendResponse({ ok: true });
        break;
      }
      case "REGISTER_SESSION": {
        const tabId = message.tabId ?? sender.tab?.id ?? "unknown";
        const url = message.url;
        const sessionKey = `${tabId}|${url}`;
        let sessionId = sessionMap.get(sessionKey);
        if (!sessionId) {
          sessionId = crypto.randomUUID();
          sessionMap.set(sessionKey, sessionId);
        }
        sendResponse({ sessionId });
        break;
      }
      case "RESET_SESSION": {
        const tabId = message.tabId ?? sender.tab?.id ?? "unknown";
        const url = message.url;
        const sessionKey = `${tabId}|${url}`;
        const sessionId = crypto.randomUUID();
        sessionMap.set(sessionKey, sessionId);
        sendResponse({ sessionId });
        break;
      }
      default:
        sendResponse({ ok: false, error: "UNKNOWN_MESSAGE" });
    }
  })();
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const key of sessionMap.keys()) {
    if (key.startsWith(`${tabId}|`)) {
      sessionMap.delete(key);
    }
  }
});
