import os from 'node:os';
import path from 'node:path';

const MB = 1024 * 1024;

function readInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function readList(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Load configuration from environment variables.
 * `overrides` is used by the test harness only (it is never read from the
 * environment) so production network protections cannot be relaxed by a
 * stray variable.
 */
export function loadConfig({ env = process.env, overrides = {} } = {}) {
  const config = {
    host: (env.HOST || '127.0.0.1').trim(),
    port: readInt(env, 'PORT', 3000, { min: 1, max: 65535 }),
    logRequests:
      env.LOG_REQUESTS !== undefined && env.LOG_REQUESTS !== ''
        ? env.LOG_REQUESTS === '1'
        : env.NODE_ENV !== 'test',
    serveStatic: true,

    network: {
      // Explicit ports only. Requests to any other port are rejected.
      allowedPorts: readList(env, 'FETCH_ALLOWED_PORTS', ['80', '443']).map((p) => {
        const port = Number(p);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('FETCH_ALLOWED_PORTS must be a comma-separated list of ports');
        }
        return port;
      }),
      maxRedirects: readInt(env, 'FETCH_MAX_REDIRECTS', 5, { min: 0, max: 10 }),
      connectTimeoutMs: readInt(env, 'FETCH_CONNECT_TIMEOUT_MS', 10000, { min: 1000 }),
      idleTimeoutMs: readInt(env, 'FETCH_IDLE_TIMEOUT_MS', 20000, { min: 1000 }),
      userAgent: (env.FETCH_USER_AGENT || 'Grabber/0.1 (self-hosted file finder)').trim(),
      // Test-only allow list, injected programmatically. Never set from env.
      allowPrivateHosts: [],
    },

    scan: {
      maxHtmlBytes: readInt(env, 'SCAN_MAX_HTML_BYTES', 4 * MB, { min: 1024 }),
      timeoutMs: readInt(env, 'SCAN_TIMEOUT_MS', 20000, { min: 1000 }),
      maxItems: readInt(env, 'SCAN_MAX_ITEMS', 200, { min: 1, max: 2000 }),
      ttlMs: readInt(env, 'SCAN_TTL_MS', 30 * 60 * 1000, { min: 60000 }),
      concurrency: readInt(env, 'SCAN_CONCURRENCY', 3, { min: 1, max: 20 }),
      rateLimit: readInt(env, 'SCAN_RATE_LIMIT', 12, { min: 1 }),
      rateWindowMs: 60 * 1000,
    },

    limits: {
      fileMaxBytes: readInt(env, 'FILE_MAX_BYTES', 200 * MB, { min: 1024 }),
      batchMaxBytes: readInt(env, 'BATCH_MAX_BYTES', 1024 * MB, { min: 1024 }),
      batchMaxFiles: readInt(env, 'BATCH_MAX_FILES', 50, { min: 1, max: 500 }),
      tempMaxBytes: readInt(env, 'TEMP_MAX_BYTES', 2 * 1024 * MB, { min: 1024 }),
      previewMaxBytes: readInt(env, 'PREVIEW_MAX_BYTES', 100 * MB, { min: 1024 }),
      downloadConcurrency: readInt(env, 'DOWNLOAD_CONCURRENCY', 4, { min: 1, max: 20 }),
      rateLimit: readInt(env, 'DOWNLOAD_RATE_LIMIT', 30, { min: 1 }),
      rateWindowMs: 60 * 1000,
    },

    zip: {
      jobTtlMs: readInt(env, 'ZIP_JOB_TTL_MS', 10 * 60 * 1000, { min: 60000 }),
      maxJobs: 40,
    },

    tempDir: env.GRABBER_TEMP_DIR || path.join(os.tmpdir(), 'grabber'),
    trustProxy: env.TRUST_PROXY === '1',
  };

  return {
    ...config,
    ...overrides,
    network: { ...config.network, ...(overrides.network || {}) },
    scan: { ...config.scan, ...(overrides.scan || {}) },
    limits: { ...config.limits, ...(overrides.limits || {}) },
    zip: { ...config.zip, ...(overrides.zip || {}) },
  };
}
