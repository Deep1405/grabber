import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { AppError, toAppError } from './lib/errors.js';
import { SafeFetcher, parseContentType, parseTargetUrl, readBodyLimited } from './lib/safe-fetch.js';
import { ExpiringStore } from './lib/store.js';
import { DownloadService } from './lib/downloads.js';
import { RateLimiter, Semaphore } from './lib/limiter.js';
import { buildDirectItem, extractItems } from './lib/scan.js';
import { formatBytes } from './lib/names.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(SERVER_DIR, '..', 'dist');

const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function publicItem(item) {
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    hostname: item.hostname,
    size: item.size,
    poster: item.poster,
    preview: item.preview,
    thumb: item.thumb,
    variants: item.variants ? item.variants.map((variant) => ({ id: variant.id, label: variant.label })) : null,
  };
}

function publicScan(scan, config) {
  return {
    id: scan.id,
    hostname: scan.hostname,
    title: scan.title,
    direct: scan.direct,
    truncated: scan.truncated,
    count: scan.items.length,
    expiresAt: scan.expiresAt,
    limits: {
      maxItems: config.scan.maxItems,
      batchMaxFiles: config.limits.batchMaxFiles,
      fileMaxBytes: config.limits.fileMaxBytes,
      batchMaxBytes: config.limits.batchMaxBytes,
    },
    items: scan.items.map(publicItem),
  };
}

function sourceStatusError(status) {
  let message;
  if (status === 401 || status === 403) message = `The source website declined the request (HTTP ${status}).`;
  else if (status === 404 || status === 410) message = `The source website could not find that page (HTTP ${status}).`;
  else if (status === 429) message = 'The source website is rate-limiting requests (HTTP 429). Try again in a little while.';
  else if (status >= 500) message = `The source website had a server error (HTTP ${status}). Try again later.`;
  else message = `The source website returned HTTP ${status}.`;
  return new AppError('source_status', message, {
    status: 502,
    hint: status === 401 || status === 403
      ? 'Some sites block automated requests or require a login. Grabber only reads public pages.'
      : undefined,
  });
}

/**
 * Build the Express application. Returns the app plus its services so tests
 * and the server entry point can clean up resources.
 */
export function createApp({ config = loadConfig(), fetcher } = {}) {
  const safeFetcher = fetcher || new SafeFetcher(config);
  const scanStore = new ExpiringStore({ ttlMs: config.scan.ttlMs, maxEntries: 200 });
  const downloads = new DownloadService({ config, fetcher: safeFetcher });
  const scanLimiter = new RateLimiter({ limit: config.scan.rateLimit, windowMs: config.scan.rateWindowMs });
  const downloadLimiter = new RateLimiter({ limit: config.limits.rateLimit, windowMs: config.limits.rateWindowMs });
  const scanSemaphore = new Semaphore(config.scan.concurrency);

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  if (config.logRequests) {
    app.use((req, res, next) => {
      const started = Date.now();
      // Capture the full path now: inside a mounted router (e.g. /api) req.url is
      // temporarily stripped of its prefix while the response is being sent.
      const path = req.path;
      res.on('finish', () => {
        // Log only the path: query strings can contain private tokens.
        console.log(`${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
      });
      next();
    });
  }

  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  function requireScan(scanId) {
    const scan = scanStore.get(scanId);
    if (!scan) {
      throw new AppError('scan_expired', 'This scan has expired. Scan the page again to refresh the file list.', {
        status: 410,
        hint: 'Your page address is still filled in, so you can scan again with one tap.',
      });
    }
    return scan;
  }

  function requireItem(scan, itemId) {
    const item = typeof itemId === 'string' ? scan.items.find((candidate) => candidate.id === itemId) : null;
    if (!item) {
      throw new AppError('item_not_found', 'That file is not part of this scan. Scan the page again and reselect your files.', { status: 404 });
    }
    return item;
  }

  function checkDownloadRate(req) {
    const result = downloadLimiter.check(req.ip || 'unknown');
    if (!result.allowed) {
      throw new AppError('rate_limited', 'Too many download requests. Give Grabber a short break.', {
        status: 429,
        hint: `Try again in about ${result.retryAfter} seconds.`,
        retryAfter: result.retryAfter,
      });
    }
  }

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, name: 'grabber', version: '0.1.0' });
  });

  app.post('/api/scan', route(async (req, res) => {
    const limit = scanLimiter.check(req.ip || 'unknown');
    if (!limit.allowed) {
      throw new AppError('rate_limited', 'Too many scans in a short time. Give Grabber a short break.', {
        status: 429,
        hint: `Try again in about ${limit.retryAfter} seconds.`,
        retryAfter: limit.retryAfter,
      });
    }

    const target = parseTargetUrl(req.body?.url, { allowedPorts: config.network.allowedPorts });
    const release = scanSemaphore.acquireOrThrow();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new AppError('timeout', 'The source page took too long to respond.', { status: 504 }));
    }, config.scan.timeoutMs);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);

    try {
      const { res: upstream, finalUrl } = await safeFetcher.open(target, {
        signal: controller.signal,
        timeoutMs: config.scan.timeoutMs,
      });

      const status = upstream.statusCode || 0;
      if (status >= 400) {
        upstream.resume();
        throw sourceStatusError(status);
      }

      const { mime } = parseContentType(upstream.headers['content-type']);
      const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml';

      if (!isHtml) {
        const directItem = buildDirectItem({ finalUrl: finalUrl.href, headers: upstream.headers });
        if (directItem) {
          upstream.destroy();
          const scan = scanStore.create({
            hostname: finalUrl.hostname,
            title: directItem.name,
            direct: true,
            truncated: false,
            items: [directItem],
          });
          res.json({ scan: publicScan(scan, config) });
          return;
        }
        const mightBeHtml = !mime || mime === 'application/octet-stream' || mime === 'text/plain';
        if (!mightBeHtml) {
          upstream.destroy();
          throw new AppError(
            'unsupported_link',
            'That link does not point to a supported file or web page.',
            {
              status: 415,
              hint: 'Grabber supports images, audio, video, PDF and Office documents, archives, subtitles and data files.',
            },
          );
        }
      }

      const body = await readBodyLimited(upstream, config.scan.maxHtmlBytes, {
        tooLargeMessage: `That page is larger than Grabber's ${formatBytes(config.scan.maxHtmlBytes)} scan limit.`,
      });
      const html = body.toString('utf8');
      const { items, truncated, title } = extractItems(html, finalUrl.href, { maxItems: config.scan.maxItems });
      const scan = scanStore.create({
        hostname: finalUrl.hostname,
        title,
        direct: false,
        truncated,
        items,
      });
      res.json({ scan: publicScan(scan, config) });
    } catch (error) {
      if (timedOut) {
        throw new AppError('timeout', 'The source page took too long to respond.', {
          status: 504,
          hint: 'Try again, or paste a more specific page address.',
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
      release();
    }
  }));

  app.get('/api/preview/:scanId/:itemId', route(async (req, res) => {
    const scan = requireScan(req.params.scanId);
    const item = requireItem(scan, req.params.itemId);
    const variantId = typeof req.query.v === 'string' ? req.query.v : undefined;
    const range = typeof req.headers.range === 'string' ? req.headers.range.trim() : undefined;
    if (range && !/^bytes=\d*-\d*$/.test(range)) {
      throw new AppError('invalid_range', 'Unsupported range request.', { status: 416 });
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      await downloads.streamPreview({ item, variantId, res, signal: controller.signal, range });
    } finally {
      res.off('close', onClose);
    }
  }));

  app.get('/api/item/:scanId/:itemId', route(async (req, res) => {
    checkDownloadRate(req);
    const scan = requireScan(req.params.scanId);
    const item = requireItem(scan, req.params.itemId);
    const variantId = typeof req.query.v === 'string' ? req.query.v : undefined;

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      await downloads.streamItem({ item, variantId, res, signal: controller.signal });
    } finally {
      res.off('close', onClose);
    }
  }));

  app.post('/api/zip', route(async (req, res) => {
    checkDownloadRate(req);
    const body = req.body || {};
    const scan = requireScan(body.scanId);
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new AppError('empty_selection', 'Select at least one file to download.');
    }

    const seen = new Set();
    const selection = [];
    for (const entry of body.items) {
      const itemId = typeof entry === 'string' ? entry : entry?.id;
      if (typeof itemId !== 'string' || seen.has(itemId)) continue;
      seen.add(itemId);
      const item = requireItem(scan, itemId);
      let variantId = typeof entry === 'object' && entry !== null ? entry.variant : undefined;
      let url = item.url;
      if (item.variants) {
        const variant = variantId ? item.variants.find((candidate) => candidate.id === variantId) : item.variants[0];
        if (!variant) {
          throw new AppError('variant_not_found', 'One of the selected file versions is no longer part of this scan. Scan again and reselect.', { status: 404 });
        }
        url = variant.url;
      } else {
        variantId = undefined;
      }
      selection.push({ item, url, variantId });
    }
    if (selection.length === 0) {
      throw new AppError('empty_selection', 'Select at least one file to download.');
    }

    const job = downloads.createJob({ scan, selection });
    res.status(202).json({ job: downloads.publicStatus(job) });
  }));

  app.get('/api/zip/:jobId', route(async (req, res) => {
    const job = downloads.getJob(req.params.jobId);
    if (!job) {
      throw new AppError('job_expired', 'This download expired before it was saved. Select the files and try again.', { status: 410 });
    }
    res.json({ job: downloads.publicStatus(job) });
  }));

  app.get('/api/zip/:jobId/file', route(async (req, res) => {
    const job = downloads.getJob(req.params.jobId);
    if (!job) {
      throw new AppError('job_expired', 'This download expired before it was saved. Select the files and try again.', { status: 410 });
    }
    if (job.state === 'error') {
      throw new AppError('job_failed', job.message || 'None of the selected files could be downloaded.', { status: 502 });
    }
    if (job.state === 'cancelled') {
      throw new AppError('job_cancelled', 'This download was cancelled.', { status: 410 });
    }
    if (job.state !== 'ready') {
      throw new AppError('job_not_ready', 'The ZIP is still being prepared. Try again in a moment.', { status: 409 });
    }
    await downloads.streamJob(job, res);
  }));

  app.post('/api/zip/:jobId/cancel', route(async (req, res) => {
    const job = downloads.getJob(req.params.jobId);
    if (!job) {
      res.json({ cancelled: true });
      return;
    }
    await downloads.cancelJob(job);
    res.json({ cancelled: true, job: downloads.publicStatus(job) });
  }));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'That API route does not exist.' } });
  });

  // Production frontend: compiled Vite assets served by the same server.
  const indexFile = path.join(DIST_DIR, 'index.html');
  app.use(express.static(DIST_DIR, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (fs.existsSync(indexFile)) {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexFile);
      return;
    }
    res.status(503).type('text/plain; charset=utf-8').send(
      'Grabber API is running, but the frontend has not been built yet. Run "pnpm build" and restart, or use "pnpm dev" for development.',
    );
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    let appError;
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
      appError = new AppError('invalid_request', 'The request body was not valid.', { status: 400 });
    } else {
      appError = toAppError(error);
    }
    const status = appError.status >= 400 && appError.status < 600 ? appError.status : 500;
    if (status >= 500 && config.logRequests) {
      console.error(`[error] ${appError.code}: ${error?.stack || error?.message || error}`);
    }
    if (appError.retryAfter) res.setHeader('Retry-After', String(appError.retryAfter));
    res.status(status).json({
      error: {
        code: appError.code,
        message: status === 500 && !appError.expose ? 'Something went wrong on the Grabber server.' : appError.message,
        ...(appError.hint ? { hint: appError.hint } : {}),
      },
    });
  });

  return {
    app,
    services: {
      fetcher: safeFetcher,
      scanStore,
      downloads,
      scanLimiter,
      downloadLimiter,
      async close() {
        scanStore.stop();
        await downloads.shutdown();
      },
    },
  };
}
