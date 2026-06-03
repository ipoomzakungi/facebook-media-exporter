const closeButton = document.querySelector("#closeButton");
const startButton = document.querySelector("#startButton");
const statusText = document.querySelector("#statusText");
const postsCountInput = document.querySelector("#postsCount");
const configureWebhook = document.querySelector("#configureWebhook");
const testVideoButton = document.querySelector("#testVideoButton");
const targetTabId = Number(new URLSearchParams(location.search).get("tabId"));

const appVersion = "1.2.1";
const downloadFolder = "My Tool";

closeButton.addEventListener("click", () => {
  window.close();
});

document.querySelectorAll('input[name="fetchMode"]').forEach((input) => {
  input.addEventListener("change", () => {
    postsCountInput.disabled = document.querySelector('input[name="fetchMode"]:checked').value !== "posts";
  });
});

configureWebhook.addEventListener("click", async (event) => {
  event.preventDefault();

  const currentUrl = localStorage.getItem("webhookUrl") || "";
  const webhookUrl = prompt("Webhook URL to receive exported JSON:", currentUrl);

  if (!webhookUrl) {
    localStorage.removeItem("webhookUrl");
    setStatus("Webhook cleared.");
    return;
  }

  try {
    const parsed = new URL(webhookUrl);
    const originPattern = `${parsed.origin}/*`;
    const granted = await chrome.permissions.request({ origins: [originPattern] });

    if (!granted) {
      setStatus("Webhook permission was not granted.");
      return;
    }

    localStorage.setItem("webhookUrl", webhookUrl);
    setStatus("Webhook configured.");
  } catch (error) {
    setStatus("Webhook URL is not valid.");
  }
});

testVideoButton.addEventListener("click", async () => {
  const options = collectOptions();

  if (!Number.isInteger(targetTabId) || targetTabId < 0) {
    setStatus("Open the extension from the Facebook page first.");
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runFolderName = `video-test-${timestamp}`;
  const exportFolder = `${downloadFolder}/${runFolderName}`;
  const exportContext = await createExportContext(options, exportFolder, runFolderName);

  setBusy(true, "Testing first video...");

  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      files: ["content-extractor.js"],
      world: "MAIN"
    });

    const [response] = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => window.__postsExporterDemo.debugFirstVideo(),
      world: "MAIN"
    });

    const report = response?.result || {
      status: "failed",
      reason: "No debug result returned."
    };

    if (report.bestCandidate?.downloadUrl) {
      const extension = getExtensionFromUrl(report.bestCandidate.downloadUrl, report.bestCandidate.type);
      const label = sanitizeFilename(report.bestCandidate.label || report.bestCandidate.kind || report.bestCandidate.type || "video");
      const filename = `${exportFolder}/first-video-${label}${extension}`;

      try {
        report.download = {
          status: "completed",
          filename,
          ...(await downloadRemoteFile(report.bestCandidate.downloadUrl, filename, exportContext))
        };
      } catch (error) {
        report.download = {
          status: "failed",
          filename,
          reason: error.message || "Download failed."
        };
      }
    } else {
      report.download = {
        status: "skipped",
        reason: "No direct video/audio media URL was exposed. Background WebP/poster images were intentionally ignored."
      };
    }

    await downloadText(`${exportFolder}/video-test-report.json`, JSON.stringify(report, null, 2), "application/json", exportContext);

    setStatus(report.download.status === "completed"
      ? `Video test saved: ${report.download.filename}`
      : `Video test complete: ${report.download.reason}`);
  } catch (error) {
    console.error(error);
    setStatus(error.message || "Video test failed.");
  } finally {
    setBusy(false);
  }
});

startButton.addEventListener("click", async () => {
  const options = collectOptions();

  if (!Number.isInteger(targetTabId) || targetTabId < 0) {
    setStatus("Open the extension from the page you want to extract.");
    return;
  }

  if (!options.genHtml && !options.saveJson && !options.useWebhook && !options.includeAttachments) {
    setStatus("Choose JSON, HTML, or Webhook output before starting.");
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runFolderName = `posts-export-${timestamp}`;
  const exportFolder = `${downloadFolder}/${runFolderName}`;
  const exportContext = await createExportContext(options, exportFolder, runFolderName);
  const networkCaptureSince = Date.now() - 5 * 60 * 1000;
  let payload = null;

  setBusy(true, options.fetchMode === "all" ? "Extracting posts while scrolling..." : "Extracting loaded posts...");

  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      files: ["content-extractor.js"],
      world: "MAIN"
    });

    const [response] = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: (extractOptions) => window.__postsExporterDemo.extract(extractOptions),
      args: [options],
      world: "MAIN"
    });

    payload = response?.result || {
      meta: {
        sourceUrl: "",
        sourceTitle: "",
        extractedAt: new Date().toISOString(),
        totalPosts: 0,
        note: "No extraction result returned from the Facebook tab."
      },
      debugLog: {
        extractorReturnedResult: false
      },
      posts: []
    };
    payload.meta = payload.meta || {};
    payload.meta.menuVersion = appVersion;
    await addBrowserNetworkMediaAttachments(payload, targetTabId, networkCaptureSince);

    const hasPosts = Boolean(payload?.posts?.length);
    const hasCapturedMedia = Boolean(payload?.unmatchedPageMediaAttachments?.length);

    if (!hasPosts && !hasCapturedMedia) {
      await downloadDebugLog(payload, options, exportFolder, exportContext, {
        stage: "no-posts"
      });
      setStatus("No posts found. Saved debug-log.json for analysis.");
      return;
    }

    if (!hasPosts && hasCapturedMedia) {
      payload.posts = [];
      payload.meta.note = [
        payload.meta.note,
        "No post cards were detected, but browser-level media requests were captured and exported."
      ].filter(Boolean).join(" ");
    }

    if (options.translateContent) {
      payload.meta.translationNote = "Translation is an integration point. Connect a translation API before using this in production.";
    }

    if (options.includeAttachments) {
      await downloadAttachments(payload, exportFolder, exportContext, options);
      await downloadMergeHelpers(payload, exportFolder, exportContext);
    }

    await downloadDebugLog(payload, options, exportFolder, exportContext, {
      stage: "completed"
    });
    await downloadBrowserNetworkReport(payload, exportFolder, exportContext);
    await downloadYtDlpUrls(payload, exportFolder, exportContext);

    if (options.saveJson) {
      await downloadText(`${exportFolder}/posts.json`, JSON.stringify(payload, null, 2), "application/json", exportContext);
    } else {
      await downloadText(`${exportFolder}/export-summary.json`, JSON.stringify(buildExportSummary(payload), null, 2), "application/json", exportContext);
    }

    if (options.genHtml) {
      await downloadText(`${exportFolder}/posts.html`, buildHtml(payload, options), "text/html", exportContext);
    }

    if (options.useWebhook) {
      await sendWebhook(payload);
    }

    const attachmentSummary = payload.meta.attachmentDownloads
      ? ` Downloaded ${payload.meta.attachmentDownloads.completed}/${payload.meta.attachmentDownloads.requested} attachments.`
      : "";
    const translationSummary = options.translateContent ? " Translation needs an API integration." : "";

    const fetchSummary = payload.meta.stopReason ? ` Stop: ${payload.meta.stopReason}.` : "";

    setStatus(`Extracted ${payload.posts.length} posts.${attachmentSummary}${fetchSummary}${translationSummary}`);
  } catch (error) {
    console.error(error);
    try {
      await downloadDebugLog(payload, options, exportFolder, exportContext, {
        stage: "error",
        error: serializeError(error)
      });
    } catch (logError) {
      console.warn("Could not save debug log", logError);
    }
    setStatus(error.message || "Extraction failed.");
  } finally {
    setBusy(false);
  }
});

function collectOptions() {
  return {
    genHtml: document.querySelector("#genHtml").checked,
    saveJson: document.querySelector("#saveJson").checked,
    pureHtml: document.querySelector("#pureHtml").checked,
    includeComments: document.querySelector("#includeComments").checked,
    includeAttachments: document.querySelector("#includeAttachments").checked,
    mediaMode: document.querySelector('input[name="mediaMode"]:checked')?.value || "audio",
    audioOnly: (document.querySelector('input[name="mediaMode"]:checked')?.value || "audio") === "audio",
    primeVideos: document.querySelector("#primeVideos").checked,
    useFolderPicker: document.querySelector("#useFolderPicker").checked,
    translateContent: document.querySelector("#translateContent").checked,
    useWebhook: document.querySelector("#useWebhook").checked,
    fetchMode: document.querySelector('input[name="fetchMode"]:checked').value,
    postsCount: Number(postsCountInput.value || 25),
    requestDelayMs: Math.max(0, Number(document.querySelector("#requestDelay").value || 0)) * 1000
  };
}

function buildExportSummary(payload) {
  return {
    meta: payload.meta,
    unmatchedPageMediaAttachments: (payload.unmatchedPageMediaAttachments || []).map((attachment, index) => ({
      index: index + 1,
      type: attachment.type,
      kind: attachment.kind,
      label: attachment.label,
      matchedBy: attachment.matchedBy,
      download: attachment.download
    })),
    posts: payload.posts.map((post, index) => ({
      index: index + 1,
      author: post.author,
      permalink: post.permalink,
      videoSignal: Boolean(post.mediaHints?.hasVideoSignal),
      attachmentCount: post.attachments?.length || 0,
      attachments: (post.attachments || []).map((attachment) => ({
        type: attachment.type,
        kind: attachment.kind,
        label: attachment.label,
        matchedBy: attachment.matchedBy,
        url: attachment.type === "link" ? attachment.url : undefined,
        text: attachment.type === "link" ? attachment.text : undefined,
        download: attachment.download
      }))
    }))
  };
}

async function downloadYtDlpUrls(payload, exportFolder, exportContext) {
  const rows = collectYtDlpUrlRows(payload);
  const text = buildYtDlpUrlList(rows, "Candidate URLs for yt-dlp.", "yt-dlp-urls.txt");

  if (!rows.length) {
    return;
  }

  await downloadText(`${exportFolder}/yt-dlp-urls.txt`, text, "text/plain", exportContext);

  const videoRows = rows.filter((row) => isLikelyYtDlpVideoUrl(row.url));

  if (videoRows.length) {
    await downloadText(
      `${exportFolder}/yt-dlp-video-urls.txt`,
      buildYtDlpUrlList(videoRows, "Likely video URLs for yt-dlp.", "yt-dlp-video-urls.txt"),
      "text/plain",
      exportContext
    );
  }
}

function collectYtDlpUrlRows(payload) {
  const rows = [];
  const seen = new Set();

  function addUrl(url, label) {
    const cleanUrl = normalizeYtDlpUrl(url);

    if (!cleanUrl || seen.has(cleanUrl)) {
      return;
    }

    seen.add(cleanUrl);
    rows.push({
      label,
      url: cleanUrl
    });
  }

  function addVideoId(videoId, label) {
    if (!/^\d{5,}$/.test(String(videoId || ""))) {
      return;
    }

    addUrl(`https://www.facebook.com/reel/${videoId}`, label);
  }

  (payload?.posts || []).forEach((post, index) => {
    const postLabel = `post ${index + 1}${post.author ? ` - ${post.author}` : ""}`;
    addUrl(post.permalink, postLabel);
    collectVideoUrlsFromUrl(post.permalink).forEach((url) => addUrl(url, `${postLabel} video id`));

    (post.attachments || []).forEach((attachment) => {
      if (attachment.type === "link") {
        addUrl(attachment.url, `${postLabel} ${attachment.kind || "link"}`);
        collectVideoUrlsFromUrl(attachment.url).forEach((url) => addUrl(url, `${postLabel} linked video id`));
      }

      addVideoId(attachment.videoId, `${postLabel} detected video id`);
    });
  });

  (payload?.unmatchedPageMediaAttachments || []).forEach((attachment, index) => {
    addVideoId(attachment.videoId, `unmatched page media ${index + 1}`);
  });

  return rows;
}

function buildYtDlpUrlList(rows, title, filename) {
  return [
    `# ${title}`,
    "# Example:",
    `# python -m yt_dlp --cookies "C:\\Users\\Pnw\\Downloads\\cookies.txt" -o "C:\\Users\\Pnw\\Downloads\\yt-dlp-test\\%(title).80s [%(id)s].%(ext)s" -a "${filename}"`,
    "# Lines starting with # are ignored by yt-dlp.",
    "",
    ...rows.flatMap((row) => [`# ${row.label}`, row.url])
  ].join("\n");
}

function isLikelyYtDlpVideoUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, "");

    if (/youtube\.com|youtu\.be/i.test(host)) {
      return true;
    }

    if (!/facebook\.com$/i.test(host)) {
      return false;
    }

    return /\/reel\/|\/watch\/|\/videos\/|\/share\/v\//i.test(parsed.pathname) || parsed.searchParams.has("v");
  } catch {
    return false;
  }
}

function normalizeYtDlpUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) {
    return "";
  }

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^web\./i, "www.");

    if (!/(^|\.)facebook\.com$/i.test(host) && !/(^|\.)youtube\.com$/i.test(host) && !/^youtu\.be$/i.test(host)) {
      return "";
    }

    parsed.hostname = host;

    for (const key of [...parsed.searchParams.keys()]) {
      if (!["v", "story_fbid", "id"].includes(key)) {
        parsed.searchParams.delete(key);
      }
    }

    parsed.hash = "";
    return parsed.href;
  } catch {
    return "";
  }
}

function collectVideoUrlsFromUrl(url) {
  const videoIds = new Set();
  const text = String(url || "");
  const patterns = [
    /\/reel\/(\d{5,})/i,
    /\/watch\/?\?[^#]*[?&]v=(\d{5,})/i,
    /\/videos\/(\d{5,})/i,
    /[?&]v=(\d{5,})/i
  ];

  patterns.forEach((pattern) => {
    const match = text.match(pattern);

    if (match) {
      videoIds.add(match[1]);
    }
  });

  return [...videoIds].map((videoId) => `https://www.facebook.com/reel/${videoId}`);
}

async function addBrowserNetworkMediaAttachments(payload, tabId, since) {
  const entries = await getBrowserNetworkMediaEntries(tabId, since);
  const attachments = buildBrowserNetworkMediaAttachments(entries);
  const requestSummaries = entries.map(summarizeBrowserNetworkEntry);

  payload.meta = payload.meta || {};
  payload.meta.browserNetworkMediaRequests = entries.length;
  payload.meta.browserNetworkMediaAttachments = attachments.length;
  payload.debugLog = payload.debugLog || {};
  payload.debugLog.browserNetworkMediaRequests = requestSummaries;

  if (!attachments.length) {
    return;
  }

  const existingUrls = new Set([
    ...(payload.unmatchedPageMediaAttachments || []).map((attachment) => attachment.downloadUrl || attachment.url),
    ...(payload.posts || []).flatMap((post) => post.attachments || []).map((attachment) => attachment.downloadUrl || attachment.url)
  ].filter(Boolean));

  const additions = attachments.filter((attachment) => !existingUrls.has(attachment.downloadUrl || attachment.url));

  payload.unmatchedPageMediaAttachments = [
    ...(payload.unmatchedPageMediaAttachments || []),
    ...additions
  ];
}

async function downloadBrowserNetworkReport(payload, exportFolder, exportContext) {
  const rows = payload?.debugLog?.browserNetworkMediaRequests || [];

  if (!rows.length) {
    return;
  }

  await downloadText(
    `${exportFolder}/browser-network-media.json`,
    JSON.stringify(rows, null, 2),
    "application/json",
    exportContext
  );
  await downloadText(
    `${exportFolder}/browser-network-media.csv`,
    buildBrowserNetworkCsv(rows),
    "text/csv",
    exportContext
  );
}

function buildBrowserNetworkCsv(rows) {
  const columns = [
    "capturedAt",
    "type",
    "method",
    "mediaType",
    "vencodeTag",
    "videoId",
    "assetId",
    "durationSeconds",
    "bitrate",
    "hasByteRange",
    "byteStart",
    "byteEnd",
    "rangeBytes",
    "host",
    "path",
    "urlPreview"
  ];

  return [
    columns.join(","),
    ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(","))
  ].join("\n");
}

function csvCell(value) {
  const text = String(value ?? "");

  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

function summarizeBrowserNetworkEntry(entry) {
  const url = entry.url || "";
  const fullUrl = removeByteRangeParams(url);
  const meta = inferMediaMetadataFromUrl(fullUrl);
  const range = getByteRange(url);

  let parsed = null;

  try {
    parsed = new URL(fullUrl);
  } catch {
    parsed = null;
  }

  return {
    capturedAt: entry.capturedAt,
    capturedAtIso: new Date(entry.capturedAt).toISOString(),
    method: entry.method,
    type: entry.type,
    tabId: entry.tabId,
    mediaType: meta.type || (isAudioLikeUrl(fullUrl) ? "audio" : "unknown"),
    vencodeTag: meta.vencodeTag || "",
    videoId: meta.videoId || "",
    assetId: meta.assetId || "",
    durationSeconds: meta.durationSeconds || "",
    bitrate: meta.bitrate || "",
    progressive: Boolean(meta.progressive),
    hasByteRange: range.hasByteRange,
    byteStart: range.byteStart,
    byteEnd: range.byteEnd,
    rangeBytes: range.rangeBytes,
    host: parsed?.hostname || "",
    path: parsed?.pathname || "",
    queryKeys: parsed ? [...parsed.searchParams.keys()] : [],
    urlPreview: redactUrlForLog(url),
    fullUrlPreview: redactUrlForLog(fullUrl)
  };
}

function getBrowserNetworkMediaEntries(tabId, since) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({
      type: "get-browser-network-media",
      tabId,
      since
    }, (response) => {
      if (chrome.runtime.lastError) {
        resolve([]);
        return;
      }

      resolve(response?.entries || []);
    });
  });
}

function buildBrowserNetworkMediaAttachments(entries) {
  const groups = new Map();

  for (const entry of entries) {
    const fullUrl = removeByteRangeParams(entry.url);
    const meta = inferMediaMetadataFromUrl(fullUrl);
    const type = meta.type || (isAudioLikeUrl(fullUrl) ? "audio" : "video");
    const attachment = {
      type,
      kind: hasByteRangeParams(entry.url)
        ? type === "audio" ? "browser-network-full-audio-url" : "browser-network-full-video-url"
        : "browser-network-media-url",
      label: meta.label || (type === "audio" ? "audio" : "network-media"),
      source: "chrome.webRequest",
      matchedBy: "browser-network-capture",
      url: fullUrl,
      downloadUrl: fullUrl,
      videoId: meta.videoId || "",
      assetId: meta.assetId || "",
      needsMerge: type === "video" && !meta.progressive,
      note: "Captured by the extension background webRequest listener while the Facebook tab loaded media."
    };
    const key = meta.assetId ? `asset:${meta.assetId}:${type}` : meta.videoId ? `video:${meta.videoId}:${type}` : `${type}:${fullUrl}`;
    const current = groups.get(key);

    if (!current || scoreBrowserNetworkAttachment(attachment) > scoreBrowserNetworkAttachment(current)) {
      groups.set(key, attachment);
    }
  }

  return [...groups.values()].filter((attachment) => {
    if (!/\.(mp4|m4a|m4v)(?:[?#]|$)/i.test(attachment.downloadUrl || "")) {
      return false;
    }

    return true;
  });
}

function scoreBrowserNetworkAttachment(attachment) {
  let score = 0;

  if (attachment.kind === "browser-network-full-audio-url") {
    score += 100;
  }

  if (attachment.type === "audio") {
    score += 40;
  }

  if (!attachment.needsMerge) {
    score += 20;
  }

  if (attachment.label) {
    score += 5;
  }

  return score;
}

function inferMediaMetadataFromUrl(url) {
  try {
    const parsed = new URL(url);
    const efg = parsed.searchParams.get("efg");
    const metadata = {
      label: "",
      type: "",
      videoId: "",
      assetId: "",
      progressive: false,
      vencodeTag: "",
      durationSeconds: "",
      bitrate: ""
    };

    if (efg) {
      const decoded = JSON.parse(atob(decodeURIComponent(efg).replace(/-/g, "+").replace(/_/g, "/")));
      const tag = String(decoded.vencode_tag || decoded.xpv_asset_id || "");

      metadata.vencodeTag = String(decoded.vencode_tag || "");
      metadata.videoId = decoded.video_id ? String(decoded.video_id) : "";
      metadata.assetId = decoded.xpv_asset_id ? String(decoded.xpv_asset_id) : "";
      metadata.durationSeconds = decoded.duration_s || "";
      metadata.bitrate = decoded.bitrate || "";
      metadata.progressive = /xpv_progressive|progressive/i.test(tag);

      if (/audio|heaac/i.test(tag)) {
        metadata.type = "audio";
        metadata.label = "audio";
      } else if (/video|dash|progressive|h264|vp9/i.test(tag)) {
        metadata.type = "video";
      }

      const quality = tag.match(/(?:_|\.)(1080p|720p|540p|480p|360p|sd|hd)(?:_|\.|$)/i);

      if (quality) {
        metadata.label = quality[1].toUpperCase();
      }
    }

    return metadata;
  } catch {
    return {
      label: "",
      type: "",
      videoId: "",
      assetId: "",
      progressive: false,
      vencodeTag: "",
      durationSeconds: "",
      bitrate: ""
    };
  }
}

function removeByteRangeParams(url) {
  try {
    const parsed = new URL(url);

    parsed.searchParams.delete("bytestart");
    parsed.searchParams.delete("byteend");
    return parsed.href;
  } catch {
    return url;
  }
}

function hasByteRangeParams(url) {
  try {
    const parsed = new URL(url);

    return parsed.searchParams.has("bytestart") || parsed.searchParams.has("byteend");
  } catch {
    return /[?&]byte(?:start|end)=/i.test(String(url || ""));
  }
}

function getByteRange(url) {
  try {
    const parsed = new URL(url);
    const byteStart = parsed.searchParams.get("bytestart") || "";
    const byteEnd = parsed.searchParams.get("byteend") || "";
    const rangeBytes = byteStart && byteEnd ? Number(byteEnd) - Number(byteStart) + 1 : "";

    return {
      hasByteRange: Boolean(byteStart || byteEnd),
      byteStart,
      byteEnd,
      rangeBytes: Number.isFinite(rangeBytes) ? rangeBytes : ""
    };
  } catch {
    return {
      hasByteRange: /[?&]byte(?:start|end)=/i.test(String(url || "")),
      byteStart: "",
      byteEnd: "",
      rangeBytes: ""
    };
  }
}

function isAudioLikeUrl(url) {
  return /audio|m4a|heaac/i.test(String(url || ""));
}

function redactUrlForLog(url) {
  try {
    const parsed = new URL(url);
    const searchParams = [...parsed.searchParams.keys()];

    parsed.search = searchParams.length ? `?${searchParams.length}_query_params` : "";
    return parsed.href;
  } catch {
    return "";
  }
}

async function downloadDebugLog(payload, options, exportFolder, exportContext, extra = {}) {
  const debugLog = buildDebugLog(payload, options, extra);

  await downloadText(`${exportFolder}/debug-log.json`, JSON.stringify(debugLog, null, 2), "application/json", exportContext);
}

function buildDebugLog(payload, options, extra = {}) {
  const posts = payload?.posts || [];
  const attachmentRows = posts.flatMap((post, postIndex) => {
    return (post.attachments || []).map((attachment, attachmentIndex) => ({
      postIndex: postIndex + 1,
      attachmentIndex: attachmentIndex + 1,
      type: attachment.type || "",
      kind: attachment.kind || "",
      label: attachment.label || "",
      matchedBy: attachment.matchedBy || "",
      url: attachment.type === "link" ? attachment.url : "",
      text: attachment.type === "link" ? attachment.text || "" : "",
      skipDownload: Boolean(attachment.skipDownload),
      posterOnly: Boolean(attachment.posterOnly),
      needsMerge: Boolean(attachment.needsMerge),
      download: attachment.download || null
    }));
  });
  const unmatchedRows = (payload?.unmatchedPageMediaAttachments || []).map((attachment, index) => ({
    mediaIndex: index + 1,
    type: attachment.type || "",
    kind: attachment.kind || "",
    label: attachment.label || "",
    matchedBy: attachment.matchedBy || "",
    skipDownload: Boolean(attachment.skipDownload),
    posterOnly: Boolean(attachment.posterOnly),
    needsMerge: Boolean(attachment.needsMerge),
    download: attachment.download || null
  }));

  return {
    generatedAt: new Date().toISOString(),
    appVersion,
    stage: extra.stage || "",
    error: extra.error || null,
    options: {
      fetchMode: options.fetchMode,
      postsCount: options.postsCount,
      includeAttachments: Boolean(options.includeAttachments),
      audioOnly: Boolean(options.audioOnly),
      mediaMode: options.mediaMode || "audio",
      includeComments: Boolean(options.includeComments),
      primeVideos: Boolean(options.primeVideos),
      genHtml: Boolean(options.genHtml),
      saveJson: Boolean(options.saveJson),
      useFolderPicker: Boolean(options.useFolderPicker),
      requestDelayMs: options.requestDelayMs
    },
    meta: payload?.meta || null,
    extractionDebug: payload?.debugLog || null,
    attachmentRows,
    unmatchedPageMediaRows: unmatchedRows,
    posts: posts.map((post, index) => ({
      index: index + 1,
      id: post.id,
      author: post.author,
      permalink: post.permalink,
      textPreview: String(post.text || "").slice(0, 320),
      mediaHints: post.mediaHints || null,
      attachmentCount: post.attachments?.length || 0,
      contentLinks: (post.attachments || [])
        .filter((attachment) => attachment.type === "link")
        .map((attachment) => ({
          kind: attachment.kind || "",
          url: attachment.url || "",
          text: attachment.text || ""
        }))
    }))
  };
}

function serializeError(error) {
  return {
    name: error?.name || "",
    message: error?.message || String(error || ""),
    stack: error?.stack || ""
  };
}

function setBusy(isBusy, message) {
  startButton.disabled = isBusy;
  testVideoButton.disabled = isBusy;
  startButton.textContent = isBusy ? "Working" : "Start";

  if (message) {
    setStatus(message);
  }
}

function setStatus(message) {
  statusText.textContent = message;
}

async function createExportContext(options, exportFolder, runFolderName) {
  if (!options.useFolderPicker || !window.showDirectoryPicker) {
    return null;
  }

  try {
    setStatus("Choose an export folder...");
    const pickedHandle = await pickWritableDirectory();
    const exportHandle = await createNestedDirectory(pickedHandle, [runFolderName]);

    return {
      exportFolder,
      exportHandle,
      mode: "file-system-access"
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      setStatus("Folder selection cancelled. Falling back to browser Downloads.");
      return null;
    }

    console.warn(error);
    setStatus("Direct folder save is unavailable. Falling back to browser Downloads.");
    return null;
  }
}

async function pickWritableDirectory() {
  try {
    return await showDirectoryPicker({ mode: "readwrite", startIn: "downloads" });
  } catch (error) {
    if (error?.name === "TypeError") {
      return showDirectoryPicker({ mode: "readwrite" });
    }

    throw error;
  }
}

async function downloadText(filename, text, mimeType, exportContext) {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });

  if (exportContext) {
    await writeBlobToExport(exportContext, filename, blob);
    return;
  }

  const objectUrl = URL.createObjectURL(blob);

  try {
    await chrome.downloads.download({
      url: objectUrl,
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    });
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  }
}

async function downloadAttachments(payload, exportFolder, exportContext, options) {
  const { jobs, skipped } = collectAttachmentJobs(payload, exportFolder, options);
  const summary = {
    requested: jobs.length,
    completed: 0,
    failed: 0,
    skipped
  };

  payload.meta.attachmentDownloads = summary;

  if (!jobs.length) {
    setStatus(options.audioOnly ? "No downloadable audio attachments were found." : "No downloadable media attachments were found.");
    return;
  }

  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    setStatus(`Downloading attachment ${index + 1}/${jobs.length}...`);

    try {
      const downloadResult = await downloadRemoteFile(job.url, job.filename, exportContext);
      job.attachment.download = {
        status: "completed",
        ...downloadResult,
        filename: job.filename
      };
      summary.completed += 1;
    } catch (error) {
      job.attachment.download = {
        status: "failed",
        reason: error.message || "Download failed.",
        filename: job.filename
      };
      summary.failed += 1;
    }
  }
}

async function downloadMergeHelpers(payload, exportFolder, exportContext) {
  const pairs = buildMergePairs(payload);

  payload.meta.mergePairs = pairs.length;

  if (!pairs.length) {
    return;
  }

  await downloadText(`${exportFolder}/media-pairs.json`, JSON.stringify(pairs, null, 2), "application/json", exportContext);
  await downloadText(`${exportFolder}/merge-media.ps1`, buildMergeScript(pairs), "text/plain", exportContext);
}

function buildMergePairs(payload) {
  const media = collectDownloadedMedia(payload);
  const groups = new Map();

  for (const item of media) {
    const key = item.assetId ? `asset:${item.assetId}` : item.videoId ? `video:${item.videoId}` : "";

    if (!key) {
      continue;
    }

    const group = groups.get(key) || {
      key,
      assetId: item.assetId || "",
      videoId: item.videoId || "",
      audio: [],
      video: []
    };

    group[item.type].push(item);
    groups.set(key, group);
  }

  return [...groups.values()]
    .filter((group) => group.audio.length && group.video.length)
    .map((group, index) => {
      const audio = chooseBestMergeItem(group.audio);
      const video = chooseBestMergeItem(group.video);
      const outputFile = `merged/video-${sanitizeFilename(group.videoId || group.assetId || index + 1)}.mp4`;

      return {
        index: index + 1,
        assetId: group.assetId,
        videoId: group.videoId,
        videoFile: video.relativePath,
        audioFile: audio.relativePath,
        outputFile,
        ffmpeg: `ffmpeg -y -i "${toWindowsRelativePath(video.relativePath)}" -i "${toWindowsRelativePath(audio.relativePath)}" -c copy "${toWindowsRelativePath(outputFile)}"`
      };
    });
}

function collectDownloadedMedia(payload) {
  const attachments = [
    ...(payload.unmatchedPageMediaAttachments || []),
    ...(payload.posts || []).flatMap((post) => post.attachments || [])
  ];

  return attachments
    .filter((attachment) => ["audio", "video"].includes(attachment.type))
    .filter((attachment) => attachment.download?.status === "completed" && attachment.download.filename)
    .map((attachment) => ({
      type: attachment.type,
      label: attachment.label || "",
      kind: attachment.kind || "",
      assetId: attachment.assetId || "",
      videoId: attachment.videoId || "",
      relativePath: getExportRelativePath(attachment.download.filename)
    }));
}

function chooseBestMergeItem(items) {
  return [...items].sort((a, b) => scoreMergeItem(b) - scoreMergeItem(a))[0];
}

function scoreMergeItem(item) {
  let score = 0;

  if (/1080/i.test(item.label)) {
    score += 40;
  }

  if (/720/i.test(item.label)) {
    score += 30;
  }

  if (/540|480/i.test(item.label)) {
    score += 20;
  }

  if (item.type === "audio") {
    score += 10;
  }

  return score;
}

function buildMergeScript(pairs) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "New-Item -ItemType Directory -Force -Path '.\\merged' | Out-Null",
    "",
    ...pairs.flatMap((pair) => [
      `# ${pair.index}. videoId=${pair.videoId || "-"} assetId=${pair.assetId || "-"}`,
      pair.ffmpeg
    ]),
    ""
  ].join("\r\n");
}

function getExportRelativePath(filename) {
  const parts = String(filename || "").split("/").filter(Boolean);

  if (parts.length >= 2 && parts[parts.length - 2] === "attachments") {
    return `attachments/${parts[parts.length - 1]}`;
  }

  return parts.slice(-2).join("/") || filename;
}

function toWindowsRelativePath(path) {
  return `.\\${String(path || "").replace(/\//g, "\\")}`;
}

function collectAttachmentJobs(payload, exportFolder, options) {
  const jobs = [];
  let skipped = 0;

  payload.posts.forEach((post, postIndex) => {
    post.attachments?.forEach((attachment, attachmentIndex) => {
      const url = attachment.downloadUrl || attachment.url;
      const reason = getAttachmentSkipReason(attachment, url, options);

      if (reason) {
        attachment.download = {
          status: "skipped",
          reason
        };
        skipped += 1;
        return;
      }

      const extension = getExtensionFromUrl(url, attachment.type);
      const label = sanitizeFilename(attachment.kind || attachment.type || "attachment");
      const filename = `${exportFolder}/attachments/post-${padNumber(postIndex + 1)}-${padNumber(attachmentIndex + 1)}-${label}${extension}`;

      jobs.push({
        attachment,
        filename,
        url
      });
    });
  });

  payload.unmatchedPageMediaAttachments?.forEach((attachment, mediaIndex) => {
    const url = attachment.downloadUrl || attachment.url;
    const reason = getAttachmentSkipReason(attachment, url, options);

    if (reason) {
      attachment.download = {
        status: "skipped",
        reason
      };
      skipped += 1;
      return;
    }

    const extension = getExtensionFromUrl(url, attachment.type);
    const label = sanitizeFilename(attachment.label || attachment.kind || attachment.type || "page-media");
    const filename = `${exportFolder}/attachments/page-media-${padNumber(mediaIndex + 1)}-${label}${extension}`;

    jobs.push({
      attachment,
      filename,
      url
    });
  });

  return { jobs, skipped };
}

function getAttachmentSkipReason(attachment, url, options = {}) {
  if (!["image", "video", "audio"].includes(attachment.type)) {
    return "Only image, direct video, and exposed audio attachments are downloaded automatically.";
  }

  if (options.audioOnly && attachment.type !== "audio") {
    return "Audio-only mode skipped non-audio media.";
  }

  if (attachment.skipDownload) {
    return "Poster/preview image detected. Skipped so it is not mistaken for the video file.";
  }

  if (attachment.kind === "background-image" && /\.webp(?:[?#]|$)/i.test(url)) {
    return "Background WebP preview skipped. It is commonly a thumbnail, not the original attachment.";
  }

  if (!url) {
    return "No downloadable URL was found.";
  }

  if (url.startsWith("blob:")) {
    return "Blob video URLs are page-local streams and cannot be downloaded from the extension menu.";
  }

  if (url.startsWith("data:")) {
    return "Inline data URLs are skipped.";
  }

  if (!/^https?:\/\//i.test(url)) {
    return "Only http and https URLs can be downloaded automatically.";
  }

  if (/\.(kf)(?:[?#]|$)/i.test(url)) {
    return "Facebook cache/fragment media URL skipped. It is not a normal progressive MP4/M4A download.";
  }

  if (attachment.type === "video" && attachment.posterOnly) {
    return "Only a video poster was visible; no direct video URL was available.";
  }

  return "";
}

async function downloadRemoteFile(url, filename, exportContext) {
  if (exportContext) {
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store"
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      await writeBlobToExport(exportContext, filename, await response.blob());

      return {
        method: "file-system-access"
      };
    } catch (error) {
      console.warn("Direct folder save failed; falling back to chrome.downloads", error);
    }
  }

  const downloadId = await chrome.downloads.download({
    url,
    filename,
    saveAs: false,
    conflictAction: "uniquify"
  });

  await waitForDownload(downloadId);
  return {
    method: exportContext ? "chrome-downloads-fallback" : "chrome-downloads",
    downloadId
  };
}

async function createNestedDirectory(rootHandle, parts) {
  let currentHandle = rootHandle;

  for (const part of parts.map(sanitizePathPart).filter(Boolean)) {
    currentHandle = await currentHandle.getDirectoryHandle(part, { create: true });
  }

  return currentHandle;
}

async function writeBlobToExport(exportContext, filename, blob) {
  const relativePath = filename.startsWith(`${exportContext.exportFolder}/`)
    ? filename.slice(exportContext.exportFolder.length + 1)
    : filename;
  const pathParts = relativePath.split("/").filter(Boolean);
  const fileName = sanitizePathPart(pathParts.pop() || "file.bin");
  const directoryHandle = await createNestedDirectory(exportContext.exportHandle, pathParts);
  const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();

  await writable.write(blob);
  await writable.close();
}

function sanitizePathPart(value) {
  return String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .trim()
    .slice(0, 120) || "file";
}

function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      reject(new Error("Download timed out."));
    }, 120000);

    function listener(delta) {
      if (delta.id !== downloadId || !delta.state?.current) {
        return;
      }

      if (delta.state.current === "complete") {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        resolve();
      }

      if (delta.state.current === "interrupted") {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error(delta.error?.current || "Download was interrupted."));
      }
    }

    chrome.downloads.onChanged.addListener(listener);
  });
}

function getExtensionFromUrl(url, type) {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);

    if (match) {
      return `.${match[1].toLowerCase()}`;
    }
  } catch {
    // Fall through to type defaults.
  }

  if (type === "video") {
    return ".mp4";
  }

  if (type === "audio") {
    return ".m4a";
  }

  return ".jpg";
}

function sanitizeFilename(value) {
  return String(value || "attachment")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "attachment";
}

function padNumber(value) {
  return String(value).padStart(3, "0");
}

async function sendWebhook(payload) {
  const webhookUrl = localStorage.getItem("webhookUrl");

  if (!webhookUrl) {
    throw new Error("Webhook is checked but no URL is configured.");
  }

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error(`Webhook failed with HTTP ${response.status}.`);
  }
}

function buildHtml(payload, options) {
  const style = options.pureHtml
    ? ""
    : `<style>
body { margin: 32px; color: #202124; font-family: Arial, Helvetica, sans-serif; }
h1 { font-size: 22px; margin: 0 0 8px; }
.meta { color: #5f6368; font-size: 13px; margin-bottom: 24px; }
article { border-top: 1px solid #dadce0; padding: 18px 0; }
h2 { font-size: 16px; margin: 0 0 8px; }
.text { white-space: pre-wrap; line-height: 1.45; }
.small { color: #5f6368; font-size: 12px; }
img { display: block; max-width: 520px; max-height: 420px; margin: 10px 0; object-fit: contain; }
a { color: #0b63f6; }
</style>`;

  const posts = payload.posts.map((post, index) => {
    const attachments = post.attachments?.length
      ? `<h3>Attachments</h3>${post.attachments.map(renderAttachment).join("")}`
      : "";

    const comments = post.comments?.length
      ? `<h3>Comments</h3><ul>${post.comments.map((comment) => `<li>${escapeHtml(comment.text)}</li>`).join("")}</ul>`
      : "";

    return `<article>
<h2>${index + 1}. ${escapeHtml(post.author || "Unknown author")}</h2>
<p class="small">${escapeHtml(post.timestampText || "")} ${post.permalink ? `<a href="${escapeAttribute(post.permalink)}">Open post</a>` : ""}</p>
<div class="text">${escapeHtml(post.text || "")}</div>
${attachments}
${comments}
</article>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Posts export</title>
${style}
</head>
<body>
<h1>Posts export</h1>
<p class="meta">Exported ${payload.posts.length} posts from ${escapeHtml(payload.meta.sourceUrl)} at ${escapeHtml(payload.meta.extractedAt)}.</p>
${posts}
</body>
</html>`;
}

function renderAttachment(attachment) {
  const displayUrl = getAttachmentDisplayUrl(attachment);

  if (attachment.type === "image") {
    return `<figure>
<img src="${escapeAttribute(displayUrl)}" alt="${escapeAttribute(attachment.alt || "")}">
${renderDownloadStatus(attachment)}
</figure>`;
  }

  return `<p><a href="${escapeAttribute(displayUrl)}">${escapeHtml(attachment.type)} attachment</a>${renderDownloadStatus(attachment)}</p>`;
}

function getAttachmentDisplayUrl(attachment) {
  if (attachment.download?.status === "completed" && attachment.download.filename) {
    const parts = attachment.download.filename.split("/");
    return parts.slice(-2).join("/");
  }

  return attachment.url;
}

function renderDownloadStatus(attachment) {
  if (!attachment.download) {
    return "";
  }

  if (attachment.download.status === "completed") {
    const mergeNote = attachment.needsMerge ? " This is a separate audio/video stream and may need merging." : "";
    return `<span class="small"> Saved as ${escapeHtml(attachment.download.filename)}.${escapeHtml(mergeNote)}</span>`;
  }

  return `<span class="small"> ${escapeHtml(attachment.download.status)}: ${escapeHtml(attachment.download.reason || "")}</span>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}
