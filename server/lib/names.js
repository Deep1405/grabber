const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME_LENGTH = 120;

/**
 * Turn untrusted text into a safe single-segment filename.
 * Removes control characters, path separators, Windows-illegal characters,
 * leading dots and trailing dots/spaces, and avoids reserved device names.
 */
export function sanitizeFilename(input, fallback = 'file') {
  // Normalise separators and keep only the final path segment, so traversal
  // sequences such as "../../etc/passwd" collapse to "passwd".
  const flattened = String(input ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\\/g, '/');
  const segments = flattened
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..');
  let name = (segments.pop() || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .trim();

  if (!name) name = fallback;

  const lastDot = name.lastIndexOf('.');
  let base = lastDot > 0 ? name.slice(0, lastDot) : name;
  let ext = lastDot > 0 ? name.slice(lastDot) : '';
  if (ext.length > 16) {
    base = name;
    ext = '';
  }
  base = base.slice(0, MAX_NAME_LENGTH - ext.length) || fallback;
  name = base + ext;

  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  return name;
}

export function hasExtension(name) {
  const base = String(name || '').split('/').pop() || '';
  return /\.[a-z0-9]{1,12}$/i.test(base);
}

/** Derive a readable filename from a URL path, without inventing an extension. */
export function filenameFromUrl(url) {
  let parsed;
  try {
    parsed = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return 'file';
  }
  const segment = parsed.pathname.split('/').filter(Boolean).pop();
  if (!segment) return sanitizeFilename(parsed.hostname, 'file');
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  return sanitizeFilename(decoded, parsed.hostname);
}

/** Parse a Content-Disposition filename, including RFC 5987 filename*. */
export function filenameFromContentDisposition(header) {
  if (!header || typeof header !== 'string') return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended) {
    try {
      const value = decodeURIComponent(extended[2].trim().replace(/^"|"$/g, ''));
      if (value) return value;
    } catch {
      /* fall through to the plain filename */
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  if (plain) {
    const value = (plain[1] ?? plain[2] ?? '').trim();
    if (value) return value;
  }
  return null;
}

/**
 * Allocate unique names case-insensitively: photo.jpg, photo-2.jpg, photo-3.jpg.
 * Extension is preserved when a suffix is added.
 */
export class NameAllocator {
  constructor() {
    this.used = new Set();
  }

  has(name) {
    return this.used.has(name.toLowerCase());
  }

  allocate(desired, fallback = 'file') {
    const safe = sanitizeFilename(desired, fallback);
    if (!this.has(safe)) {
      this.used.add(safe.toLowerCase());
      return safe;
    }
    const dot = safe.lastIndexOf('.');
    const base = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : '';
    for (let i = 2; i < 10000; i += 1) {
      const candidate = `${base}-${i}${ext}`;
      if (!this.has(candidate)) {
        this.used.add(candidate.toLowerCase());
        return candidate;
      }
    }
    const fallbackName = `${base}-${Date.now()}${ext}`;
    this.used.add(fallbackName.toLowerCase());
    return fallbackName;
  }
}

export function archiveName(hostname, date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  const host = sanitizeFilename(String(hostname || 'site').replace(/^www\./i, ''), 'site');
  return `grabber-${host}-${day}.zip`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
