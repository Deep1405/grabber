import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { AppError, isAbortError, toAppError } from './errors.js';
import { isLoopbackAddress, isPublicAddress, parseIp } from './address.js';

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * Accept a user-entered address. A missing scheme is tried as HTTPS.
 * Only http(s), no embedded credentials, and only configured ports.
 */
export function parseTargetUrl(input, { base, allowedPorts = [80, 443] } = {}) {
  if (typeof input !== 'string') {
    throw new AppError('invalid_url', 'Enter a webpage or file address to scan.');
  }
  let raw = input.trim();
  if (!raw) {
    throw new AppError('invalid_url', 'Enter a webpage or file address to scan.');
  }
  if (raw.length > 4096) {
    throw new AppError('invalid_url', 'That address is too long.');
  }

  if (!base) {
    if (!/^https?:\/\//i.test(raw)) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        throw new AppError('unsupported_scheme', 'Grabber can only open HTTP and HTTPS addresses.', {
          hint: 'Use a link that starts with http:// or https://.',
        });
      }
      raw = `https://${raw}`;
    }
  }

  let url;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    throw new AppError('invalid_url', 'That does not look like a valid web address.', {
      hint: 'Example: https://example.com/gallery',
    });
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError('unsupported_scheme', 'Grabber can only open HTTP and HTTPS addresses.');
  }
  if (url.username || url.password) {
    throw new AppError('credentials_in_url', 'Remove the username and password from the address.', {
      hint: 'Grabber does not accept addresses with embedded credentials.',
    });
  }
  if (!url.hostname) {
    throw new AppError('invalid_url', 'That address is missing a website name.');
  }
  if (url.port) {
    const port = Number(url.port);
    if (!allowedPorts.includes(port)) {
      throw new AppError('port_not_allowed', `Grabber only connects to the standard web ports (${allowedPorts.join(', ')}) by default.`, {
        hint: 'This is a safety limit for self-hosted servers. FETCH_ALLOWED_PORTS can add ports you trust.',
      });
    }
  }
  return url;
}

export function parseContentType(value) {
  const [mime = '', ...params] = String(value || '').split(';');
  return {
    mime: mime.trim().toLowerCase(),
    params: params.join(';').trim(),
  };
}

export function parseContentLength(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export class SafeFetcher {
  /**
   * @param {ReturnType<import('../config.js').loadConfig>} config
   */
  constructor(config) {
    this.config = config;
    this.dnsLookup = config.dnsLookup || dns.promises.lookup;
  }

  isTestAllowedHost(url) {
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return (this.config.network.allowPrivateHosts || []).some(
      (entry) => String(entry.host).toLowerCase() === url.hostname.toLowerCase() && Number(entry.port) === port,
    );
  }

  async resolveHost(hostname) {
    const literal = parseIp(hostname);
    if (literal) {
      return [{ address: literal.toString(), family: literal.kind() === 'ipv6' ? 6 : 4 }];
    }
    let results;
    try {
      results = await this.dnsLookup(hostname, { all: true, verbatim: true });
    } catch (error) {
      throw toAppError(error, {
        code: 'source_unreachable',
        status: 502,
        message: 'That website could not be found. Check the address and try again.',
      });
    }
    if (!Array.isArray(results)) results = [results];
    const addresses = results
      .map((entry) => ({
        address: typeof entry === 'string' ? entry : entry.address,
        family: typeof entry === 'string' ? (parseIp(entry)?.kind() === 'ipv6' ? 6 : 4) : entry.family,
      }))
      .filter((entry) => entry.address);
    if (addresses.length === 0) {
      throw new AppError('source_unreachable', 'That website could not be found. Check the address and try again.', { status: 502 });
    }
    return addresses;
  }

  /** Resolve a URL and verify every resolved address is safe to connect to. */
  async prepareTarget(url) {
    const addresses = await this.resolveHost(url.hostname);
    const testAllowed = this.isTestAllowedHost(url);
    for (const entry of addresses) {
      const allowed = isPublicAddress(entry.address) || (testAllowed && isLoopbackAddress(entry.address));
      if (!allowed) {
        throw new AppError(
          'blocked_destination',
          'Grabber can only fetch public internet addresses. Local, private and reserved addresses are blocked.',
          { status: 403, hint: 'Use a public webpage or file URL.' },
        );
      }
    }
    return { url, ...addresses[0] };
  }

  #request(target, { method, signal, timeoutMs, range }) {
    const isHttps = target.url.protocol === 'https:';
    const headers = {
      'user-agent': this.config.network.userAgent,
      accept: '*/*',
      'accept-encoding': 'identity',
      connection: 'close',
    };
    if (range) headers.range = range;

    const options = {
      method,
      hostname: target.url.hostname,
      port: target.url.port || (isHttps ? 443 : 80),
      path: `${target.url.pathname}${target.url.search}`,
      headers,
      agent: false,
      autoSelectFamily: false,
      signal,
      // Inactivity timeout: applies while connecting and while reading the body.
      timeout: timeoutMs,
      lookup: (hostname, lookupOptions, callback) => {
        if (lookupOptions && lookupOptions.all) {
          callback(null, [{ address: target.address, family: target.family }]);
        } else {
          callback(null, target.address, target.family);
        }
      },
    };
    if (isHttps && !parseIp(target.url.hostname)) {
      // SNI / certificate verification uses the hostname, not the pinned IP.
      options.servername = target.url.hostname;
    }

    return new Promise((resolve, reject) => {
      const request = (isHttps ? https : http).request(options, (response) => resolve({ response, request }));
      request.on('timeout', () => {
        request.destroy(Object.assign(new Error('The source website took too long to respond.'), { code: 'GRABBER_TIMEOUT' }));
      });
      request.on('error', reject);
      request.end();
    });
  }

  /**
   * Open a URL with the shared outbound policy: validate scheme, credentials,
   * port, DNS answers and every redirect; pin the socket to a checked address.
   * @returns {Promise<{res: import('node:http').IncomingMessage, finalUrl: URL}>}
   */
  async open(input, options = {}) {
    const {
      signal,
      method = 'GET',
      timeoutMs = this.config.network.idleTimeoutMs,
      maxRedirects = this.config.network.maxRedirects,
      range,
      allowedPorts = this.config.network.allowedPorts,
    } = options;

    let current = input instanceof URL ? parseTargetUrl(input.href, { allowedPorts }) : parseTargetUrl(input, { allowedPorts });
    let redirects = 0;

    for (;;) {
      if (signal?.aborted) {
        throw new AppError('cancelled', 'The request was cancelled.', { status: 499 });
      }
      const target = await this.prepareTarget(current);

      const controller = new AbortController();
      const onAbort = () => controller.abort(signal.reason ?? new Error('aborted'));
      signal?.addEventListener('abort', onAbort, { once: true });
      const headerTimer = setTimeout(() => {
        controller.abort(new AppError('timeout', 'The source website took too long to respond.', { status: 504 }));
      }, this.config.network.connectTimeoutMs);

      let response;
      try {
        ({ response } = await this.#request(target, {
          method,
          signal: controller.signal,
          timeoutMs,
          range,
        }));
      } catch (error) {
        clearTimeout(headerTimer);
        signal?.removeEventListener('abort', onAbort);
        if (controller.signal.aborted) {
          const reason = controller.signal.reason;
          if (reason instanceof AppError) throw reason;
          throw new AppError('cancelled', 'The request was cancelled.', { status: 499 });
        }
        throw toAppError(error);
      }
      clearTimeout(headerTimer);

      response.once('close', () => signal?.removeEventListener('abort', onAbort));

      const status = response.statusCode || 0;
      if (REDIRECT_STATUS.has(status) && response.headers.location) {
        response.resume();
        signal?.removeEventListener('abort', onAbort);
        redirects += 1;
        if (redirects > maxRedirects) {
          throw new AppError('too_many_redirects', 'The source website redirected too many times.', {
            status: 502,
            hint: 'Try the final page address instead.',
          });
        }
        try {
          current = parseTargetUrl(response.headers.location, {
            base: target.url.href,
            allowedPorts,
          });
        } catch (error) {
          throw error instanceof AppError
            ? error
            : new AppError('invalid_redirect', 'The source website redirected to an address Grabber cannot open.', { status: 502 });
        }
        continue;
      }

      return { res: response, finalUrl: target.url };
    }
  }
}

/** Read a response body with a hard byte limit and truncation detection. */
export async function readBodyLimited(res, maxBytes, { tooLargeMessage } = {}) {
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of res) {
      total += chunk.length;
      if (total > maxBytes) {
        res.destroy();
        throw new AppError(
          'too_large',
          tooLargeMessage || `The page is larger than Grabber's ${Math.round(maxBytes / 1024)} KB scan limit.`,
          { status: 413, hint: 'Paste a smaller page address, or open the file directly.' },
        );
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isAbortError(error)) throw new AppError('cancelled', 'The request was cancelled.', { status: 499 });
    throw toAppError(error);
  }
  if (!res.complete) {
    throw new AppError('truncated_response', 'The source website closed the connection before the page finished loading.', { status: 502 });
  }
  return Buffer.concat(chunks, total);
}
