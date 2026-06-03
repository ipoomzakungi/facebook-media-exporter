const mediaRequestsByTab = new Map();
const maxEntriesPerTab = 1200;
const maxEntryAgeMs = 30 * 60 * 1000;

function openMenu(tabId) {
  const safeTabId = Number.isInteger(tabId) ? tabId : "";

  chrome.windows.create({
    url: chrome.runtime.getURL(`menu.html?tabId=${safeTabId}`),
    type: "popup",
    width: 930,
    height: 590,
    focused: true
  });
}

chrome.action.onClicked.addListener((tab) => {
  openMenu(tab?.id);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "open-posts-exporter-menu") {
    openMenu(sender.tab?.id);
    return false;
  }

  if (message?.type === "get-browser-network-media") {
    pruneOldMediaRequests();
    const tabId = Number(message.tabId);
    const since = Number(message.since || 0);
    const entries = (mediaRequestsByTab.get(tabId) || [])
      .filter((entry) => !since || entry.capturedAt >= since);

    sendResponse({ entries });
    return false;
  }

  return false;
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0 || !isMediaRequestUrl(details.url)) {
      return;
    }

    const entry = {
      capturedAt: Date.now(),
      requestId: details.requestId,
      tabId: details.tabId,
      method: details.method,
      type: details.type,
      url: details.url
    };
    const entries = mediaRequestsByTab.get(details.tabId) || [];

    entries.push(entry);

    while (entries.length > maxEntriesPerTab) {
      entries.shift();
    }

    mediaRequestsByTab.set(details.tabId, entries);
  },
  {
    urls: [
      "https://*.fbcdn.net/*",
      "https://*.facebook.com/*",
      "https://*.fbsbx.com/*"
    ]
  }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  mediaRequestsByTab.delete(tabId);
});

function isMediaRequestUrl(url) {
  return /fbcdn\.net|fbsbx\.com|facebook\.com/i.test(url)
    && (/\/o1\/v\/|\/m1\/v\/|\/video\/|\/videos\/|dash|playback|\.m3u8/i.test(url)
      || /\.(mp4|m4a|m4v|kf)(?:[?#]|$)/i.test(url));
}

function pruneOldMediaRequests() {
  const cutoff = Date.now() - maxEntryAgeMs;

  for (const [tabId, entries] of mediaRequestsByTab) {
    const freshEntries = entries.filter((entry) => entry.capturedAt >= cutoff);

    if (freshEntries.length) {
      mediaRequestsByTab.set(tabId, freshEntries);
    } else {
      mediaRequestsByTab.delete(tabId);
    }
  }
}
