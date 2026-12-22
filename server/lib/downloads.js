import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import { AppError, isAbortError, toAppError } from './errors.js';
import { newId } from './ids.js';
import {
  NameAllocator,
  archiveName,
  filenameFromContentDisposition,
  formatBytes,
  hasExtension,
  sanitizeFilename,
} from './names.js';
import { parseContentLength, parseContentType } from './safe-fetch.js';
import { Semaphore } from './limiter.js';

const MIME_BY_EXTENSION = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/opus',
  pdf: 'application/pdf',
  zip: 'application/zip',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  vtt: 'text/vtt',
  srt: 'application/x-subrip',
};

export function mimeForName(name) {
  const match = /\.([a-z0-9]{1,12})$/i.exec(String(name || ''));
  return match ? MIME_BY_EXTENSION[match[1].toLowerCase()] || null : null;
}

export function contentDisposition(name, type = 'attachment') {
  const safe = sanitizeFilename(name, 'file');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function statusReason(status) {
  if (status === 401 || status === 403) return `The source website declined the request (HTTP ${status}).`;
  if (status === 404 || status === 410) return `The file is no longer available (HTTP ${status}).`;
  if (status === 429) return 'The source website rate-limited Grabber (HTTP 429). Try again later.';
  if (status >= 500) return `The source website had a server error (HTTP ${status}).`;
  return `The source website returned HTTP ${status}.`;
}

function pickVariant(item, variantId) {
  if (item.variants && item.variants.length > 0) {
    if (variantId) {
      const match = item.variants.find((variant) => variant.id === variantId);
      if (!match) throw new AppError('variant_not_found', 'That file version is not part of this scan.', { status: 404 });
      return match.url;
    }
    return item.variants[0].url;
  }
  return item.url;
}

export class DownloadService {
  /**
   * @param {{config: ReturnType<import('../config.js').loadConfig>, fetcher: import('./safe-fetch.js').SafeFetcher}} options
   */
  constructor({ config, fetcher }) {
    this.config = config;
    this.fetcher = fetcher;
    this.jobs = new Map();
    this.tempBytes = 0;
    this.tempRoot = path.join(config.tempDir, 'jobs');
    this.semaphore = new Semaphore(config.limits.downloadConcurrency);
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref?.();
  }

  createJob({ scan, selection }) {
    if (!Array.isArray(selection) || selection.length === 0) {
      throw new AppError('empty_selection', 'Select at least one file to download.');
    }
    if (selection.length > this.config.limits.batchMaxFiles) {
      throw new AppError(
        'too_many_files',
        `One ZIP can hold up to ${this.config.limits.batchMaxFiles} files.`,
        { status: 413, hint: 'Select fewer files and download the rest in a second ZIP.' },
      );
    }

    this.sweep();
    if (this.jobs.size >= this.config.zip.maxJobs) {
      throw new AppError('busy', 'Grabber is preparing too many downloads right now.', {
        status: 503,
        hint: 'Wait a moment and try again.',
        retryAfter: 10,
      });
    }

    const release = this.semaphore.acquireOrThrow();
    const job = {
      id: newId(),
      scanId: scan.id,
      state: 'preparing',
      total: selection.length,
      completed: 0,
      current: null,
      failures: [],
      entries: [],
      bytes: 0,
      dir: null,
      createdAt: Date.now(),
      expiresAt: Date.now() + this.config.zip.jobTtlMs,
      controller: new AbortController(),
      release,
      archiveName: archiveName(scan.hostname),
      filesCleaned: false,
      message: null,
    };
    this.jobs.set(job.id, job);
    job.promise = this.#run(job, selection).catch((error) => this.#fail(job, error));
    return job;
  }

  getJob(id) {
    if (typeof id !== 'string') return null;
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.state !== 'streaming' && job.expiresAt <= Date.now()) {
      this.#cleanupFiles(job).catch(() => {});
      this.#dispose(job);
      return null;
    }
    return job;
  }

  publicStatus(job) {
    return {
      jobId: job.id,
      state: job.state,
      total: job.total,
      completed: job.completed,
      current: job.current,
      bytes: job.bytes,
      archiveName: job.archiveName,
      failures: job.failures.slice(0, 50).map((failure) => ({ name: failure.name, reason: failure.reason })),
      message: job.message,
    };
  }

  async cancelJob(job) {
    if (job.state === 'preparing') {
      job.controller.abort();
      return;
    }
    if (job.state === 'ready' || job.state === 'error' || job.state === 'cancelled') {
      job.controller.abort();
      job.state = 'cancelled';
      job.message = 'Download cancelled.';
      await this.#cleanupFiles(job);
      this.#release(job);
      return;
    }
    if (job.state === 'streaming') {
      job.controller.abort();
      job.state = 'cancelled';
    }
  }

  async #run(job, selection) {
    try {
      await fsp.mkdir(this.tempRoot, { recursive: true, mode: 0o700 });
      job.dir = await fsp.mkdtemp(path.join(this.tempRoot, 'job-'));
      const allocator = new NameAllocator();

      for (const [index, entry] of selection.entries()) {
        if (job.controller.signal.aborted) {
          throw new AppError('cancelled', 'Download cancelled.', { status: 499 });
        }
        job.current = entry.item.name;
        const result = await this.#downloadOne({
          job,
          item: entry.item,
          url: entry.url,
          dir: job.dir,
          allocator,
        });
        if (result.ok) {
          job.entries.push(result.entry);
          job.bytes += result.size;
        } else {
          job.failures.push({ name: entry.item.name, reason: result.reason });
        }
        job.completed = index + 1;
        job.current = null;
      }

      if (job.controller.signal.aborted) {
        throw new AppError('cancelled', 'Download cancelled.', { status: 499 });
      }

      if (job.entries.length === 0) {
        job.state = 'error';
        job.message = this.#allFailedMessage(job);
        await this.#cleanupFiles(job);
        this.#release(job);
        return;
      }

      if (job.failures.length > 0) {
        const report = this.#buildReport(job);
        const reportName = allocator.allocate('download-report.txt');
        const reportPath = path.join(job.dir, 'report.txt');
        await fsp.writeFile(reportPath, report, 'utf8');
        const reportBytes = Buffer.byteLength(report);
        this.tempBytes += reportBytes;
        job.bytes += reportBytes;
        job.entries.push({ path: reportPath, name: reportName, report: true });
      }

      job.state = 'ready';
      job.readyAt = Date.now();
      job.expiresAt = Date.now() + this.config.zip.jobTtlMs;
    } catch (error) {
      const cancelled = isAbortError(error) || job.controller.signal.aborted || error?.code === 'cancelled';
      job.state = cancelled ? 'cancelled' : 'error';
      job.message = cancelled
        ? 'Download cancelled.'
        : toAppError(error, { message: 'Grabber could not prepare the ZIP. Try again.' }).message;
      await this.#cleanupFiles(job);
      this.#release(job);
    }
  }

  async #fail(job, error) {
    if (job.state === 'ready' || job.state === 'streaming') return;
    job.state = 'error';
    job.message = toAppError(error, { message: 'Grabber could not prepare the ZIP. Try again.' }).message;
    await this.#cleanupFiles(job);
    this.#release(job);
  }

  async #downloadOne({ job, item, url, dir, allocator }) {
    const limits = this.config.limits;
    const displayName = item.name;
    let upstream;
    try {
      ({ res: upstream } = await this.fetcher.open(url, {
        signal: job.controller.signal,
        timeoutMs: this.config.network.idleTimeoutMs,
      }));
    } catch (error) {
      if (isAbortError(error) || job.controller.signal.aborted) {
        throw new AppError('cancelled', 'Download cancelled.', { status: 499 });
      }
      return { ok: false, name: displayName, reason: toAppError(error).message };
    }

    const status = upstream.statusCode || 0;
    if (status >= 400) {
      upstream.resume();
      return { ok: false, name: displayName, reason: statusReason(status) };
    }

    const { mime } = parseContentType(upstream.headers['content-type']);
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      upstream.resume();
      return { ok: false, name: displayName, reason: 'The source returned a web page instead of a file.' };
    }

    const length = parseContentLength(upstream.headers['content-length']);
    if (length !== null && length > limits.fileMaxBytes) {
      upstream.destroy();
      return {
        ok: false,
        name: displayName,
        reason: `Larger than the ${formatBytes(limits.fileMaxBytes)} per-file limit.`,
      };
    }
    if (length !== null && job.bytes + length > limits.batchMaxBytes) {
      upstream.destroy();
      return {
        ok: false,
        name: displayName,
        reason: `Adding it would exceed the ${formatBytes(limits.batchMaxBytes)} batch limit.`,
      };
    }
    if (length !== null && this.tempBytes + length > limits.tempMaxBytes) {
      upstream.destroy();
      return {
        ok: false,
        name: displayName,
        reason: 'The server temporary storage limit was reached. Try a smaller selection.',
      };
    }

    let name = displayName;
    if (!hasExtension(name)) {
      const headerName = filenameFromContentDisposition(upstream.headers['content-disposition']);
      if (headerName && hasExtension(headerName)) name = headerName;
    }
    const finalName = allocator.allocate(name, 'file');

    const tmpPath = path.join(dir, `${newId()}.part`);
    const finalPath = path.join(dir, `${newId()}.bin`);
    let written = 0;
    const service = this;

    const guard = new Transform({
      transform(chunk, encoding, callback) {
        written += chunk.length;
        service.tempBytes += chunk.length;
        if (written > limits.fileMaxBytes) {
          callback(new AppError('too_large', `Larger than the ${formatBytes(limits.fileMaxBytes)} per-file limit.`, { status: 413 }));
          return;
        }
        if (job.bytes + written > limits.batchMaxBytes) {
          callback(new AppError('batch_too_large', `Adding it would exceed the ${formatBytes(limits.batchMaxBytes)} batch limit.`, { status: 413 }));
          return;
        }
        if (service.tempBytes > limits.tempMaxBytes) {
          callback(new AppError('temp_full', 'The server temporary storage limit was reached. Try a smaller selection.', { status: 507 }));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(upstream, guard, fs.createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 }));
    } catch (error) {
      service.tempBytes = Math.max(0, service.tempBytes - written);
      upstream.destroy();
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      if (isAbortError(error) || job.controller.signal.aborted) {
        throw new AppError('cancelled', 'Download cancelled.', { status: 499 });
      }
      return {
        ok: false,
        name: displayName,
        reason: error instanceof AppError ? error.message : 'The download was interrupted before the file finished.',
      };
    }

    if (length !== null && written !== length) {
      service.tempBytes = Math.max(0, service.tempBytes - written);
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      return { ok: false, name: displayName, reason: 'The source sent an incomplete file (size did not match Content-Length).' };
    }
    if (!upstream.complete) {
      service.tempBytes = Math.max(0, service.tempBytes - written);
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      return { ok: false, name: displayName, reason: 'The connection closed before the file finished downloading.' };
    }

    try {
      await fsp.rename(tmpPath, finalPath);
    } catch {
      service.tempBytes = Math.max(0, service.tempBytes - written);
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      return { ok: false, name: displayName, reason: 'The file could not be stored temporarily on the server.' };
    }

    return { ok: true, size: written, entry: { path: finalPath, name: finalName } };
  }

  #allFailedMessage(job) {
    const first = job.failures[0]?.reason;
    if (job.failures.some((failure) => /limit/i.test(failure.reason))) {
      return `None of the selected files could be downloaded within the configured limits. ${first || ''} Try a smaller file or a smaller selection.`.trim();
    }
    return `None of the selected files could be downloaded. ${first || 'The source website did not return any files.'}`.trim();
  }

  #buildReport(job) {
    const limitHit = job.failures.some((failure) => /limit/i.test(failure.reason));
    const lines = [
      'Grabber download report',
      `Archive: ${job.archiveName}`,
      `Created: ${new Date().toISOString()}`,
      `Selected: ${job.total}`,
      `Downloaded: ${job.entries.length}`,
      `Failed: ${job.failures.length}`,
      '',
      'Failed files:',
      ...job.failures.map((failure) => `- ${failure.name} — ${failure.reason}`),
      ...(limitHit ? ['', 'Tip: a smaller file or a smaller selection may fit within the configured limits.'] : []),
      '',
      'A file that failed or was interrupted is not included in this archive.',
    ];
    return `${lines.join('\n')}\n`;
  }

  async streamJob(job, res) {
    if (job.state !== 'ready') {
      throw new AppError('job_not_ready', 'This download is not ready yet.', { status: 409 });
    }
    job.state = 'streaming';
    job.expiresAt = Date.now() + this.config.zip.jobTtlMs;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(job.archiveName));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const archive = archiver('zip', { store: true });
    let settled = false;
    let failed = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      archive.destroy();
      await this.#cleanupFiles(job);
      this.#dispose(job);
    };

    const onClose = () => {
      if (!res.writableFinished && !failed) {
        failed = true;
        job.controller.abort();
        finish();
      }
    };
    res.once('close', onClose);

    archive.on('error', (error) => {
      failed = true;
      job.controller.abort();
      if (!res.headersSent) {
        res.destroy(error);
      } else {
        res.destroy();
      }
      finish();
    });

    archive.pipe(res);
    for (const entry of job.entries) {
      if (!fs.existsSync(entry.path)) {
        failed = true;
        archive.abort();
        res.destroy();
        await finish();
        return;
      }
      archive.file(entry.path, { name: entry.name });
    }

    try {
      await archive.finalize();
    } catch {
      failed = true;
      job.controller.abort();
      if (!res.writableFinished) res.destroy();
    } finally {
      res.off('close', onClose);
      await finish();
    }
  }

  /** Stream one selected item as an attachment. */
  async streamItem({ item, variantId, res, signal }) {
    const url = pickVariant(item, variantId);
    const limits = this.config.limits;
    const { res: upstream } = await this.fetcher.open(url, {
      signal,
      timeoutMs: this.config.network.idleTimeoutMs,
    });

    const status = upstream.statusCode || 0;
    if (status >= 400) {
      upstream.resume();
      throw new AppError('source_status', statusReason(status), { status: 502 });
    }
    const { mime } = parseContentType(upstream.headers['content-type']);
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      upstream.resume();
      throw new AppError('not_a_file', 'The source returned a web page instead of a file.', {
        status: 502,
        hint: 'This link may point to a player or viewer page, not a direct file.',
      });
    }

    const length = parseContentLength(upstream.headers['content-length']);
    if (length !== null && length > limits.fileMaxBytes) {
      upstream.destroy();
      throw new AppError(
        'too_large',
        `That file is larger than Grabber's ${formatBytes(limits.fileMaxBytes)} per-file limit.`,
        { status: 413 },
      );
    }

    let name = item.name;
    if (!hasExtension(name)) {
      const headerName = filenameFromContentDisposition(upstream.headers['content-disposition']);
      if (headerName && hasExtension(headerName)) name = headerName;
    }
    const safeName = sanitizeFilename(name, 'file');
    const contentType = mime || mimeForName(safeName) || 'application/octet-stream';

    res.status(200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', contentDisposition(safeName, 'attachment'));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (length !== null) res.setHeader('Content-Length', String(length));

    let written = 0;
    const fileMaxBytes = limits.fileMaxBytes;
    const guard = new Transform({
      transform(chunk, encoding, callback) {
        written += chunk.length;
        if (written > fileMaxBytes) {
          callback(new AppError('too_large', 'File exceeded the configured size limit.', { status: 413 }));
          return;
        }
        callback(null, chunk);
      },
    });

    const onClose = () => {
      upstream.destroy();
      guard.destroy();
    };
    res.once('close', onClose);
    try {
      await pipeline(upstream, guard, res);
    } catch {
      if (!res.writableEnded) res.destroy();
    } finally {
      res.off('close', onClose);
    }
  }

  /** Stream an image/audio/video preview, passing through a single Range request. */
  async streamPreview({ item, variantId, res, signal, range }) {
    if (!item.preview) {
      throw new AppError('preview_unsupported', 'This file type cannot be previewed here. Download it to open it.', { status: 415 });
    }
    const url = pickVariant(item, variantId);
    const { res: upstream } = await this.fetcher.open(url, {
      signal,
      timeoutMs: this.config.network.idleTimeoutMs,
      range: range || undefined,
    });

    const status = upstream.statusCode || 0;
    if (status === 416) {
      upstream.resume();
      res.status(416);
      if (upstream.headers['content-range']) res.setHeader('Content-Range', String(upstream.headers['content-range']));
      res.end();
      return;
    }
    if (status >= 400) {
      upstream.resume();
      throw new AppError('source_status', statusReason(status), { status: 502 });
    }

    const { mime } = parseContentType(upstream.headers['content-type']);
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      upstream.resume();
      throw new AppError('preview_unsupported', 'The source returned a web page instead of a previewable file.', { status: 415 });
    }
    const contentType = mime || mimeForName(item.name) || '';
    if (!/^(image|audio|video)\//.test(contentType)) {
      upstream.resume();
      throw new AppError('preview_unsupported', 'This file type cannot be previewed here. Download it to open it.', { status: 415 });
    }

    const length = parseContentLength(upstream.headers['content-length']);
    if (length !== null && length > this.config.limits.previewMaxBytes) {
      upstream.destroy();
      throw new AppError(
        'preview_too_large',
        `This preview is larger than the ${formatBytes(this.config.limits.previewMaxBytes)} preview limit.`,
        { status: 413, hint: 'Download the file instead.' },
      );
    }

    res.status(status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', contentDisposition(item.name, 'inline'));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Accept-Ranges', String(upstream.headers['accept-ranges'] || 'bytes'));
    if (length !== null) res.setHeader('Content-Length', String(length));
    if (upstream.headers['content-range']) res.setHeader('Content-Range', String(upstream.headers['content-range']));

    let written = 0;
    const previewMaxBytes = this.config.limits.previewMaxBytes;
    const guard = new Transform({
      transform(chunk, encoding, callback) {
        written += chunk.length;
        if (written > previewMaxBytes) {
          callback(new AppError('preview_too_large', 'Preview exceeded the configured limit.', { status: 413 }));
          return;
        }
        callback(null, chunk);
      },
    });
    const onClose = () => {
      upstream.destroy();
      guard.destroy();
    };
    res.once('close', onClose);
    try {
      await pipeline(upstream, guard, res);
    } catch (error) {
      if (process.env.GRABBER_DEBUG) console.error('[preview pipeline]', error);
      if (!res.writableEnded) res.destroy();
    } finally {
      res.off('close', onClose);
    }
  }

  async #cleanupFiles(job) {
    if (job.filesCleaned) return;
    job.filesCleaned = true;
    this.tempBytes = Math.max(0, this.tempBytes - job.bytes);
    if (job.dir) {
      const dir = job.dir;
      job.dir = null;
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  #release(job) {
    if (job.release) {
      job.release();
      job.release = null;
    }
  }

  #dispose(job) {
    this.jobs.delete(job.id);
    this.#release(job);
  }

  sweep() {
    const now = Date.now();
    for (const job of [...this.jobs.values()]) {
      if (job.state === 'streaming') continue;
      if (job.expiresAt <= now) {
        job.controller.abort();
        this.#cleanupFiles(job).catch(() => {});
        this.#dispose(job);
      }
    }
  }

  async shutdown() {
    clearInterval(this.timer);
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    for (const job of jobs) {
      job.controller.abort();
      this.#release(job);
    }
    await Promise.all(jobs.map((job) => this.#cleanupFiles(job).catch(() => {})));
  }
}
