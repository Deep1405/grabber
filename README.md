# Grabber

**Paste a webpage, see every file it offers, and save the ones you pick in one ZIP.**

Grabber is a free, MIT-licensed, self-hostable web app. It scans a single public webpage (or a direct file link) for downloadable files, lets you choose items across categories, and streams the selected files to your browser as a single ZIP — plus individual downloads and in-browser previews. No accounts, no API keys, no database, no CORS proxies, no headless browser, no ads, no analytics, no tracking.

**Live demo:** <https://grabber.serveousercontent.com> — temporary, served from the author's device while it is online. The first visit shows Serveo's free-tunnel notice; click **Continue to Site** once and your browser remembers it.

---

## Contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Requirements](#requirements)
- [Quick start (Windows 11)](#quick-start-windows-11)
- [Quick start (macOS / Linux / Termux)](#quick-start-macos--linux--termux)
- [Configuration](#configuration)
- [How it works](#how-it-works)
- [Security model](#security-model)
- [Honest limits: what Grabber can and cannot see](#honest-limits-what-grabber-can-and-cannot-see)
- [Testing](#testing)
- [Project structure](#project-structure)
- [Docker (optional)](#docker-optional)
- [Hosting, bandwidth and courtesy](#hosting-bandwidth-and-courtesy)
- [License](#license)

---

## What it does

- **Scan one page.** Grabber fetches the URL you paste and reads its HTML. It follows that page's redirects, respects a valid `<base href>`, and never crawls to other pages.
- **Find direct files.** Links, images, `<picture>`/`srcset`, lazy-loading attributes, video/audio sources and tracks, posters, Open Graph media, and metadata. Extensionless media is only listed when an element, MIME type or response header proves what it is. Navigation links, iframes and embedded player pages are not listed as downloads.
- **Group responsive variants.** One image offered at several sizes is one result. The largest variant is the default; pick a smaller version from the “Version” menu before downloading.
- **Deduplicate cleanly.** The same URL found several times is listed once. Fragments (`#...`) are ignored when comparing; query strings and their order are preserved.
- **Filter, search and select.** Filter chips for All / Images / Video / Audio / Documents / Archives / Subtitles / Data, filename search, “Select visible”, “Clear selection”. Selection survives filtering and searching, and the download button always counts hidden selected files too. Nothing starts selected.
- **Preview on demand.** Images, audio and video can be opened in an accessible dialog with native controls — never autoplay, never loaded until you ask.
- **One streamed ZIP.** Files are fetched one at a time into bounded temporary storage, then streamed to the browser with `archiver` (store mode, no compression). The server never holds the whole archive in memory. Filenames are sanitized for Windows/macOS/Linux; duplicates become `photo-2.jpg`, `photo-3.jpg`, etc. Failed or truncated files are excluded and listed in `download-report.txt`; if every selected file fails, you get a clear error instead of an empty ZIP.
- **Honest status.** “Scanning page…”, “Preparing download…”, real completed/total counts, and “Download started” — never fake percentages. When a scanned page yields images or other files but no direct audio/video, the results explain that media loaded by JavaScript or inside an embedded player is not listed (Grabber does not run scripts or extract streaming playlists).

## Screenshots

Captured from the built app running against the bundled fixture site (see [Testing](#testing)).

| Desktop (1280 px) | Mobile (360 px) |
| --- | --- |
| ![Grabber desktop results with three files selected](docs/ui-desktop-results.png) | ![Grabber mobile results filtered to Audio with three files selected, two hidden](docs/ui-mobile-360-results-selected.png) |
| ![Grabber video preview dialog on desktop](docs/ui-desktop-preview-video.png) | ![Grabber image preview dialog on mobile](docs/ui-mobile-360-preview-image.png) |
| ![Full-page desktop view of the 12-file results](docs/ui-desktop-full.png) | ![Grabber download started status on mobile](docs/ui-mobile-360-download-started.png) |
| — | ![Grabber empty state with no direct file links message on mobile](docs/ui-mobile-360-empty.png) |

More screenshots in [`docs/`](./docs): idle, error, preparing, expired scan, the bottom of a long result list above the sticky bar, and the “no direct video or audio” hint shown on player pages.

## Requirements

- **Node.js 20.19 or newer** (Node 22 or 24 LTS recommended; developed and tested on Node 26.13.1).
- **pnpm 12.22.0** (declared in `package.json` → `packageManager`; the lockfile is `pnpm-lock.yaml`). npm also works as a fallback.
- A modern browser.
- No database, no ffmpeg, no Python, no global installs.

## Quick start (Windows 11)

Open **PowerShell** (not necessarily as Administrator).

```powershell
# 1. Install Node.js LTS (once). Pick either option:
winget install OpenJS.NodeJS.LTS
#    ...or download the LTS installer from https://nodejs.org and run it.

# 2. Open a NEW PowerShell window, then go to the project folder, for example:
cd C:\Users\<you>\grabber

# 3. Enable pnpm and install dependencies:
corepack enable
pnpm install

# 4. Build the frontend, then start Grabber:
pnpm build
pnpm start
```

Open **<http://localhost:3000>** in your browser. Press `Ctrl+C` in PowerShell to stop the server.

Notes for Windows:

- If PowerShell says `pnpm` is not recognized or refuses to run `pnpm.ps1` (“running scripts is disabled on this system”), either run the commands as `pnpm.cmd install`, `pnpm.cmd build`, `pnpm.cmd start`, or allow local scripts once with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- If `corepack` is not available on your Node version, install pnpm directly instead: `npm install -g pnpm@12.22.0`.
- **npm-only alternative** (uses `package.json`; the pnpm lockfile is ignored):

  ```powershell
  npm install
  npm run build
  npm start
  ```

### Development mode on Windows

```powershell
pnpm dev
```

This starts the API on `http://127.0.0.1:3000` and the Vite dev server on **<http://localhost:5173>** (which proxies `/api` to the API). Open <http://localhost:5173>.

### Run the tests on Windows

```powershell
pnpm test
pnpm typecheck
```

### Let other devices on your network use it (Windows)

Grabber binds to `127.0.0.1` (this computer only) by default and has **no login**, so only do this on a network you trust.

```powershell
Copy-Item .env.example .env
notepad .env
# change the line  HOST=127.0.0.1  to  HOST=0.0.0.0  and save
pnpm start
```

Or for one run without a `.env` file:

```powershell
$env:HOST = "0.0.0.0"; pnpm start
```

Allow Node.js through Windows Firewall when prompted, then open `http://<this-pc's-LAN-IP>:3000` from the other device.

## Quick start (macOS / Linux / Termux)

```bash
corepack enable          # or: npm install -g pnpm@12.22.0
pnpm install
pnpm build
pnpm start               # http://localhost:3000
```

Development mode: `pnpm dev` → <http://localhost:5173>.

Tests: `pnpm test` and `pnpm typecheck`.

On Termux (Android), `$TMPDIR` is already used for temporary files. To choose a different temporary folder, set `GRABBER_TEMP_DIR=/path/to/folder`.

## Configuration

All settings are optional. Copy `.env.example` to `.env` (loaded automatically by `pnpm start`; real environment variables win) or set environment variables directly. Run `pnpm start` after editing `.env`.

| Variable | Default | What it does |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interface to listen on. `0.0.0.0` exposes Grabber to your network (no login — trusted networks only). |
| `PORT` | `3000` | HTTP port. |
| `LOG_REQUESTS` | on (`1` when not testing) | Logs method, path, status and duration. Query strings and page URLs are never logged. Set `0` to turn off. |
| `TRUST_PROXY` | `0` | Set `1` only behind a trusted reverse proxy that sets `X-Forwarded-For`. |
| `GRABBER_TEMP_DIR` | `<os tmpdir>/grabber` | Folder for in-progress ZIP files. |
| `FETCH_ALLOWED_PORTS` | `80,443` | Comma-separated destination ports Grabber may connect to. |
| `FETCH_MAX_REDIRECTS` | `5` | Redirect hops allowed per fetch (0–10); every hop is revalidated. |
| `FETCH_CONNECT_TIMEOUT_MS` | `10000` | TCP connect timeout. |
| `FETCH_IDLE_TIMEOUT_MS` | `20000` | Socket idle timeout. |
| `FETCH_USER_AGENT` | `Grabber/0.1 (self-hosted file finder)` | User-Agent sent to source sites. |
| `SCAN_MAX_HTML_BYTES` | `4194304` (4 MB) | Largest HTML page read during a scan. |
| `SCAN_TIMEOUT_MS` | `20000` | Time limit for one scan. |
| `SCAN_MAX_ITEMS` | `200` | Maximum files listed per scan (1–2000). |
| `SCAN_TTL_MS` | `1800000` (30 min) | How long scan results stay valid in memory. |
| `SCAN_CONCURRENCY` | `3` | Scans running at once (1–20). |
| `SCAN_RATE_LIMIT` | `12` | Scan requests per IP per minute. |
| `FILE_MAX_BYTES` | `209715200` (200 MB) | Largest single file downloaded. Enforced even without `Content-Length`. |
| `BATCH_MAX_BYTES` | `1073741824` (1 GB) | Largest total size of one ZIP. |
| `BATCH_MAX_FILES` | `50` | Largest number of files in one ZIP (1–500). |
| `TEMP_MAX_BYTES` | `2147483648` (2 GB) | Total temporary disk space shared by all in-progress downloads. |
| `PREVIEW_MAX_BYTES` | `104857600` (100 MB) | Largest file streamed to an in-browser preview. |
| `DOWNLOAD_CONCURRENCY` | `4` | Concurrent file downloads while preparing ZIPs (1–20). |
| `DOWNLOAD_RATE_LIMIT` | `30` | Download/preview requests per IP per minute. |
| `ZIP_JOB_TTL_MS` | `600000` (10 min) | How long a prepared ZIP or unfinished job is kept before cleanup. |

Unknown file sizes are still allowed: the per-file, batch and temp limits are checked while bytes stream in, so an oversized transfer stops as soon as it crosses the limit.

## How it works

```
Browser (React + Vite)  ──HTTP──▶  Node.js + Express  ──HTTP(S)──▶  Source website
        │                              │
        │  POST /api/scan              ├─ SSRF-safe fetcher (DNS → validate → pin IP)
        │  POST /api/zip               ├─ Cheerio extraction, in-memory scan store
        │  GET  /api/zip/:id (poll)    ├─ sequential downloads → bounded temp dir
        │  GET  /api/zip/:id/file ─────┴─ archiver ZIP stream (store mode)
```

1. **Scan.** The server validates the URL, resolves DNS, checks every answer against the public-address policy, connects to the validated IP, follows up to the redirect limit (revalidating each hop), and reads at most `SCAN_MAX_HTML_BYTES`. HTML is parsed with Cheerio; direct files are detected from response headers. Results get short-lived random IDs; the source URLs stay on the server and are never sent to the browser.
2. **Select.** The browser only ever holds scan IDs, item IDs and variant IDs. Filters, search and selection are local UI state. Nothing is selected initially.
3. **ZIP.** `POST /api/zip` creates a job. The server downloads selected files sequentially into a temp folder, enforcing limits and checking `Content-Length` against the bytes received. If some files fail, the successful ones plus `download-report.txt` are packed; if all fail, the job ends in an error state. Once ready, the browser requests the file and the archive streams to disk through the browser. Temp files are deleted after the stream, on cancel, on timeout, on disconnect and on shutdown.
4. **Preview / individual download.** Both endpoints accept only scan + item IDs from an existing scan, reapply the same URL and network policy, and stream the file. Active formats (HTML, SVG) are never rendered inline as a page.

### API summary

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health check. |
| `POST` | `/api/scan` | Body `{ url }`. Returns `{ scan }` with items, categories, sizes (when known), variants and limits. |
| `GET` | `/api/preview/:scanId/:itemId?v=variantId` | Streams safe media inline for preview (single Range supported). |
| `GET` | `/api/item/:scanId/:itemId?v=variantId` | Downloads one file as an attachment. |
| `POST` | `/api/zip` | Body `{ scanId, items: [{ id, variant? }] }`. Returns `202 { job }`. |
| `GET` | `/api/zip/:jobId` | Job status: `preparing` / `ready` / `error` / `cancelled` with real counts and failure names. |
| `GET` | `/api/zip/:jobId/file` | Streams the finished ZIP as one attachment. |
| `POST` | `/api/zip/:jobId/cancel` | Cancels a job, stops upstream transfers and removes temp files. |

Errors use `{ "error": { "code", "message", "hint?" } }` with statuses such as `400` invalid URL, `403` blocked destination, `410` expired scan/job, `413` limit exceeded, `429` rate limited, `502`/`504` source failures.

## Security model

- **Shared fetch policy.** Scan, redirects, previews, individual downloads and ZIP preparation all go through one `SafeFetcher`.
- **Destinations.** HTTP and HTTPS only; no embedded usernames/passwords; only ports in `FETCH_ALLOWED_PORTS`. Loopback, private, link-local, carrier-grade NAT, multicast, reserved and unspecified addresses are blocked for IPv4 and IPv6, including IPv4-mapped and other IPv6 forms.
- **DNS rebinding.** Every hostname is resolved and validated before connecting, and the connection is pinned to the validated IP while TLS still verifies the original hostname. Each redirect is revalidated (strict limit, no downgrade to credentials or disallowed ports).
- **No credential forwarding.** Requests to source sites carry only a minimal set of headers; browser `Cookie`, `Authorization` and similar headers are never forwarded, and source cookies are not reused.
- **Unguessable IDs.** Scan IDs, item IDs, variant IDs and job IDs are random, short-lived, and stored only in memory. Download endpoints never accept a URL, only IDs from a scan, and re-run all checks.
- **Untrusted content.** HTML, filenames, MIME types and headers from source sites are treated as untrusted. Filenames are sanitized (path traversal, control characters, Windows reserved names, trailing dots/spaces, length). Previews are limited to safe image/audio/video types, served with `nosniff`, a sandboxed CSP and a restrictive disposition; HTML/SVG are never rendered inline. The app itself sends a strict CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a restrictive `Permissions-Policy`.
- **Limits everywhere.** Timeouts, redirect limit, scan size/count, concurrency and rate limits, per-file/batch/preview/temp limits — byte limits are enforced on the stream even when `Content-Length` is missing or wrong.
- **Logging.** Only method, path, status and timing are logged. Query strings, page URLs and report contents are not logged. `download-report.txt` lists filenames and reasons only — no URLs, hosts or tokens.
- **Local by default.** Listens on `127.0.0.1`. Exposing it is an explicit opt-in with a warning in the console.

## Honest limits: what Grabber can and cannot see

- **Only the page you paste is read.** Grabber does not crawl a site. If files live on a gallery or article page, paste that page's URL.
- **No JavaScript execution.** Media that a site injects only after running its own scripts will not appear. The UI says so explicitly, along with this exact message when nothing is found:

  > No direct file links were found on this page. If the files appear in a gallery or article, paste that page's URL.

- **Embedded players are not files.** An `<iframe>`, a player webpage, a poster image or a streaming playlist (HLS/DASH `.m3u8`/`.mpd`) is never labelled or downloaded as an MP4. A poster is listed as an image and labelled “Video poster”.
- **No logins, paywalls or DRM.** Grabber only fetches public pages and files; sites that require cookies, accounts or tokens will decline the request, and Grabber reports the HTTP status honestly.
- **Sizes are shown only when the page states them.** Most links don't declare a size, so results show “Unknown size”. Grabber never invents a size, extension, resolution or duration, and it does not make extra requests to every linked file just to fill in sizes. Unknown-size files can still be selected; limits are enforced during download.
- **What “download started” means.** The browser hands the streamed ZIP to its own download manager. Grabber can confirm the download was started, not that your browser finished saving it.
- **Some sites block bots.** Grabber identifies itself with `User-Agent: Grabber/…` and may receive `401`, `403` or `429`; those are reported with hints.
- **Single server, in-memory state.** Restarting Grabber clears scans and prepared ZIPs. It is designed for personal or small-team self-hosting, not as a public high-volume service.

## Testing

```bash
pnpm test        # unit + integration tests (Node's built-in test runner)
pnpm typecheck   # TypeScript check of the frontend
pnpm build       # production frontend build
pnpm start       # production server on http://127.0.0.1:3000
```

The integration suite starts the real Express app against the project's own fixture website (`test/fixtures/site`, served on `127.0.0.1` with generated JPEG/MP3/WAV/MP4/PDF/ZIP/CSV/VTT/SRT files). The only relaxation is a programmatic, test-only allowlist for the fixture's exact host and port; production protections remain enabled, and no environment variable can relax them.

Coverage highlights:

1. **Scan** — dedupes a repeated relative image, finds audio/video/PDF, excludes navigation, never crawls or leaks source URLs.
2. **Selection + ZIP** — image + PDF + audio (chosen across filters) produce one ZIP with exactly those three files and byte-identical contents, named like `grabber-127.0.0.1-2026-12-22.zip`.
3. **Direct file URL** — single result, correct name/category/size, individual download and one-item ZIP; redirects and `Content-Disposition`; extensionless files identified from headers; HTML responses parsed as pages.
4. **Duplicate names** — two different `photo.jpg` files become `photo.jpg` and `photo-2.jpg` with distinct bytes.
5. **Failures** — a 404 and an interrupted transfer are excluded (never presented as complete), remaining files are intact, `download-report.txt` is accurate and URL-free; a link returning HTML is rejected; all-failed selections return a clear error.
6. **Safe fetching** — metadata, loopback, private, link-local and IPv4-mapped IPv6 destinations plus redirects to them are rejected across scan, preview and download; credentials, bad schemes, disallowed ports and redirect loops are rejected; no cookies/auth headers reach the source; previews are limited to safe media with Range support.
7. **Oversized transfers** — a stream with no `Content-Length` stops at the configured limit and the upstream connection closes; `Content-Length` oversize is rejected; cancelling stops upstream work and removes temp files; temp-disk budget is enforced.
8. **Extras** — `<base href>`, post-redirect relative URLs, responsive variants (largest default, smaller selectable), embedded players excluded, video posters labelled, category coverage, scan expiry, result/batch limits, rate limiting, security headers.
9. **UI and production smoke test** — see “Verification results” below for what was actually run.

### Verification results

Run in the environment where this project was built (Android/Termux-like Linux, Node v26.13.1, pnpm 12.22.0):

- **Unit + integration tests:** 18/18 passed (`pnpm test`; 8 unit tests + 10 integration tests).
- **Typecheck and build:** `pnpm typecheck` and `pnpm build` succeeded; `dist/` was produced (about 248 KB JS / 18 KB CSS before gzip).
- **Production smoke test (`pnpm start` with `PORT=3100`):** server started on `127.0.0.1` and served the built `index.html` and hashed assets, returned `200` for `/api/health` and SPA fallback routes, `403 blocked_destination` for `http://169.254.169.254/...`, `400` for loopback on a non-allowed port, `404` JSON for unknown API routes, the expected security headers, and shut down cleanly on `SIGTERM`. No page URL or query string appeared in the request log.
- **Browser UI (headless Chromium 159 via Playwright, not the in-app browser):** 20/20 checks passed at **360×800** (touch/mobile emulation) and **1280×900**:
  - nothing selected initially; 4-file scan lists the expected files; “Unknown size” shown; no horizontal overflow (`scrollWidth == 360` at every mobile state);
  - selecting image + PDF, filtering to Audio, selecting the audio file, searching and clearing filters keeps all 3 selected; hidden-selection hint and “Download selected (3)” stay visible;
  - one ZIP download with exactly `photo.jpg`, `report.pdf`, `tone.mp3` and byte-identical contents; individual `photo.jpg` download matches;
  - previews open on demand: audio has controls, does not autoplay, Escape closes and restores focus; image preview shows the 800×600 photo; video preview has controls, does not autoplay;
  - exact no-results copy and JS-loaded/embedded-player notes on an empty page; blocked destination shows a clear error with the URL kept for retry;
  - a new scan clears results, selection, filter and search; poster is labelled “Video poster” and category counts are correct on the 12-file demo page;
  - last result sits fully above the sticky bar at the bottom of a long mobile list;
  - responsive variants default to `800 px wide — default` and choosing `300 px wide` downloads the 300 px file's bytes;
  - slow download shows “Preparing download…” with real “x of 1 checked” counts (no percentages) and Cancel returns to idle;
  - an image-only page shows the “No direct video or audio files were found in this page’s HTML…” hint, while pages with direct video/audio do not; verified on a real streaming page that lists only site images/posters (34 images, Video 0) and shows the hint;
  - desktop thumbnails load, “Select visible” selects all 5 visible images, “Clear selection” clears them, and a keyboard-only scan/select flow works;
  - zero console errors and zero unexpected failed requests.
- **Scan expiry in the browser:** with a 60-second test TTL, the expired banner appeared, the URL stayed filled in, the download button was disabled, the server answered `410 scan_expired` for the expired item, and “Scan again” started a fresh scan with the same URL and no stale selection.
- **Named tunnel:** verified `https://grabber.serveousercontent.com` in headless Chromium with a fresh profile — Serveo's one-time “Continue to Site” notice, then the app title, a real scan of `https://example.com/` through the tunnel, and zero console errors or failed requests.

**Not run in this environment:**

- **Docker build / `docker compose up`:** no Docker daemon was available; the `Dockerfile`, `.dockerignore` and `docker-compose.yml` are provided but untested.
- **Public-internet sites and real mobile browsers (iOS Safari / Android Chrome):** the UI was verified with headless Chromium emulation; network behaviour was verified against the project's local fixture website. Real-world sites vary in blocking, MIME types and markup.

## Project structure

```
grabber/
├── index.html              Vite entry HTML
├── public/favicon.svg
├── src/                    React 19 + TypeScript frontend
│   ├── App.tsx             page state, scan/selection/ZIP flow
│   ├── api.ts              typed API client
│   ├── categories.ts       filters and labels
│   ├── format.ts           byte formatting
│   ├── styles.css          mobile-first responsive styles
│   └── components/         Icons, ResultRow, PreviewDialog
├── server/                 Node.js + Express backend (ESM)
│   ├── index.js            production entry (loads .env, starts server)
│   ├── app.js              routes, headers, rate limits, error handling
│   ├── config.js           environment configuration
│   └── lib/
│       ├── address.js      public-address policy (IPv4/IPv6)
│       ├── safe-fetch.js   DNS-validated, IP-pinned HTTP(S) fetcher
│       ├── scan.js         Cheerio extraction, categories, variants
│       ├── names.js        filename sanitization, dedupe, Content-Disposition
│       ├── downloads.js    previews, item downloads, ZIP jobs, temp cleanup
│       ├── store.js        in-memory expiring scan store
│       ├── limiter.js      rate limiter + concurrency semaphore
│       ├── errors.js       AppError helpers
│       └── ids.js          random ID generation
├── test/
│   ├── unit.test.js        8 unit tests
│   ├── integration.test.js 10 integration tests
│   ├── support/            fixture server + app harness
│   └── fixtures/site/      HTML pages + generated media files
├── scripts/demo.js         dev-only demo against the fixture site
├── .env.example            every setting with defaults
├── Dockerfile / docker-compose.yml (optional)
├── LICENSE                 MIT
└── README.md
```

## Docker (optional)

```bash
docker build -t grabber .
docker run --rm -p 3000:3000 --tmpfs /tmp:size=3g grabber
# or: docker compose up --build
```

Open <http://localhost:3000>. The container sets `HOST=0.0.0.0`, so it is reachable from the host; keep it on trusted networks. The `--tmpfs /tmp:size=3g` mount keeps temporary files in RAM-backed storage and matches the default 2 GB `TEMP_MAX_BYTES` budget; use a volume instead if you prefer disk.

> The Docker files are provided as a convenience and were **not built or run** in the environment where this project was developed (no Docker there). Treat them as untested.

## Hosting, bandwidth and courtesy

Grabber fetches files **through your server**, then streams them to your browser. That means your server pays for both the inbound transfer from the source site and the outbound transfer to you. A ZIP does not shrink the data — it stores files without compression — so a 1 GB selection is roughly 1 GB in, 1 GB out. Keep `BATCH_MAX_BYTES`, `TEMP_MAX_BYTES` and `DOWNLOAD_RATE_LIMIT` at sensible values, especially on small VPS or Termux devices, and make sure the temp disk has room for `TEMP_MAX_BYTES`.

Only download files you have the right to download, and be considerate of the sites you fetch from. Grabber sends a plain User-Agent and no browser cookies; it does not bypass logins, paywalls or technical access controls.

## License

MIT — see [LICENSE](./LICENSE).

> **Note for the publisher:** the MIT copyright line currently reads `Copyright (c) 2026 [COPYRIGHT HOLDER]`. Replace `[COPYRIGHT HOLDER]` with your name or organization before publishing.
