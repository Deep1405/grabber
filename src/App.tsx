import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  cancelJob,
  fetchJob,
  itemDownloadUrl,
  prepareZip,
  previewUrl,
  scanUrl,
  zipDownloadUrl,
} from './api';
import { CATEGORY_ORDER, FILTERS, filterLabel } from './categories';
import { formatBytes } from './format';
import type { ApiErrorPayload, FilterValue, Item, JobStatus, Scan, ScanLimits } from './types';
import { PreviewDialog } from './components/PreviewDialog';
import { ResultRow } from './components/ResultRow';
import { Icon, LogoMark } from './components/Icons';

type ScanPhase = 'idle' | 'scanning' | 'ready' | 'error';

type DownloadPhase = 'idle' | 'preparing' | 'started' | 'error';

interface DownloadState {
  phase: DownloadPhase;
  jobId: string | null;
  total: number;
  completed: number;
  current: string | null;
  failures: Array<{ name: string; reason: string }>;
  message: string | null;
}

const IDLE_DOWNLOAD: DownloadState = {
  phase: 'idle',
  jobId: null,
  total: 0,
  completed: 0,
  current: null,
  failures: [],
  message: null,
};

const DEFAULT_LIMITS: ScanLimits = {
  maxItems: 200,
  batchMaxFiles: 50,
  fileMaxBytes: 200 * 1024 * 1024,
  batchMaxBytes: 1024 * 1024 * 1024,
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function describeError(error: unknown, fallback: string): ApiErrorPayload {
  if (error instanceof ApiRequestError) {
    return { code: error.code, message: error.message, hint: error.hint };
  }
  return { code: 'unknown_error', message: fallback };
}

function triggerBrowserDownload(jobId: string) {
  const link = document.createElement('a');
  link.href = zipDownloadUrl(jobId);
  link.download = '';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export default function App() {
  const [url, setUrl] = useState(() => {
    try {
      return window.localStorage.getItem('grabber:last-url') ?? '';
    } catch {
      return '';
    }
  });
  const [scannedUrl, setScannedUrl] = useState('');
  const [phase, setPhase] = useState<ScanPhase>('idle');
  const [scan, setScan] = useState<Scan | null>(null);
  const [error, setError] = useState<ApiErrorPayload | null>(null);
  const [expired, setExpired] = useState(false);

  const [filter, setFilter] = useState<FilterValue>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [variants, setVariants] = useState<Record<string, string>>({});
  const [previewItem, setPreviewItem] = useState<Item | null>(null);

  const [download, setDownload] = useState<DownloadState>(IDLE_DOWNLOAD);
  const [announcement, setAnnouncement] = useState('');

  const pollToken = useRef(0);
  const activeJobRef = useRef<string | null>(null);
  const scanToken = useRef(0);

  const announce = (message: string) => setAnnouncement(message);

  const stopActiveJob = () => {
    pollToken.current += 1;
    const jobId = activeJobRef.current;
    activeJobRef.current = null;
    if (jobId) void cancelJob(jobId).catch(() => {});
  };

  useEffect(() => {
    return () => {
      pollToken.current += 1;
      const jobId = activeJobRef.current;
      if (jobId) void cancelJob(jobId).catch(() => {});
    };
  }, []);

  // Mark the scan as expired when its server-side lifetime ends. Timers can be
  // delayed (background tabs, device sleep), so re-check when the tab regains focus.
  useEffect(() => {
    if (!scan) return;
    if (scan.expiresAt <= Date.now()) {
      setExpired(true);
      return;
    }
    let timer = 0;
    const schedule = () => {
      const remaining = scan.expiresAt - Date.now();
      if (remaining <= 0) {
        setExpired(true);
        announce('This scan has expired. Scan the page again to refresh the file list.');
        return;
      }
      timer = window.setTimeout(schedule, remaining);
    };
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(timer);
      schedule();
    };
    schedule();
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [scan]);

  async function runScan(rawUrl: string) {
    const input = rawUrl.trim();
    const token = ++scanToken.current;
    stopActiveJob();
    setScan(null);
    setSelected(new Set());
    setVariants({});
    setFilter('all');
    setQuery('');
    setExpired(false);
    setPreviewItem(null);
    setDownload(IDLE_DOWNLOAD);
    setError(null);

    if (!input) {
      setPhase('error');
      setError({
        code: 'invalid_url',
        message: 'Enter a webpage or file address to scan.',
        hint: 'Example: https://example.com/gallery',
      });
      announce('Enter a webpage or file address to scan.');
      return;
    }

    setPhase('scanning');
    announce('Scanning page…');
    try {
      const result = await scanUrl(input);
      if (scanToken.current !== token) return;
      setScan(result.scan);
      setScannedUrl(input);
      try {
        window.localStorage.setItem('grabber:last-url', input);
      } catch {
        /* storage may be unavailable (private mode) */
      }
      setPhase('ready');
      if (result.scan.items.length === 0) {
        announce('Scan finished. No direct file links were found on this page.');
      } else {
        announce(
          `Scan finished. Found ${result.scan.items.length} ${
            result.scan.items.length === 1 ? 'file' : 'files'
          } on ${result.scan.hostname}.`,
        );
      }
    } catch (caught) {
      if (scanToken.current !== token) return;
      const info = describeError(caught, 'The scan could not be completed. Please try again.');
      setError(info);
      setPhase('error');
      announce(`Scan failed. ${info.message}`);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runScan(url);
  }

  function handleScanAgain() {
    setUrl(scannedUrl);
    void runScan(scannedUrl);
  }

  const counts = useMemo(() => {
    const result: Record<string, number> = { all: scan?.items.length ?? 0 };
    for (const category of CATEGORY_ORDER) result[category] = 0;
    if (scan) {
      for (const item of scan.items) result[item.category] += 1;
    }
    return result;
  }, [scan]);

  const visibleItems = useMemo(() => {
    if (!scan) return [];
    const needle = query.trim().toLowerCase();
    return scan.items.filter((item) => {
      if (filter !== 'all' && item.category !== filter) return false;
      if (needle && !item.name.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [scan, filter, query]);

  const hiddenSelected = useMemo(() => {
    if (!selected.size) return 0;
    const visibleIds = new Set(visibleItems.map((item) => item.id));
    let hidden = 0;
    for (const id of selected) if (!visibleIds.has(id)) hidden += 1;
    return hidden;
  }, [selected, visibleItems]);

  // Pages that yield images or other files but no direct audio/video are often
  // player pages; explain that limit where the user is looking for video.
  const showMediaHint = Boolean(
    scan &&
      !scan.direct &&
      scan.items.length > 0 &&
      !scan.items.some((item) => item.category === 'video' || item.category === 'audio'),
  );

  function toggleItem(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectVisible() {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const item of visibleItems) next.add(item.id);
      return next;
    });
    announce(`Added ${visibleItems.length} visible ${visibleItems.length === 1 ? 'file' : 'files'} to the selection.`);
  }

  function clearSelection() {
    setSelected(new Set());
    announce('Selection cleared.');
  }

  function changeVariant(id: string, variantId: string) {
    setVariants((previous) => ({ ...previous, [id]: variantId }));
  }

  function handleExpired() {
    setExpired(true);
    setDownload(IDLE_DOWNLOAD);
    announce('This scan has expired. Scan the page again to refresh the file list.');
  }

  async function handleDownloadSelected() {
    if (!scan || selected.size === 0 || download.phase === 'preparing') return;
    const token = ++pollToken.current;
    const currentScan = scan;
    const items = currentScan.items
      .filter((item) => selected.has(item.id))
      .map((item) => ({
        id: item.id,
        ...(variants[item.id] ? { variant: variants[item.id] } : {}),
      }));
    if (items.length === 0) return;

    setDownload({ ...IDLE_DOWNLOAD, phase: 'preparing', total: items.length });
    announce(`Preparing download of ${items.length} ${items.length === 1 ? 'file' : 'files'}.`);

    try {
      const prepared = await prepareZip(currentScan.id, items);
      if (pollToken.current !== token) {
        void cancelJob(prepared.job.jobId).catch(() => {});
        return;
      }
      const jobId = prepared.job.jobId;
      activeJobRef.current = jobId;
      setDownload({
        ...IDLE_DOWNLOAD,
        phase: 'preparing',
        jobId,
        total: prepared.job.total,
        completed: prepared.job.completed,
        current: prepared.job.current,
      });

      let transientErrors = 0;
      for (;;) {
        await sleep(400);
        if (pollToken.current !== token) return;

        let job: JobStatus;
        try {
          const status = await fetchJob(jobId);
          job = status.job;
          transientErrors = 0;
        } catch (caught) {
          if (pollToken.current !== token) return;
          if (caught instanceof ApiRequestError && caught.code === 'scan_expired') {
            activeJobRef.current = null;
            handleExpired();
            return;
          }
          transientErrors += 1;
          if (transientErrors >= 3) throw caught;
          continue;
        }
        if (pollToken.current !== token) return;

        if (job.state === 'preparing') {
          setDownload((previous) => ({
            ...previous,
            total: job.total,
            completed: job.completed,
            current: job.current,
          }));
          continue;
        }

        if (job.state === 'ready') {
          activeJobRef.current = null;
          setDownload({
            ...IDLE_DOWNLOAD,
            phase: 'started',
            jobId: job.jobId,
            total: job.total,
            completed: job.total,
            failures: job.failures,
          });
          triggerBrowserDownload(job.jobId);
          announce('Download started. Check your browser downloads to open the ZIP.');
          return;
        }

        if (job.state === 'cancelled') {
          activeJobRef.current = null;
          setDownload(IDLE_DOWNLOAD);
          announce('Download cancelled.');
          return;
        }

        activeJobRef.current = null;
        setDownload({
          ...IDLE_DOWNLOAD,
          phase: 'error',
          failures: job.failures,
          message: job.message ?? 'None of the selected files could be downloaded.',
        });
        announce(`Download not prepared. ${job.message ?? ''}`.trim());
        return;
      }
    } catch (caught) {
      if (pollToken.current !== token) return;
      activeJobRef.current = null;
      if (caught instanceof ApiRequestError && caught.code === 'scan_expired') {
        handleExpired();
        return;
      }
      const info = describeError(caught, 'Grabber could not prepare the ZIP. Please try again.');
      setDownload({ ...IDLE_DOWNLOAD, phase: 'error', message: info.message });
      announce(`Download not prepared. ${info.message}`);
    }
  }

  function handleCancelDownload() {
    stopActiveJob();
    setDownload(IDLE_DOWNLOAD);
    announce('Download cancelled.');
  }

  function dismissDownload() {
    setDownload(IDLE_DOWNLOAD);
  }

  const limits = scan?.limits ?? DEFAULT_LIMITS;
  const showBar = Boolean(scan && phase === 'ready' && scan.items.length > 0);
  const canDownload = selected.size > 0 && !expired;

  const renderActionBar = () => {
    if (!scan) return null;

    if (download.phase === 'preparing') {
      const done = Math.min(download.completed, download.total);
      return (
        <div className="action-bar" role="region" aria-label="Download progress">
          <div className="action-inner">
            <div className="action-status">
              <span className="spinner" aria-hidden="true" />
              <div className="action-copy">
                <strong>Preparing download…</strong>
                <span className="action-sub">
                  {done} of {download.total} checked
                  {download.current ? ` · ${download.current}` : ''}
                </span>
              </div>
            </div>
            <button type="button" className="button ghost" onClick={handleCancelDownload}>
              Cancel
            </button>
          </div>
        </div>
      );
    }

    if (download.phase === 'started') {
      return (
        <div className="action-bar" role="region" aria-label="Download status">
          <div className="action-inner">
            <div className="action-status">
              <span className="status-icon ok" aria-hidden="true">
                <Icon name="check" size={18} />
              </span>
              <div className="action-copy">
                <strong>Download started</strong>
                <span className="action-sub">
                  {download.failures.length > 0
                    ? `${download.failures.length} ${
                        download.failures.length === 1 ? 'file' : 'files'
                      } could not be included — see download-report.txt in the ZIP.`
                    : 'Check your browser’s downloads to open the ZIP.'}
                </span>
              </div>
            </div>
            <button type="button" className="button ghost" onClick={dismissDownload}>
              Dismiss
            </button>
          </div>
        </div>
      );
    }

    if (download.phase === 'error') {
      return (
        <div className="action-bar" role="region" aria-label="Download status">
          <div className="action-inner">
            <div className="action-status">
              <span className="status-icon bad" aria-hidden="true">
                <Icon name="alert" size={18} />
              </span>
              <div className="action-copy">
                <strong>Download not prepared</strong>
                <span className="action-sub">{download.message}</span>
              </div>
            </div>
            <button type="button" className="button ghost" onClick={dismissDownload}>
              Dismiss
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="action-bar" role="region" aria-label="Download controls">
        <div className="action-inner">
          <div className="action-copy selection-summary">
            <strong>{selected.size} selected</strong>
            <span className="action-sub">
              {expired
                ? 'Scan expired — scan again'
                : selected.size === 0
                  ? 'Tick files above to build one ZIP'
                  : hiddenSelected > 0
                    ? `${hiddenSelected} hidden · included`
                    : 'Ready to pack into one ZIP'}
            </span>
          </div>
          <button
            type="button"
            className="button primary download-button"
            onClick={() => void handleDownloadSelected()}
            disabled={!canDownload}
          >
            <Icon name="download" size={18} />
            Download selected ({selected.size})
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <div className={`page${showBar ? ' has-results' : ''}`}>
        <header className="site-header">
          <div className="brand">
            <LogoMark />
            <div>
              <h1>Grabber</h1>
              <p>What files can I download from this webpage?</p>
            </div>
          </div>
          <span className="header-pill">
            <Icon name="shield" size={14} /> Free &amp; open source
          </span>
        </header>

        <main id="main">
          <p className="lede">
            Paste a page, see every file it offers, and save the ones you pick in a single ZIP.
          </p>

          <section className="scan-card" aria-labelledby="scan-heading">
            <h2 id="scan-heading" className="sr-only">
              Scan a webpage or direct file link
            </h2>
            <form className="scan-form" onSubmit={handleSubmit} noValidate>
              <label className="field-label" htmlFor="url-input">
                Page or file URL
              </label>
              <div className="input-row">
                <div className="input-wrap">
                  <span className="input-icon" aria-hidden="true">
                    <Icon name="link" size={18} />
                  </span>
                  <input
                    id="url-input"
                    className="url-input"
                    type="text"
                    inputMode="url"
                    autoComplete="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="https://example.com/gallery"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    aria-describedby="url-help"
                    aria-invalid={phase === 'error' ? true : undefined}
                    disabled={phase === 'scanning'}
                  />
                </div>
                <button type="submit" className="button primary scan-button" disabled={phase === 'scanning'}>
                  {phase === 'scanning' ? (
                    <>
                      <Icon name="spinner" size={18} className="spin" />
                      Scanning page…
                    </>
                  ) : (
                    <>
                      <Icon name="search" size={18} />
                      Find files
                    </>
                  )}
                </button>
              </div>
              <p id="url-help" className="field-help">
                Paste a public webpage or a direct file link. No <code>https://</code>? Grabber tries HTTPS.
              </p>
            </form>

            {phase === 'error' && error && (
              <div className="error-panel" role="alert">
                <span className="error-icon" aria-hidden="true">
                  <Icon name="alert" size={20} />
                </span>
                <div>
                  <p className="error-title">{error.message}</p>
                  {error.hint && <p className="error-hint">{error.hint}</p>}
                  {error.code !== 'invalid_url' && (
                    <div className="error-actions">
                      <button
                        type="button"
                        className="button small secondary"
                        onClick={() => void runScan(url)}
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {phase === 'scanning' && (
            <section className="state-panel" aria-label="Scan status">
              <span className="spinner dark" aria-hidden="true" />
              <div>
                <strong>Scanning page…</strong>
                <p>Reading the HTML and collecting direct file links. Only the page you pasted is read.</p>
              </div>
            </section>
          )}

          {phase === 'ready' && scan && scan.items.length === 0 && (
            <section className="empty-panel" aria-labelledby="empty-heading">
              <div className="empty-icon" aria-hidden="true">
                <Icon name="search" size={26} />
              </div>
              <h2 id="empty-heading">No direct file links were found on this page.</h2>
              <p className="empty-lede">
                If the files appear in a gallery or article, paste that page’s URL.
              </p>
              <div className="empty-notes">
                <p>
                  <strong>Media loaded by JavaScript.</strong> Some sites only add images, audio or video
                  after their own player script runs. Grabber reads the page’s HTML without running
                  scripts, so that media may not appear here.
                </p>
                <p>
                  <strong>Embedded players.</strong> An iframe, player webpage, poster image or streaming
                  playlist is not a downloadable MP4. If the page exposes a direct file link, Grabber
                  lists it.
                </p>
              </div>
            </section>
          )}

          {phase === 'ready' && scan && scan.items.length > 0 && (
            <section className="results-section" aria-labelledby="results-heading">
              {expired && (
                <div className="expired-banner" role="status">
                  <span className="expired-icon" aria-hidden="true">
                    <Icon name="info" size={18} />
                  </span>
                  <p>
                    This scan has expired. Scan the page again to refresh the file list and keep
                    downloading.
                  </p>
                  <button type="button" className="button small primary" onClick={handleScanAgain}>
                    Scan again
                  </button>
                </div>
              )}

              <div className="results-head">
                <div>
                  <h2 id="results-heading">
                    {scan.items.length === 1 ? '1 file' : `${scan.items.length} files`} on {scan.hostname}
                  </h2>
                  <p className="results-sub">
                    {scan.direct ? 'Direct file link' : 'Found on the page you pasted'}
                    {scan.truncated ? ` · showing the first ${scan.items.length}` : ''}
                  </p>
                </div>
                <div className="results-select">
                  <button
                    type="button"
                    className="button small secondary"
                    onClick={selectVisible}
                    disabled={visibleItems.length === 0}
                  >
                    Select visible
                  </button>
                  <button
                    type="button"
                    className="button small ghost"
                    onClick={clearSelection}
                    disabled={selected.size === 0}
                  >
                    Clear selection
                  </button>
                </div>
              </div>

              {scan.truncated && (
                <p className="notice">
                  <Icon name="info" size={16} />
                  This page listed more files than the scan limit of {scan.limits.maxItems}. Only the
                  first {scan.items.length} are shown.
                </p>
              )}

              {showMediaHint && (
                <p className="media-hint">
                  <Icon name="info" size={16} />
                  <span>
                    No direct video or audio files were found in this page’s HTML. Media loaded by
                    JavaScript or played inside an embedded player is not listed — Grabber does not
                    run scripts or extract streaming playlists.
                  </span>
                </p>
              )}

              <div className="toolbar">
                <div className="search-field">
                  <span className="search-icon" aria-hidden="true">
                    <Icon name="search" size={17} />
                  </span>
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search filenames"
                    aria-label="Search filenames"
                  />
                </div>
                <div className="filters" role="group" aria-label="Filter results by file type">
                  {FILTERS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`chip${filter === option.value ? ' is-active' : ''}`}
                      aria-pressed={filter === option.value}
                      onClick={() => setFilter(option.value)}
                    >
                      {option.label}
                      <span className="chip-count">{counts[option.value] ?? 0}</span>
                    </button>
                  ))}
                </div>
              </div>

              {visibleItems.length === 0 ? (
                <div className="empty-filter">
                  <p>
                    No files match{query.trim() ? ` “${query.trim()}”` : ''}
                    {filter !== 'all' ? ` in ${filterLabel(filter)}` : ''}.
                  </p>
                  <button
                    type="button"
                    className="button small secondary"
                    onClick={() => {
                      setFilter('all');
                      setQuery('');
                    }}
                  >
                    Show all files
                  </button>
                </div>
              ) : (
                <ul className="results-list" aria-labelledby="results-heading">
                  {visibleItems.map((item) => {
                    const variantId = item.variants ? variants[item.id] ?? item.variants[0].id : undefined;
                    return (
                      <ResultRow
                        key={item.id}
                        item={item}
                        checked={selected.has(item.id)}
                        activeVariantId={variantId}
                        previewSrc={previewUrl(scan.id, item.id, variantId)}
                        downloadUrl={itemDownloadUrl(scan.id, item.id, variantId)}
                        onToggle={toggleItem}
                        onVariantChange={changeVariant}
                        onPreview={setPreviewItem}
                      />
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          <details className="info-panel">
            <summary>
              <span className="info-summary-icon" aria-hidden="true">
                <Icon name="info" size={17} />
              </span>
              How Grabber works &amp; current limits
            </summary>
            <div className="info-grid">
              <div>
                <h3>What it finds</h3>
                <p>
                  Files exposed by the page you paste: images, audio, video, PDF and Office documents,
                  archives, subtitles and data files. Grabber reads only that page and does not crawl the
                  rest of the site.
                </p>
              </div>
              <div>
                <h3>What it cannot see</h3>
                <p>
                  Media that only appears after the source page runs its own JavaScript player, content
                  behind an embedded player or iframe, and streaming playlists. Grabber does not log in,
                  handle DRM or bypass access controls.
                </p>
              </div>
              <div>
                <h3>Current limits</h3>
                <p>
                  Up to {limits.maxItems} results per scan, {formatBytes(limits.fileMaxBytes)} per file,{' '}
                  {formatBytes(limits.batchMaxBytes)} per ZIP and {limits.batchMaxFiles} files per ZIP.
                  Unknown sizes are allowed and checked while downloading. Scans are kept in memory for a
                  limited time and then expire; no files are stored after a ZIP finishes.
                </p>
              </div>
              <div>
                <h3>Privacy &amp; safety</h3>
                <p>
                  Only public HTTP and HTTPS addresses are fetched; local, private and reserved network
                  addresses are blocked. Your browser cookies and credentials are never forwarded to source
                  sites. No accounts, analytics, tracking or database.
                </p>
              </div>
            </div>
          </details>
        </main>

        <footer className="site-footer">
          <p>
            <strong>Grabber</strong> is free and open-source software under the MIT License. Files are
            fetched by the Grabber server you run, not by a public CORS proxy or a hosted service.
          </p>
        </footer>
      </div>

      {showBar && renderActionBar()}

      {previewItem && scan && (
        <PreviewDialog
          key={`${previewItem.id}:${variants[previewItem.id] ?? ''}`}
          item={previewItem}
          previewSrc={previewUrl(
            scan.id,
            previewItem.id,
            previewItem.variants ? variants[previewItem.id] ?? previewItem.variants[0].id : undefined,
          )}
          downloadUrl={itemDownloadUrl(
            scan.id,
            previewItem.id,
            previewItem.variants ? variants[previewItem.id] ?? previewItem.variants[0].id : undefined,
          )}
          onClose={() => setPreviewItem(null)}
        />
      )}

      <div className="sr-only" aria-live="polite" role="status">
        {announcement}
      </div>
    </>
  );
}
