(() => {
  const extractorVersion = "2.6.0";

  if (window.__postsExporterDemo?.version === extractorVersion) {
    return;
  }

  const postLinkPattern = /\/posts\/|\/permalink\/|story_fbid=|\/photos\/|\/videos\/|\/groups\/[^/]+\/posts\//i;
  const ignoredLinkPattern = /\/(likes|comment|share|reactions|login|help)\b/i;
  const seeMorePattern = /^(see more|ดูเพิ่มเติม|show more)$/i;
  const timestampPattern = /^(\d+\s*(s|sec|m|min|h|hr|d|day|w|wk|mo|y|yr)|yesterday|today|just now|เมื่อวาน|วันนี้)/i;
  const uiNoisePattern = /^(like|reply|comment|share|send|follow|unfollow|ถูกใจ|ตอบกลับ|แสดงความคิดเห็น|แชร์|ส่ง)$/i;
  const videoUrlPattern = /https?:\/\/[^"'<>\\\s]+/g;
  let pageMediaCandidatesCache = null;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cleanText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  }

  function cleanPostText(value, author) {
    let lines = cleanText(value)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !uiNoisePattern.test(line))
      .filter((line) => !seeMorePattern.test(line))
      .filter((line) => !(line.length < 40 && timestampPattern.test(line)));

    if (author) {
      lines = lines.filter((line, index) => !(index === 0 && line === author));
    }

    let text = lines.join("\n").trim();

    if (author && text.startsWith(`${author} `)) {
      text = text.slice(author.length).trim();
    }

    return text
      .replace(/\s+(see more|ดูเพิ่มเติม|show more)\b.*$/i, "")
      .replace(/\s+\d+\s*(s|m|h|d|w|mo|y)\s+(like|reply)\b.*$/i, "")
      .trim();
  }

  function uniqueValues(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function absoluteUrl(url) {
    try {
      return new URL(url, location.href).href;
    } catch {
      return "";
    }
  }

  function unwrapFacebookRedirectUrl(href) {
    try {
      const parsed = new URL(href, location.href);
      const wrappedUrl = parsed.searchParams.get("u");

      if (/\/l\.php$/i.test(parsed.pathname) && wrappedUrl) {
        return new URL(wrappedUrl).href;
      }
    } catch {
      // Fall through to original href.
    }

    return href;
  }

  function classifyContentLink(href) {
    try {
      const parsed = new URL(href);
      const host = parsed.hostname.replace(/^www\./i, "");
      const path = parsed.pathname;

      if (/youtube\.com|youtu\.be/i.test(host)) {
        return "youtube-link";
      }

      if (/facebook\.com|m\.facebook\.com|web\.facebook\.com/i.test(host)) {
        if (/\/reel\/|\/watch\/|\/videos\/|\/share\/v\//i.test(path) || parsed.searchParams.has("v")) {
          return "facebook-video-link";
        }

        if (/\/groups\/[^/]+\/posts\/|\/posts\/|\/permalink\/|story_fbid=/i.test(`${path}?${parsed.searchParams}`)) {
          return "facebook-post-link";
        }

        if (/\/share\/|\/share\//i.test(path)) {
          return "facebook-share-link";
        }

        return "";
      }

      if (/^https?:$/i.test(parsed.protocol)) {
        return "external-link";
      }
    } catch {
      return "";
    }

    return "";
  }

  function shouldKeepContentLink(href) {
    if (!href || ignoredLinkPattern.test(href)) {
      return false;
    }

    return Boolean(classifyContentLink(href));
  }

  function decodeEscapedText(value) {
    return String(value || "")
      .replace(/\\u0025/gi, "%")
      .replace(/\\u0026/gi, "&")
      .replace(/\\u003d/gi, "=")
      .replace(/\\u003f/gi, "?")
      .replace(/\\u002f/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, "\"")
      .replace(/&#34;/g, "\"");
  }

  function normalizeMediaUrl(url) {
    const normalized = decodeEscapedText(url)
      .replace(/\\+"/g, "")
      .replace(/[),.;\]]+$/g, "");

    try {
      return new URL(normalized, location.href).href;
    } catch {
      return "";
    }
  }

  function isVideoLikeUrl(url) {
    const lowerUrl = String(url || "").toLowerCase();

    if (/\.(js|css|webp|jpg|jpeg|png|gif|svg)(?:[?#]|$)/i.test(lowerUrl)) {
      return false;
    }

    return /\.(mp4|m4v|m4a)(?:[?#]|$)/i.test(lowerUrl)
      || /scontent\.[^/]+\.fbcdn\.net\/(?:o1|m1)\/v\//i.test(lowerUrl);
  }

  function inferVideoKind(url, nearbyText) {
    const mediaMeta = inferMediaMetadataFromUrl(url);

    if (mediaMeta.type) {
      return mediaMeta.type;
    }

    if (/audio|m4a|128kbps|heaac/i.test(url) || /"audio"|'audio'|contentType["':\s]+audio/i.test(nearbyText)) {
      return "audio";
    }

    return "video";
  }

  function inferVideoLabel(url, nearbyText, index) {
    const mediaMeta = inferMediaMetadataFromUrl(url);

    if (mediaMeta.label) {
      return mediaMeta.label;
    }

    const labelMatch = nearbyText.match(/(?:FBQualityLabel|quality|label|metadata\.quality)["':\s]+([A-Z0-9_ -]{2,12})/i);

    if (labelMatch) {
      return labelMatch[1].trim();
    }

    if (/hd|quality_hd|HD/.test(nearbyText)) {
      return "HD";
    }

    if (/sd|quality_sd|SD/.test(nearbyText)) {
      return "SD";
    }

    return `candidate-${index + 1}`;
  }

  function inferNearbyVideoId(nearbyText, url) {
    const mediaMeta = inferMediaMetadataFromUrl(url);

    if (mediaMeta.videoId) {
      return mediaMeta.videoId;
    }

    const patterns = [
      /video_id["':\s]+(\d{5,})/i,
      /videoID["':\s]+(\d{5,})/i,
      /videoID=(\d{5,})/i,
      /"id"\s*:\s*"(\d{5,})"/i,
      /\/videos\/(\d{5,})/i,
      /[?&]v=(\d{5,})/i
    ];

    for (const pattern of patterns) {
      const match = nearbyText.match(pattern) || url.match(pattern);

      if (match) {
        return match[1];
      }
    }

    return "";
  }

  function inferMediaMetadataFromUrl(url) {
    try {
      const parsed = new URL(url);
      const metadata = {
        label: "",
        type: "",
        videoId: "",
        assetId: "",
        progressive: false
      };
      const efg = parsed.searchParams.get("efg");

      if (efg) {
        const decoded = JSON.parse(atob(decodeURIComponent(efg).replace(/-/g, "+").replace(/_/g, "/")));
        const tag = String(decoded.vencode_tag || decoded.xpv_asset_id || "");

        metadata.videoId = decoded.video_id ? String(decoded.video_id) : "";
        metadata.assetId = decoded.xpv_asset_id ? String(decoded.xpv_asset_id) : "";
        metadata.progressive = /xpv_progressive|progressive/i.test(tag);

        if (/audio|heaac/i.test(tag)) {
          metadata.type = "audio";
        } else if (/video|dash|progressive|h264|vp9/i.test(tag)) {
          metadata.type = "video";
        }

        const quality = tag.match(/(?:_|\.)(1080p|720p|540p|480p|360p|sd|hd)(?:_|\.|$)/i);

        if (quality) {
          metadata.label = quality[1].toUpperCase();
        } else if (/audio|heaac/i.test(tag)) {
          metadata.label = "audio";
        }
      }

      const tag = parsed.searchParams.get("tag") || "";
      const tagQuality = tag.match(/(?:_|\.)(1080p|720p|540p|480p|360p|sd|hd)(?:_|\.|$)/i);

      if (!metadata.label && tagQuality) {
        metadata.label = tagQuality[1].toUpperCase();
      }

      if (!metadata.type && /audio|heaac/i.test(tag)) {
        metadata.type = "audio";
      }

      const videoId = parsed.search.match(/[?&](?:video_id|videoID|v)=(\d{5,})/i);

      if (!metadata.videoId && videoId) {
        metadata.videoId = videoId[1];
      }

      return metadata;
    } catch {
      return {
        label: "",
        type: "",
        videoId: "",
        assetId: "",
        progressive: false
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

  function collectVideoIds(element) {
    const source = `${element.innerHTML}\n${[...element.querySelectorAll("a[href]")]
      .map((link) => link.href)
      .join("\n")}`;
    const ids = new Set();
    const patterns = [
      /\/videos\/(\d{5,})/gi,
      /[?&]v=(\d{5,})/gi,
      /videoID=(\d{5,})/gi,
      /video_id["':\s]+(\d{5,})/gi,
      /"video_id"\s*:\s*"(\d{5,})"/gi
    ];

    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        ids.add(match[1]);
      }
    }

    return [...ids];
  }

  function isCommentPermalink(href) {
    try {
      const parsed = new URL(href, location.href);

      return parsed.searchParams.has("comment_id")
        || parsed.searchParams.has("reply_comment_id")
        || /[?&](?:comment_id|reply_comment_id)=/i.test(parsed.search);
    } catch {
      return /[?&](?:comment_id|reply_comment_id)=/i.test(String(href || ""));
    }
  }

  function getPostLinks(article) {
    return [...article.querySelectorAll("a[href]")]
      .map((link) => absoluteUrl(link.getAttribute("href")))
      .filter((href) => postLinkPattern.test(href));
  }

  function canonicalPostId(permalink, fallback) {
    try {
      const parsed = new URL(permalink);
      const groupPostMatch = parsed.pathname.match(/\/groups\/([^/]+)\/posts\/([^/]+)/i);
      const postMatch = parsed.pathname.match(/\/posts\/([^/]+)/i);
      const storyId = parsed.searchParams.get("story_fbid");

      if (groupPostMatch) {
        return `${parsed.origin}/groups/${groupPostMatch[1]}/posts/${groupPostMatch[2]}/`;
      }

      if (postMatch) {
        return `${parsed.origin}/posts/${postMatch[1]}/`;
      }

      if (storyId) {
        return `${parsed.origin}/story.php?story_fbid=${storyId}`;
      }
    } catch {
      // Fall through to fallback.
    }

    return fallback || permalink || "";
  }

  function extractBaseUrlCandidates(text) {
    const decodedText = decodeEscapedText(text);
    const candidates = [];
    const baseUrlPattern = /<BaseURL>(.*?)<\/BaseURL>/gi;
    let match;

    while ((match = baseUrlPattern.exec(decodedText))) {
      const url = normalizeMediaUrl(match[1]);

      if (url && isVideoLikeUrl(url)) {
        const nearbyText = decodedText.slice(Math.max(0, match.index - 1000), match.index + 1000);
        candidates.push({
          type: inferVideoKind(url, nearbyText),
          kind: "dash-base-url",
          url,
          downloadUrl: url,
          label: inferVideoLabel(url, nearbyText, candidates.length),
          source: "page-metadata",
          videoId: inferNearbyVideoId(nearbyText, url),
          needsMerge: /contentType["':\s]+(?:video|audio)|AdaptationSet/i.test(nearbyText)
        });
      }
    }

    return candidates;
  }

  function extractDirectVideoCandidates(text) {
    const decodedText = decodeEscapedText(text);
    const candidates = [];
    let match;

    while ((match = videoUrlPattern.exec(decodedText))) {
      const url = normalizeMediaUrl(match[0]);

      if (!url || !isVideoLikeUrl(url)) {
        continue;
      }

      const nearbyText = decodedText.slice(Math.max(0, match.index - 1200), match.index + 1200);
      candidates.push({
        type: inferVideoKind(url, nearbyText),
        kind: "direct-video-url",
        url,
        downloadUrl: url,
        label: inferVideoLabel(url, nearbyText, candidates.length),
        source: "page-metadata",
        videoId: inferNearbyVideoId(nearbyText, url),
        needsMerge: false
      });
    }

    return candidates;
  }

  function getRepresentationMapCandidates(videoIds) {
    const candidates = [];
    const map = window.videoRepresentationMap;

    if (!map || !videoIds.length) {
      return candidates;
    }

    for (const videoId of videoIds) {
      const representation = map[videoId];
      const url = normalizeMediaUrl(representation?.base_url || representation?.BaseURL || representation?.url || representation?.uri || "");

      if (url && isVideoLikeUrl(url)) {
        candidates.push({
          type: "video",
          kind: "representation-map",
          url,
          downloadUrl: url,
          label: representation.FBQualityLabel || representation.quality || "best",
          source: "videoRepresentationMap",
          videoId,
          needsMerge: true
        });
      }
    }

    return candidates;
  }

  function getPageMediaCandidates(options = {}) {
    if (pageMediaCandidatesCache && !options.refresh) {
      return pageMediaCandidatesCache;
    }

    const scriptsText = [...document.scripts]
      .map((script) => script.textContent || "")
      .filter(Boolean)
      .join("\n");
    const bodyMarkers = [...document.querySelectorAll("[data-store], [data-ft], [data-video-id]")]
      .map((element) => `${element.getAttribute("data-store") || ""}\n${element.getAttribute("data-ft") || ""}\n${element.getAttribute("data-video-id") || ""}`)
      .join("\n");
    const seen = new Set();

    pageMediaCandidatesCache = [...extractDirectVideoCandidates(scriptsText), ...extractBaseUrlCandidates(scriptsText), ...extractDirectVideoCandidates(bodyMarkers)]
      .filter((candidate) => {
        const key = `${candidate.type}:${candidate.videoId}:${candidate.url}`;

        if (seen.has(key)) {
          return false;
        }

        seen.add(key);
        return true;
      });

    return pageMediaCandidatesCache;
  }

  function getNetworkMediaCandidates() {
    if (!performance?.getEntriesByType) {
      return [];
    }

    return performance.getEntriesByType("resource")
      .map((entry) => entry.name || "")
      .filter((url) => looksLikeMediaResourceUrl(url) && isVideoLikeUrl(url))
      .map((url) => {
        const fullUrl = hasByteRangeParams(url) ? removeByteRangeParams(url) : url;
        const mediaMeta = inferMediaMetadataFromUrl(fullUrl);
        const isAudio = mediaMeta.type === "audio";

        return {
          type: mediaMeta.type || "video",
          kind: hasByteRangeParams(url)
            ? isAudio ? "network-full-audio-url" : "network-full-video-url"
            : "network-media-url",
          url: fullUrl,
          downloadUrl: fullUrl,
          label: mediaMeta.label || (isAudio ? "audio" : "network-media"),
          source: "performance-resource",
          videoId: mediaMeta.videoId || "",
          assetId: mediaMeta.assetId || "",
          needsMerge: !isAudio && !mediaMeta.progressive
        };
      })
      .filter((candidate) => candidate.downloadUrl && !/\.kf(?:[?#]|$)/i.test(candidate.downloadUrl));
  }

  function scoreMediaCandidate(candidate) {
    let score = 0;

    if (candidate.type === "video") {
      score += 100;
    }

    if (candidate.type === "audio") {
      score += 20;
    }

    if (!candidate.needsMerge) {
      score += 30;
    }

    if (isProgressiveDownloadCandidate(candidate)) {
      score += 25;
    }

    if (/hd|720|1080|source|best/i.test(candidate.label || "")) {
      score += 10;
    }

    if (/sd|360|480/i.test(candidate.label || "")) {
      score += 5;
    }

    if (/\.mp4(?:[?#]|$)/i.test(candidate.downloadUrl || candidate.url || "")) {
      score += 10;
    }

    return score;
  }

  function chooseBestMediaCandidate(candidates) {
    return [...candidates]
      .filter((candidate) => ["video", "audio"].includes(candidate.type))
      .filter((candidate) => candidate.downloadUrl || candidate.url)
      .filter((candidate) => !String(candidate.downloadUrl || candidate.url).startsWith("blob:"))
      .sort((a, b) => scoreMediaCandidate(b) - scoreMediaCandidate(a))[0] || null;
  }

  function isProgressiveDownloadCandidate(candidate) {
    const url = candidate.downloadUrl || candidate.url || "";

    if (!/\.(mp4|m4a|m4v)(?:[?#]|$)/i.test(url) || candidate.needsMerge || String(url).startsWith("blob:")) {
      return false;
    }

    const mediaMeta = inferMediaMetadataFromUrl(url);

    return mediaMeta.progressive || candidate.kind === "network-full-audio-url" || !/[\?&]efg=/i.test(url);
  }

  function candidateKey(candidate) {
    return `${candidate.type}:${candidate.downloadUrl || candidate.url}`;
  }

  function mergePageMediaCandidates(targetMap, candidates) {
    for (const candidate of candidates) {
      const key = candidateKey(candidate);
      const current = targetMap.get(key);

      if (!current || scoreMediaCandidate(candidate) > scoreMediaCandidate(current)) {
        targetMap.set(key, candidate);
      }
    }

    return targetMap;
  }

  function looksLikeMediaResourceUrl(url) {
    return /fbcdn\.net|fbsbx\.com|facebook\.com/i.test(url)
      && /\.(mp4|m4a|m4v|kf)(?:[?#]|$)|\/video\/|\/videos\/|dash|playback|m3u8/i.test(url);
  }

  function summarizeNetworkResource(entry) {
    const url = entry.name || "";
    const mediaMeta = inferMediaMetadataFromUrl(url);

    return {
      initiatorType: entry.initiatorType || "",
      transferSize: Math.round(entry.transferSize || 0),
      encodedBodySize: Math.round(entry.encodedBodySize || 0),
      decodedBodySize: Math.round(entry.decodedBodySize || 0),
      durationMs: Math.round(entry.duration || 0),
      label: mediaMeta.label || "",
      videoId: mediaMeta.videoId || "",
      assetId: mediaMeta.assetId || "",
      progressive: Boolean(mediaMeta.progressive),
      kind: /\.(mp4|m4a|m4v)(?:[?#]|$)/i.test(url) ? "progressive-file"
        : /\.kf(?:[?#]|$)/i.test(url) ? "fragment-cache-file"
          : "media-resource",
      urlPreview: redactUrlForLog(url)
    };
  }

  function getMediaNetworkResources() {
    if (!performance?.getEntriesByType) {
      return [];
    }

    return performance.getEntriesByType("resource")
      .filter((entry) => looksLikeMediaResourceUrl(entry.name || ""))
      .map(summarizeNetworkResource);
  }

  function mergeNetworkResources(targetMap) {
    for (const resource of getMediaNetworkResources()) {
      const key = resource.urlPreview;
      const current = targetMap.get(key);

      if (!current || resource.transferSize > current.transferSize || resource.decodedBodySize > current.decodedBodySize) {
        targetMap.set(key, resource);
      }
    }

    return targetMap;
  }

  function mediaGroupKey(candidate) {
    try {
      const parsed = new URL(candidate.downloadUrl || candidate.url);
      const efg = parsed.searchParams.get("efg");

      if (efg) {
        const decoded = JSON.parse(atob(decodeURIComponent(efg).replace(/-/g, "+").replace(/_/g, "/")));

        if (decoded.xpv_asset_id) {
          return `asset:${decoded.xpv_asset_id}`;
        }
      }

      if (candidate.videoId) {
        return `video-id:${candidate.videoId}`;
      }

      return `path:${parsed.origin}${parsed.pathname}`;
    } catch {
      return candidateKey(candidate);
    }
  }

  function getBestLooseMediaCandidates(limit, sourceCandidates = getPageMediaCandidates()) {
    const groups = new Map();

    for (const candidate of sourceCandidates.filter((item) => ["video", "audio"].includes(item.type))) {
      const key = mediaGroupKey(candidate);
      const current = groups.get(key);

      if (!current || scoreMediaCandidate(candidate) > scoreMediaCandidate(current)) {
        groups.set(key, candidate);
      }
    }

    return [...groups.values()]
      .sort((a, b) => scoreMediaCandidate(b) - scoreMediaCandidate(a))
      .slice(0, limit);
  }

  function attachLoosePageVideoCandidates(posts, sourceCandidates) {
    const usedAttachmentUrls = new Set(posts.flatMap((post) => post.attachments || []).map((attachment) => attachment.downloadUrl || attachment.url));
    const postsWithoutVideo = posts
      .filter((post) => post.mediaHints?.hasVideoSignal)
      .filter((post) => !post.attachments?.some((attachment) => ["video", "audio"].includes(attachment.type)));
    const looseCandidates = getBestLooseMediaCandidates(postsWithoutVideo.length, sourceCandidates);
    const attached = [];

    postsWithoutVideo.forEach((post, index) => {
      const looseCandidate = looseCandidates[index];

      if (!looseCandidate || usedAttachmentUrls.has(looseCandidate.downloadUrl || looseCandidate.url)) {
        return;
      }

      post.attachments = post.attachments || [];
      post.attachments.unshift({
        ...looseCandidate,
        kind: `${looseCandidate.kind || "page-video"}-unmatched`,
        matchedBy: "page-wide-media-fallback",
        note: "Facebook exposed this video/audio URL in page metadata, but the post card did not expose a matching video id."
      });
      usedAttachmentUrls.add(looseCandidate.downloadUrl || looseCandidate.url);
      attached.push({
        postId: post.id,
        author: post.author,
        label: looseCandidate.label || "",
        videoId: looseCandidate.videoId || "",
        urlPreview: redactUrlForLog(looseCandidate.downloadUrl || looseCandidate.url)
      });
    });

    return attached;
  }

  function buildUnmatchedPageMediaAttachments(posts, sourceCandidates, looseVideoAttachments) {
    const usedUrls = new Set([
      ...posts.flatMap((post) => post.attachments || []).map((attachment) => attachment.downloadUrl || attachment.url),
      ...looseVideoAttachments.map((attachment) => attachment.url || attachment.downloadUrl)
    ].filter(Boolean));
    const limit = Math.min(25, Math.max(5, posts.length || 1));

    return getBestLooseMediaCandidates(limit, sourceCandidates.filter(isProgressiveDownloadCandidate))
      .filter((candidate) => !usedUrls.has(candidate.downloadUrl || candidate.url))
      .map((candidate) => ({
        ...candidate,
        kind: `${candidate.kind || "page-video"}-unmatched-page-media`,
        matchedBy: "page-wide-unmatched-media",
        note: "Facebook exposed this video/audio URL in page metadata, but the exporter could not safely match it to a specific post card."
      }));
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

  function summarizeCandidate(candidate) {
    return {
      type: candidate.type,
      kind: candidate.kind || "",
      label: candidate.label || "",
      source: candidate.source || "",
      videoId: candidate.videoId || "",
      needsMerge: Boolean(candidate.needsMerge),
      urlPreview: redactUrlForLog(candidate.downloadUrl || candidate.url),
      downloadUrl: candidate.downloadUrl || candidate.url
    };
  }

  function summarizeCandidateForDebugLog(candidate) {
    const summary = summarizeCandidate(candidate);

    delete summary.downloadUrl;
    return summary;
  }

  function getVideoElementCandidates() {
    return [...document.querySelectorAll("video")]
      .map((video, index) => {
        const directUrl = video.currentSrc || video.src || video.querySelector("source[src]")?.src || "";
        const article = video.closest('[role="article"]') || video.closest('div[data-pagelet*="FeedUnit"]') || document.body;
        const videoIds = collectVideoIds(article);

        return {
          index,
          directUrl,
          poster: video.poster || "",
          articleVideoIds: videoIds,
          articlePermalink: article === document.body ? "" : findPermalink(article),
          rect: (() => {
            const rect = video.getBoundingClientRect();
            return {
              height: Math.round(rect.height),
              width: Math.round(rect.width),
              x: Math.round(rect.x),
              y: Math.round(rect.y)
            };
          })()
        };
      });
  }

  function debugFirstVideo() {
    pageMediaCandidatesCache = null;

    const videoElements = getVideoElementCandidates();
    const firstVideo = videoElements[0] || null;
    const videoIds = uniqueValues(videoElements.flatMap((video) => video.articleVideoIds || []));
    const elementCandidates = videoElements
      .filter((video) => video.directUrl)
      .map((video) => ({
        type: "video",
        kind: "video-element",
        label: `video-element-${video.index + 1}`,
        source: "video-element",
        videoId: video.articleVideoIds?.[0] || "",
        url: video.directUrl,
        downloadUrl: video.directUrl,
        needsMerge: false
      }));
    const metadataCandidates = [
      ...getRepresentationMapCandidates(videoIds),
      ...getPageMediaCandidates().filter((candidate) => !videoIds.length || !candidate.videoId || videoIds.includes(candidate.videoId))
    ];
    const candidates = uniqueValues([...elementCandidates, ...metadataCandidates].map((candidate) => JSON.stringify(summarizeCandidate(candidate))))
      .map((value) => JSON.parse(value));
    const bestCandidate = chooseBestMediaCandidate(candidates);

    return {
      status: bestCandidate ? "candidate-found" : "no-direct-video-candidate",
      sourceUrl: location.href,
      sourceTitle: document.title,
      checkedAt: new Date().toISOString(),
      videoElementCount: videoElements.length,
      firstVideo,
      videoIds,
      pageMediaCandidateCount: getPageMediaCandidates().length,
      candidateCount: candidates.length,
      bestCandidate,
      candidates,
      note: "This debug test ignores background WebP and poster images. It only chooses exposed direct video/audio media URLs."
    };
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);

    return rect.width > 0
      && rect.height > 0
      && style.visibility !== "hidden"
      && style.display !== "none";
  }

  function isInViewport(element) {
    const rect = element.getBoundingClientRect();

    return rect.bottom > 0
      && rect.right > 0
      && rect.top < window.innerHeight
      && rect.left < window.innerWidth;
  }

  async function primeVisibleVideos(primeState, options) {
    const summary = {
      enabled: Boolean(options.primeVideos),
      visibleVideos: 0,
      visiblePlayControls: 0,
      videoPlayAttempts: 0,
      videoPlaySucceeded: 0,
      controlClickAttempts: 0,
      controlClickSucceeded: 0,
      controlClicksDisabled: false,
      errors: []
    };

    if (!options.primeVideos || !options.includeAttachments) {
      return summary;
    }

    const videos = [...document.querySelectorAll("video")]
      .filter(isVisible)
      .filter(isInViewport)
      .slice(0, 8);
    const controls = getVisibleInlinePlayControls()
      .filter((control) => !primeState.controls.has(control))
      .slice(0, 4);

    summary.visibleVideos = videos.length;
    summary.visiblePlayControls = controls.length;

    for (const video of videos) {
      if (primeState.videos.has(video)) {
        continue;
      }

      primeState.videos.add(video);
      summary.videoPlayAttempts += 1;

      try {
        video.scrollIntoView({ block: "center", inline: "nearest" });
        video.muted = true;
        video.playsInline = true;
        await video.play();
        summary.videoPlaySucceeded += 1;
        await sleep(900);
        video.pause();
      } catch (error) {
        summary.errors.push(`video.play: ${error?.name || error?.message || "failed"}`);
      }
    }

    for (const control of controls) {
      primeState.controls.add(control);
      summary.controlClickAttempts += 1;

      try {
        control.scrollIntoView({ block: "center", inline: "nearest" });
        muteVisibleVideos();
        await sleep(80);
        control.click();
        summary.controlClickSucceeded += 1;
        await sleep(1300);
        muteVisibleVideos();
        pauseVisibleVideos();
      } catch (error) {
        summary.errors.push(`control.click: ${error?.name || error?.message || "failed"}`);
      }
    }

    return summary;
  }

  function getVisibleInlinePlayControls() {
    const controls = [...document.querySelectorAll('button, [role="button"], [aria-label]')]
      .filter(isVisible)
      .filter(isInViewport)
      .filter((element) => !element.closest('a[href]'))
      .filter((element) => {
        const label = cleanText(`${element.getAttribute("aria-label") || ""}\n${element.innerText || ""}`);

        if (!/\b(play)\b|เล่น/i.test(label)) {
          return false;
        }

        if (/\b(like|reply|comment|share|send|follow|menu|more|close|next|previous)\b|ถูกใจ|ตอบกลับ|แสดงความคิดเห็น|แชร์|ส่ง|ติดตาม|ปิด/i.test(label)) {
          return false;
        }

        const article = element.closest('[role="article"]') || element.closest('div[data-pagelet*="FeedUnit"]') || element.closest("div");

        return article && articleHasVideoSignal(article);
      });

    return uniqueElements(controls);
  }

  function muteVisibleVideos() {
    [...document.querySelectorAll("video")]
      .filter(isVisible)
      .filter(isInViewport)
      .forEach((video) => {
        video.muted = true;
        video.volume = 0;
        video.playsInline = true;
      });
  }

  function pauseVisibleVideos() {
    [...document.querySelectorAll("video")]
      .filter(isVisible)
      .filter(isInViewport)
      .forEach((video) => {
        try {
          video.pause();
        } catch {
          // Ignore pause failures; the export can continue.
        }
      });
  }

  function uniqueElements(elements) {
    return [...new Set(elements)];
  }

  function getScrollableDistance(element) {
    if (!element) {
      return 0;
    }

    return Math.max(0, element.scrollHeight - element.clientHeight);
  }

  function findScrollTarget() {
    const scrollingElement = document.scrollingElement || document.documentElement;

    if (getScrollableDistance(scrollingElement) > 200) {
      return scrollingElement;
    }

    return [...document.querySelectorAll("div, main, section")]
      .filter((element) => getScrollableDistance(element) > 200)
      .filter((element) => {
        const rect = element.getBoundingClientRect();

        return rect.height > Math.min(500, window.innerHeight * 0.55)
          && rect.width > Math.min(500, window.innerWidth * 0.5)
          && isVisible(element);
      })
      .sort((a, b) => getScrollableDistance(b) - getScrollableDistance(a))[0] || scrollingElement;
  }

  function getScrollState(scrollTarget) {
    const scrollingElement = document.scrollingElement || document.documentElement;
    const isPageScroller = scrollTarget === scrollingElement
      || scrollTarget === document.documentElement
      || scrollTarget === document.body;

    if (isPageScroller) {
      return {
        target: "page",
        top: Math.round(window.scrollY || scrollingElement.scrollTop || 0),
        height: Math.round(scrollingElement.scrollHeight || document.body.scrollHeight || 0),
        clientHeight: Math.round(window.innerHeight || scrollingElement.clientHeight || 0)
      };
    }

    return {
      target: scrollTarget.id ? `#${scrollTarget.id}` : scrollTarget.tagName.toLowerCase(),
      top: Math.round(scrollTarget.scrollTop || 0),
      height: Math.round(scrollTarget.scrollHeight || 0),
      clientHeight: Math.round(scrollTarget.clientHeight || 0)
    };
  }

  function scrollDown(scrollTarget) {
    const scrollingElement = document.scrollingElement || document.documentElement;
    const isPageScroller = scrollTarget === scrollingElement
      || scrollTarget === document.documentElement
      || scrollTarget === document.body;
    const distance = Math.max(700, Math.round(window.innerHeight * 0.9));
    const before = getScrollState(scrollTarget).top;

    if (isPageScroller) {
      window.scrollBy({ top: distance, behavior: "auto" });
    } else {
      scrollTarget.scrollTop += distance;
    }

    const after = getScrollState(scrollTarget).top;

    return Math.abs(after - before) > 2;
  }

  function getRawCandidateArticles() {
    const articleSelectors = [
      '[role="article"]',
      'div[data-pagelet*="FeedUnit"]'
    ];
    const messageSelectors = [
      'div[data-ad-comet-preview="message"]',
      'div[data-ad-preview="message"]',
      'div[data-ad-rendering-role="story_message"]'
    ];

    const directArticles = articleSelectors.flatMap((selector) => [...document.querySelectorAll(selector)]);
    const messageParents = messageSelectors
      .flatMap((selector) => [...document.querySelectorAll(selector)])
      .map((element) => element.closest('[role="article"]') || element.closest('div[data-pagelet*="FeedUnit"]'));

    const candidates = uniqueValues([...directArticles, ...messageParents])
      .filter(isVisible)
      .filter((element) => cleanText(element.innerText).length > 20 || Boolean(element.querySelector('img, video, [style*="background-image"]')));

    return candidates.filter((element) => {
      return !candidates.some((other) => other !== element && other.contains(element));
    });
  }

  function getCandidateArticles() {
    return getRawCandidateArticles();
  }

  function isLikelyCommentArticle(article) {
    const postLinks = getPostLinks(article);

    return postLinks.length > 0 && postLinks.every(isCommentPermalink);
  }

  function summarizeArticleForLog(article) {
    const text = cleanText(article.innerText);
    const links = getPostLinks(article);
    const lines = text.split("\n").filter(Boolean);
    const permalink = findPermalink(article);

    return {
      author: findAuthor(article, lines),
      textPreview: text.slice(0, 260),
      textLength: text.length,
      permalinkPreview: permalink ? redactUrlForLog(permalink) : "",
      canonicalId: canonicalPostId(permalink, text.slice(0, 80)),
      postLinkCount: links.length,
      commentOnlyLinks: links.length > 0 && links.every(isCommentPermalink),
      visibleImageCount: [...article.querySelectorAll("img")].filter(isVisible).length,
      visibleVideoElementCount: [...article.querySelectorAll("video")].filter(isVisible).length,
      visibleBackgroundImageCount: [...article.querySelectorAll('[style*="background-image"]')].filter(isVisible).length,
      hasVideoSignal: articleHasVideoSignal(article),
      videoIds: collectVideoIds(article).slice(0, 8)
    };
  }

  function findAuthor(article, lines) {
    const selectors = [
      'h2 a[role="link"]',
      'h3 a[role="link"]',
      'strong a[role="link"]',
      'a[role="link"] strong',
      'a[role="link"]'
    ];

    for (const selector of selectors) {
      const element = article.querySelector(selector);
      const text = cleanText(element?.innerText || element?.textContent);

      if (text && text.length <= 120 && !/^(see more|comment|share|like)$/i.test(text)) {
        return text;
      }
    }

    return lines[0] || "";
  }

  function findPermalink(article) {
    const links = getPostLinks(article);

    return links.find((href) => !isCommentPermalink(href)) || links[0] || "";
  }

  function findTimestampText(article) {
    const candidates = [
      ...article.querySelectorAll("abbr"),
      ...article.querySelectorAll('a[aria-label][href]'),
      ...article.querySelectorAll('span[aria-labelledby]')
    ];

    for (const element of candidates) {
      const text = cleanText(element.getAttribute("aria-label") || element.getAttribute("title") || element.innerText);

      if (/\d|yesterday|today|hour|minute|day|week|month|year/i.test(text) && text.length < 120) {
        return text;
      }
    }

    return "";
  }

  async function expandArticle(article) {
    const controls = [...article.querySelectorAll('[role="button"], button, span')]
      .filter(isVisible)
      .filter((element) => seeMorePattern.test(cleanText(element.innerText || element.textContent)));

    for (const control of controls.slice(0, 5)) {
      try {
        control.click();
        await sleep(80);
      } catch {
        // Ignore controls that Facebook refuses to expand.
      }
    }
  }

  function findMessageText(article, author) {
    const selectors = [
      '[data-ad-comet-preview="message"]',
      '[data-ad-preview="message"]',
      '[data-ad-rendering-role="story_message"]',
      '[data-testid="post_message"]'
    ];

    const messageBlocks = uniqueValues(selectors.flatMap((selector) => [...article.querySelectorAll(selector)]))
      .filter(isVisible)
      .map((element) => cleanPostText(element.innerText || element.textContent, author))
      .filter((text) => text.length > 0);

    if (messageBlocks.length) {
      return messageBlocks.sort((a, b) => b.length - a.length)[0];
    }

    return cleanPostText(article.innerText, author);
  }

  function extractBackgroundImageUrl(element) {
    const value = element.style.backgroundImage || getComputedStyle(element).backgroundImage || "";
    const match = value.match(/url\(["']?([^"')]+)["']?\)/i);

    return match ? absoluteUrl(match[1]) : "";
  }

  function looksLikeVideoPosterElement(element) {
    const link = element.closest("a[href]");
    const href = link?.getAttribute("href") || "";
    const labelText = cleanText(`${element.getAttribute("aria-label") || ""}\n${link?.getAttribute("aria-label") || ""}\n${element.innerText || ""}`);

    return /\/videos\/|\/reel\/|watch\/|video/i.test(href)
      || /\b(play|watch|video|reel|เล่น|วิดีโอ)\b/i.test(labelText);
  }

  function articleHasVideoSignal(article) {
    if (article.querySelector("video")) {
      return true;
    }

    if (collectVideoIds(article).length) {
      return true;
    }

    if (article.querySelector('a[href*="/videos/"], a[href*="/reel/"], a[href*="/watch/"]')) {
      return true;
    }

    const labelledVideoControl = [...article.querySelectorAll("[aria-label], [role='button']")]
      .some((element) => /\b(play|watch|video|reel|เล่น|วิดีโอ)\b/i.test(cleanText(`${element.getAttribute("aria-label") || ""}\n${element.innerText || ""}`)));

    if (labelledVideoControl) {
      return true;
    }

    return [...article.querySelectorAll('[style*="background-image"]')]
      .some((element) => isVisible(element) && looksLikeVideoPosterElement(element));
  }

  function extractAttachments(article) {
    const videoIds = collectVideoIds(article);
    const metadataVideos = [
      ...getRepresentationMapCandidates(videoIds),
      ...getPageMediaCandidates().filter((candidate) => {
        if (!videoIds.length) {
          return false;
        }

        return candidate.videoId && videoIds.includes(candidate.videoId);
      })
    ];
    const images = [...article.querySelectorAll("img")]
      .filter((image) => {
        const rect = image.getBoundingClientRect();
        const url = image.currentSrc || image.src;

        return isVisible(image)
          && rect.width >= 90
          && rect.height >= 90
          && url
          && !url.startsWith("data:");
      })
      .map((image) => ({
        type: "image",
        url: image.currentSrc || image.src,
        downloadUrl: image.currentSrc || image.src,
        alt: image.alt || ""
      }));

    const backgroundImages = [...article.querySelectorAll('[style*="background-image"]')]
      .filter(isVisible)
      .map((element) => ({
        element,
        url: extractBackgroundImageUrl(element)
      }))
      .filter((item) => item.url && !item.url.startsWith("data:"))
      .map((item) => {
        const isVideoPoster = looksLikeVideoPosterElement(item.element);

        return {
          type: "image",
          kind: isVideoPoster ? "video-background-poster" : "background-image",
          url: item.url,
          downloadUrl: item.url,
          alt: isVideoPoster ? "Video background poster" : "",
          skipDownload: isVideoPoster
        };
      });

    const videos = [...article.querySelectorAll("video")]
      .map((video) => {
        const directUrl = video.currentSrc || video.src || video.querySelector("source[src]")?.src || "";
        const poster = video.poster || "";

        return {
          type: "video",
          url: directUrl || poster,
          downloadUrl: directUrl,
          poster,
          posterOnly: !directUrl && Boolean(poster)
        };
      })
      .filter((video) => video.url);

    const videoPosters = videos
      .filter((video) => video.poster && video.poster !== video.downloadUrl)
      .map((video) => ({
        type: "image",
        kind: "video-poster",
        url: video.poster,
        downloadUrl: video.poster,
        alt: "Video poster",
        skipDownload: true
      }));

    const links = [...article.querySelectorAll("a[href]")]
      .map((link) => {
        const href = unwrapFacebookRedirectUrl(absoluteUrl(link.getAttribute("href")));

        return {
          href,
          text: cleanText(link.innerText || link.getAttribute("aria-label") || link.getAttribute("title") || "")
        };
      })
      .filter((item) => shouldKeepContentLink(item.href))
      .map((item) => ({
        type: "link",
        kind: classifyContentLink(item.href),
        url: item.href,
        text: item.text.slice(0, 180)
      }));

    const seen = new Set();

    return [...images, ...backgroundImages, ...videos, ...videoPosters, ...metadataVideos, ...links].filter((attachment) => {
      const key = `${attachment.type}:${attachment.url}`;

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  }

  function extractComments(article) {
    const nestedArticles = [...article.querySelectorAll('[role="article"]')]
      .filter((element) => element !== article && isVisible(element));

    return nestedArticles.slice(0, 50).map((element) => ({
      text: cleanText(element.innerText)
    })).filter((comment) => comment.text.length > 0);
  }

  async function extractArticle(article, options) {
    await expandArticle(article);

    const rawText = cleanText(article.innerText);
    const lines = rawText.split("\n").filter(Boolean);
    const permalink = findPermalink(article);
    const author = findAuthor(article, lines);
    const attachments = options.includeAttachments ? extractAttachments(article) : [];
    const text = findMessageText(article, author);
    const fallbackId = attachments[0]?.url || `${location.href}#${text.slice(0, 120)}`;

    return {
      id: canonicalPostId(permalink, fallbackId),
      author,
      timestampText: findTimestampText(article),
      permalink,
      text,
      mediaHints: {
        hasVideoSignal: articleHasVideoSignal(article),
        videoIds: collectVideoIds(article)
      },
      comments: options.includeComments ? extractComments(article) : [],
      attachments
    };
  }

  async function extract(options) {
    const postsById = new Map();
    const targetCount = options.fetchMode === "posts" ? Math.max(1, Number(options.postsCount || 25)) : Infinity;
    const delayMs = Math.max(options.fetchMode === "all" ? 900 : 250, Number(options.requestDelayMs || 0));
    const maxScrolls = options.fetchMode === "posts" ? 24 : 260;
    const maxUnchangedRounds = options.fetchMode === "posts" ? 4 : 18;
    const accumulatedMediaCandidates = new Map();
    const accumulatedNetworkResources = new Map();
    const scrollDiagnostics = [];
    const debugRounds = [];
    const primeState = {
      videos: new WeakSet(),
      controls: new WeakSet()
    };
    let unchangedRounds = 0;
    let stopReason = "max-scrolls-reached";
    let duplicatePostsSeen = 0;

    for (let round = 0; round <= maxScrolls; round += 1) {
      const scrollTarget = findScrollTarget();
      const beforeScroll = getScrollState(scrollTarget);
      const beforeExtract = postsById.size;
      const beforeMediaCandidates = accumulatedMediaCandidates.size;
      const beforeNetworkResources = accumulatedNetworkResources.size;
      const articles = getCandidateArticles();
      const commentLikeArticles = articles.filter(isLikelyCommentArticle).length;

      mergeNetworkResources(accumulatedNetworkResources);
      mergePageMediaCandidates(accumulatedMediaCandidates, getPageMediaCandidates({ refresh: true }));
      mergePageMediaCandidates(accumulatedMediaCandidates, getNetworkMediaCandidates());
      const primeSummary = await primeVisibleVideos(primeState, options);
      mergeNetworkResources(accumulatedNetworkResources);
      mergePageMediaCandidates(accumulatedMediaCandidates, getPageMediaCandidates({ refresh: true }));
      mergePageMediaCandidates(accumulatedMediaCandidates, getNetworkMediaCandidates());

      for (const article of articles) {
        const post = await extractArticle(article, options);

        if ((post.text.length > 5 || post.attachments.length > 0) && !postsById.has(post.id)) {
          postsById.set(post.id, post);
        } else if (postsById.has(post.id)) {
          duplicatePostsSeen += 1;
        }
      }

      mergePageMediaCandidates(accumulatedMediaCandidates, getPageMediaCandidates({ refresh: true }));
      mergePageMediaCandidates(accumulatedMediaCandidates, getNetworkMediaCandidates());

      if (postsById.size >= targetCount) {
        stopReason = "target-count-reached";
        break;
      }

      const moved = scrollDown(scrollTarget);
      await sleep(delayMs);

      mergeNetworkResources(accumulatedNetworkResources);
      mergePageMediaCandidates(accumulatedMediaCandidates, getPageMediaCandidates({ refresh: true }));
      mergePageMediaCandidates(accumulatedMediaCandidates, getNetworkMediaCandidates());

      const afterScroll = getScrollState(scrollTarget);
      const networkResources = [...accumulatedNetworkResources.values()];
      const newPosts = postsById.size - beforeExtract;
      const mediaCandidateDelta = accumulatedMediaCandidates.size - beforeMediaCandidates;
      const networkResourceDelta = networkResources.length - beforeNetworkResources;
      const scrollHeightGrew = afterScroll.height > beforeScroll.height + 20;
      const activityDetected = newPosts > 0
        || mediaCandidateDelta > 0
        || networkResourceDelta > 0
        || scrollHeightGrew;

      unchangedRounds = activityDetected ? 0 : unchangedRounds + 1;

      scrollDiagnostics.push({
        round: round + 1,
        visibleArticles: articles.length,
        commentLikeArticles,
        postsBefore: beforeExtract,
        postsAfter: postsById.size,
        newPosts,
        mediaCandidates: accumulatedMediaCandidates.size,
        mediaCandidateDelta,
        networkMediaResources: networkResources.length,
        networkResourceDelta,
        progressiveNetworkResources: networkResources.filter((resource) => resource.kind === "progressive-file").length,
        primedVideos: primeSummary.videoPlayAttempts,
        primedControls: primeSummary.controlClickAttempts,
        scrollTarget: beforeScroll.target,
        scrollTopBefore: beforeScroll.top,
        scrollTopAfter: afterScroll.top,
        scrollHeight: afterScroll.height,
        scrollHeightGrew,
        unchangedRounds,
        moved
      });
      debugRounds.push({
        round: round + 1,
        scroll: {
          target: beforeScroll.target,
          topBefore: beforeScroll.top,
          topAfter: afterScroll.top,
          height: afterScroll.height,
          moved
        },
        visibleArticles: articles.length,
        commentLikeArticles,
        newPosts,
        totalPosts: postsById.size,
        mediaCandidates: accumulatedMediaCandidates.size,
        mediaCandidateDelta,
        networkMediaResources: networkResources.length,
        networkResourceDelta,
        progressiveNetworkResources: networkResources.filter((resource) => resource.kind === "progressive-file").length,
        scrollHeightGrew,
        unchangedRounds,
        primeSummary,
        sampleArticles: articles.slice(0, 6).map(summarizeArticleForLog)
      });

      if (unchangedRounds >= maxUnchangedRounds) {
        stopReason = "no-new-content-after-scrolls";
        break;
      }

      if (!moved && afterScroll.top + afterScroll.clientHeight >= afterScroll.height - 20) {
        stopReason = "bottom-reached";
        break;
      }
    }

    const posts = [...postsById.values()].slice(0, targetCount);
    let looseVideoAttachments = [];
    let unmatchedPageMediaAttachments = [];

    if (options.includeAttachments) {
      const accumulatedCandidates = [...accumulatedMediaCandidates.values()];

      looseVideoAttachments = attachLoosePageVideoCandidates(posts, accumulatedCandidates);
      unmatchedPageMediaAttachments = buildUnmatchedPageMediaAttachments(posts, accumulatedCandidates, looseVideoAttachments);
    }

    return {
      meta: {
        sourceUrl: location.href,
        sourceTitle: document.title,
        extractedAt: new Date().toISOString(),
        totalPosts: posts.length,
        fetchMode: options.fetchMode,
        stopReason,
        scrollRounds: scrollDiagnostics.length,
        pageMediaCandidates: getPageMediaCandidates({ refresh: true }).length,
        accumulatedPageMediaCandidates: accumulatedMediaCandidates.size,
        accumulatedNetworkMediaResources: accumulatedNetworkResources.size,
        duplicatePostsSeen,
        looseVideoFallbackAttachments: looseVideoAttachments.length,
        unmatchedPageMediaAttachments: unmatchedPageMediaAttachments.length,
        scrollDiagnostics: scrollDiagnostics.slice(-30),
        note: "Best-effort extraction from content already loaded in this browser tab. Facebook can change its markup at any time."
      },
      debugLog: {
        extractorVersion,
        options: {
          fetchMode: options.fetchMode,
          postsCount: options.postsCount,
          includeAttachments: Boolean(options.includeAttachments),
          includeComments: Boolean(options.includeComments),
          primeVideos: Boolean(options.primeVideos),
          requestDelayMs: options.requestDelayMs
        },
        stopReason,
        duplicatePostsSeen,
        looseVideoAttachments,
        unmatchedPageMediaAttachments: unmatchedPageMediaAttachments.map(summarizeCandidateForDebugLog),
        networkMediaResources: [...accumulatedNetworkResources.values()],
        videoElementsAtFinish: getVideoElementCandidates(),
        accumulatedMediaCandidates: [...accumulatedMediaCandidates.values()].map(summarizeCandidateForDebugLog),
        rounds: debugRounds.slice(-60),
        posts: posts.map((post, index) => ({
          index: index + 1,
          id: post.id,
          author: post.author,
          permalinkPreview: post.permalink ? redactUrlForLog(post.permalink) : "",
          textPreview: String(post.text || "").slice(0, 260),
          mediaHints: post.mediaHints,
          attachmentSummary: (post.attachments || []).map((attachment) => ({
            type: attachment.type,
            kind: attachment.kind || "",
            label: attachment.label || "",
            matchedBy: attachment.matchedBy || "",
            skipDownload: Boolean(attachment.skipDownload),
            posterOnly: Boolean(attachment.posterOnly),
            needsMerge: Boolean(attachment.needsMerge),
            urlPreview: redactUrlForLog(attachment.downloadUrl || attachment.url)
          }))
        }))
      },
      unmatchedPageMediaAttachments,
      posts
    };
  }

  window.__postsExporterDemo = {
    version: extractorVersion,
    extract,
    debugFirstVideo
  };
})();
