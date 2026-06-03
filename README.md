# Facebook Media Exporter

An unofficial Chrome/Edge extension for exporting Facebook post text and media that your browser is already allowed to access.

It is built for course review and research workflows: scan visible posts, capture browser-level Facebook/fbcdn media requests, save audio-only files for tools like NotebookLM, or save audio plus video streams and merge them with FFmpeg.

## What It Can Do

- Export visible Facebook post text to JSON and HTML.
- Capture media URLs visible at the browser network level with `chrome.webRequest`.
- Save audio-only streams exposed by Facebook playback.
- Save separate audio and video DASH streams when Facebook exposes them.
- Generate `merge-media.ps1` and `media-pairs.json` for matching audio/video streams.
- Save browser network diagnostics to `browser-network-media.json` and `.csv`.
- Export candidate Facebook video/reel URLs for `yt-dlp`.

## What It Does Not Do

- It does not bypass login, membership, paywalls, DRM, or private access controls.
- It does not extract cookies or ask for your Facebook credentials.
- It only works with content your logged-in browser session can already see and load.
- It does not guarantee all Facebook comments can be exported. Comments must already be expanded/loaded in the page.

Use this only for content you own, have permission to download, or are otherwise allowed to archive under the applicable terms and law.

## Install Locally

1. Download or clone this repo.
2. Open `edge://extensions` or `chrome://extensions`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select this folder.
6. Open Facebook in a normal logged-in browser tab.
7. Click the injected `Export Posts` button or the extension icon.

## Recommended Workflows

### Audio for NotebookLM

Use this when you mainly need course audio for summarization.

1. Open the Facebook group or course post.
2. Keep these enabled:
   - Download media
   - Audio only
   - Auto-play visible videos muted
   - Direct folder save
3. Click Start.
4. Upload files from `attachments/` plus `posts.html` to NotebookLM.

### Full Video Streams

Use this when you want video files too.

1. Change Media mode to `Audio + video streams`.
2. Click Start.
3. The export may save separate files:
   - `page-media-###-720P.mp4`
   - `page-media-###-audio.mp4`
4. Run the generated merge helper from the export folder:

```powershell
.\merge-media.ps1
```

Merged files are written to:

```text
merged/
```

The helper requires FFmpeg on your PATH.

## Exported Files

Each run creates a folder like:

```text
Downloads/My Tool/posts-export-...
```

Typical files:

- `posts.json`: full structured export.
- `posts.html`: readable post report.
- `debug-log.json`: extraction diagnostics.
- `browser-network-media.json`: decoded media request diagnostics.
- `browser-network-media.csv`: spreadsheet-friendly media request report.
- `yt-dlp-urls.txt`: candidate URLs for `yt-dlp`.
- `yt-dlp-video-urls.txt`: likely video page URLs for `yt-dlp`.
- `media-pairs.json`: matched audio/video stream pairs.
- `merge-media.ps1`: FFmpeg merge commands.
- `attachments/`: downloaded audio/video/media files.
- `merged/`: merged audio+video MP4 files after running the script.

## How Media Capture Works

Facebook often serves long videos as separate DASH streams:

```text
audio-only stream + video-only stream
```

The extension watches media requests made by the active Facebook tab. When a request contains byte-range parameters like:

```text
bytestart=...
byteend=...
```

the exporter removes only those byte-range parameters and saves the full stream URL. The decoded `efg` metadata is used to identify stream type, video id, asset id, duration, bitrate, and quality.

When matching audio and video streams share the same `assetId` or `videoId`, the extension generates FFmpeg merge commands.

## Notes

Facebook changes its markup and media delivery frequently. This project is a practical extractor, not a stable official API client.

If a video plays in the browser but is not exported, open `browser-network-media.csv` and check whether Facebook exposed an audio/video stream request during the export window.
