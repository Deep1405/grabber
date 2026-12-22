import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';
import { loadConfig } from '../../server/config.js';
import { createApp } from '../../server/app.js';
import { startFixtureServer } from './fixture-server.js';

/**
 * Start the real app against the fixture website. The only relaxed setting is
 * the programmatic test allow list for the fixture's own host and port; every
 * other destination stays blocked by the production policy.
 */
export async function startHarness(overrides = {}) {
  const fixture = await startFixtureServer();
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'grabber-test-'));
  const config = loadConfig({
    env: {},
    overrides: {
      logRequests: overrides.logRequests ?? false,
      tempDir,
      network: {
        allowedPorts: [80, 443, fixture.port],
        allowPrivateHosts: [{ host: '127.0.0.1', port: fixture.port }],
        connectTimeoutMs: 4000,
        idleTimeoutMs: 4000,
        ...(overrides.network || {}),
      },
      scan: {
        rateLimit: 10000,
        maxHtmlBytes: 200_000,
        timeoutMs: 8000,
        maxItems: 100,
        ...(overrides.scan || {}),
      },
      limits: {
        fileMaxBytes: 100_000,
        batchMaxBytes: 250_000,
        tempMaxBytes: 2_000_000,
        batchMaxFiles: 10,
        previewMaxBytes: 100_000,
        downloadConcurrency: 2,
        rateLimit: 10000,
        ...(overrides.limits || {}),
      },
      zip: { jobTtlMs: 60_000, ...(overrides.zip || {}) },
    },
  });

  const { app, services } = createApp({ config });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    fixture,
    config,
    app,
    services,
    server,
    baseUrl,
    tempDir,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      await services.close();
      await fixture.close();
      await fsp.rm(tempDir, { recursive: true, force: true });
    },
  };
}

export async function api(baseUrl, route, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { response, status: response.status, json, text };
}

export async function scanPage(harness, url, headers = {}) {
  const result = await api(harness.baseUrl, '/api/scan', { method: 'POST', body: { url }, headers });
  return result;
}

export async function scanOk(harness, url) {
  const result = await scanPage(harness, url);
  if (result.status !== 200) {
    throw new Error(`Scan failed (${result.status}): ${result.text}`);
  }
  return result.json.scan;
}

export async function waitForJob(harness, jobId, { timeoutMs = 15000 } = {}) {
  const started = Date.now();
  for (;;) {
    const result = await api(harness.baseUrl, `/api/zip/${jobId}`);
    if (result.status !== 200) {
      throw new Error(`Job status failed (${result.status}): ${result.text}`);
    }
    const job = result.json.job;
    if (job.state !== 'preparing') return job;
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for ZIP job');
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

export async function downloadZip(harness, scan, items) {
  const prepared = await api(harness.baseUrl, '/api/zip', {
    method: 'POST',
    body: { scanId: scan.id, items },
  });
  if (prepared.status !== 202) {
    return { prepareError: prepared.json?.error, status: prepared.status };
  }
  const job = await waitForJob(harness, prepared.json.job.jobId);
  if (job.state !== 'ready') return { job };
  const response = await fetch(`${harness.baseUrl}/api/zip/${job.jobId}/file`);
  if (response.status !== 200) {
    return { job, status: response.status, text: await response.text() };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const entries = await readZip(buffer);
  return { job, response, buffer, entries };
}

export function readZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zipfile) => {
      if (error) return reject(error);
      const entries = new Map();
      zipfile.on('error', reject);
      zipfile.on('end', () => resolve(entries));
      zipfile.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName)) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks));
            zipfile.readEntry();
          });
          stream.on('error', reject);
        });
      });
      zipfile.readEntry();
    });
  });
}

export async function listFilesRecursive(dir) {
  const results = [];
  async function walk(current) {
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else results.push(full);
    }
  }
  await walk(dir);
  return results;
}
