import * as cheerio from 'cheerio';
import { newId } from './ids.js';
import { filenameFromContentDisposition, filenameFromUrl, hasExtension, sanitizeFilename } from './names.js';
import { parseContentLength } from './safe-fetch.js';

const EXTENSIONS = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif', 'jxl'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv', 'mpeg', 'mpg', '3gp'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'wma', 'aiff', 'aif'],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'txt', 'md', 'epub'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst'],
  subtitle: ['srt', 'vtt', 'ass', 'ssa', 'sub', 'sbv'],
  data: ['csv', 'json', 'xml', 'yaml', 'yml', 'tsv', 'geojson', 'ndjson', 'jsonl', 'parquet', 'sqlite', 'db', 'kml', 'gpx', 'ics', 'vcf'],
};

const EXTENSION_MAP = new Map();
for (const [category, list] of Object.entries(EXTENSIONS)) {
  for (const extension of list) EXTENSION_MAP.set(extension, category);
}

const CATEGORY_ORDER = ['image', 'video', 'audio', 'document', 'archive', 'subtitle', 'data'];
const PREVIEWABLE = new Set(['image', 'video', 'audio']);

export function categoryFromExtension(name) {
  const match = /\.([a-z0-9]{1,12})$/i.exec(String(name || ''));
  return match ? EXTENSION_MAP.get(match[1].toLowerCase()) ?? null : null;
}

export function categoryFromMime(mime) {
  const value = String(mime || '').split(';')[0].trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('image/')) return 'image';
  if (value.startsWith('video/')) return 'video';
  if (value.startsWith('audio/')) return 'audio';
  if (value === 'application/pdf') return 'document';
  if (value.startsWith('text/') && /(^|\/)(csv|plain|markdown)$/.test(value)) {
    return value === 'text/csv' ? 'data' : 'document';
  }
  if (/^(application\/(json|xml|x-yaml|yaml|geo\+json|ndjson|x-ndjson|sqlite3?|vnd\.google\.earth\.kml|gpx\+xml))$/.test(value)) return 'data';
  if (/^(application\/(zip|x-zip-compressed|x-rar-compressed|vnd\.rar|x-7z-compressed|gzip|x-gzip|x-tar|x-bzip2|x-xz))$/.test(value)) return 'archive';
  if (/^(application\/(msword|vnd\.ms-|vnd\.openxmlformats-officedocument|vnd\.oasis\.opendocument|rtf|epub\+zip))/.test(value)) return 'document';
  if (value === 'text/vtt' || value === 'application/x-subrip' || value === 'application/ttml+xml') return 'subtitle';
  return null;
}

function resolveUrl(raw, baseUrl) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.startsWith('#')) return null;
  if (/^(data|blob|javascript|mailto|tel|about|file|ftp):/i.test(value)) return null;
  let url;
  try {
    url = new URL(value, baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.hash = '';
  return url;
}

function parseSrcset(value) {
  if (!value) return [];
  const entries = [];
  for (const part of String(value).split(',')) {
    const bits = part.trim().split(/\s+/);
    const rawUrl = bits[0];
    if (!rawUrl || /^data:/i.test(rawUrl)) continue;
    const descriptor = bits[1] || '';
    let width = null;
    let density = null;
    const widthMatch = /^(\d+)w$/i.exec(descriptor);
    const densityMatch = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
    if (widthMatch) width = Number(widthMatch[1]);
    else if (densityMatch) density = Number(densityMatch[1]);
    entries.push({
      rawUrl,
      width,
      density,
      label: width ? `${width} px wide` : density ? `${density}×` : null,
    });
  }
  return entries;
}

function scoreEntry(entry) {
  if (entry.width) return entry.width;
  if (entry.density) return entry.density * 100;
  return 0;
}

function labelScore(label) {
  const width = /^(\d+)\s*px/.exec(label || '');
  if (width) return Number(width[1]);
  const density = /^(\d+(?:\.\d+)?)×$/.exec(label || '');
  if (density) return Number(density[1]) * 100;
  return 0;
}

function isSvgName(name) {
  return /\.svg$/i.test(name || '');
}

function makeItem({ entries, category, poster = false, nameHint = null, size = null, pageUrl }) {
  const unique = [];
  const indexByUrl = new Map();
  for (const entry of entries) {
    if (!entry?.url) continue;
    const href = entry.url.href;
    if (pageUrl && href === pageUrl) continue;
    if (indexByUrl.has(href)) {
      // Keep the sighting with the most informative descriptor (e.g. 1200w
      // beats the same URL repeated as a plain src fallback).
      const index = indexByUrl.get(href);
      if (scoreEntry(entry) > scoreEntry(unique[index])) unique[index] = entry;
      continue;
    }
    indexByUrl.set(href, unique.length);
    unique.push(entry);
  }
  if (unique.length === 0) return null;
  unique.sort((a, b) => scoreEntry(b) - scoreEntry(a));

  const primary = unique[0];
  let name = nameHint && hasExtension(nameHint) ? sanitizeFilename(nameHint) : filenameFromUrl(primary.url);
  if (!hasExtension(name) && nameHint && hasExtension(nameHint)) name = sanitizeFilename(nameHint);

  const variants = unique.map((entry, index) => ({
    id: newId(),
    url: entry.url.href,
    label: entry.label || (index === 0 ? 'Original' : `Variant ${index + 1}`),
  }));

  return {
    id: newId(),
    name,
    category,
    hostname: primary.url.hostname,
    size: Number.isSafeInteger(size) && size >= 0 ? size : null,
    poster: Boolean(poster),
    url: primary.url.href,
    variants: variants.length > 1 ? variants : null,
    preview: PREVIEWABLE.has(category) && !isSvgName(name),
    thumb: category === 'image' && !isSvgName(name),
  };
}

/**
 * Extract downloadable files from a page. Only this page is inspected.
 * @param {string} html
 * @param {string} pageUrl final URL after redirects
 * @param {{maxItems?: number}} [options]
 */
export function extractItems(html, pageUrl, { maxItems = 200 } = {}) {
  const $ = cheerio.load(html, { scriptingEnabled: false });
  const items = [];
  const byUrl = new Map();
  let truncated = false;

  let baseUrl = pageUrl;
  const baseHref = $('base[href]').first().attr('href');
  if (baseHref) {
    try {
      const candidate = new URL(baseHref, pageUrl);
      if (candidate.protocol === 'http:' || candidate.protocol === 'https:') baseUrl = candidate.href;
    } catch {
      /* ignore an invalid base tag */
    }
  }

  function addEntries(rawEntries, { category, poster = false, nameHint = null }) {
    if (!category) return;
    const entries = [];
    for (const raw of rawEntries) {
      const entry = typeof raw === 'string' ? { rawUrl: raw } : raw;
      const url = resolveUrl(entry.rawUrl, baseUrl);
      if (!url) continue;
      entries.push({ ...entry, url });
    }
    if (entries.length === 0) return;

    const candidate = makeItem({ entries, category, poster, nameHint, pageUrl });
    if (!candidate) return;

    let existing = byUrl.get(candidate.url);
    if (!existing) {
      for (const variant of candidate.variants || [{ url: candidate.url }]) {
        const found = byUrl.get(variant.url);
        if (found) {
          existing = found;
          break;
        }
      }
    }

    if (existing) {
      const previousPrimary = existing.url;
      const merged = new Map();
      for (const variant of existing.variants || [{ url: existing.url, label: 'Original' }]) {
        merged.set(variant.url, { url: variant.url, label: variant.label });
      }
      for (const variant of candidate.variants || [{ url: candidate.url, label: 'Original' }]) {
        if (!merged.has(variant.url)) merged.set(variant.url, { url: variant.url, label: variant.label });
      }
      const ordered = [...merged.values()].sort((a, b) => labelScore(b.label) - labelScore(a.label));
      existing.url = ordered[0].url;
      existing.hostname = new URL(existing.url).hostname;
      if (existing.url !== previousPrimary) {
        existing.name = filenameFromUrl(existing.url);
        existing.preview = PREVIEWABLE.has(existing.category) && !isSvgName(existing.name);
        existing.thumb = existing.category === 'image' && !isSvgName(existing.name);
      }
      existing.variants = ordered.length > 1
        ? ordered.map((entry) => ({
            id: existing.variants?.find((v) => v.url === entry.url)?.id || newId(),
            url: entry.url,
            label: entry.label || 'Variant',
          }))
        : null;
      existing.poster = existing.poster && poster;
      for (const entry of ordered) byUrl.set(entry.url, existing);
      return;
    }

    if (items.length >= maxItems) {
      truncated = true;
      return;
    }
    items.push(candidate);
    for (const variant of candidate.variants || [{ url: candidate.url }]) byUrl.set(variant.url, candidate);
  }

  function categoryFor({ url, mime, elementCategory, nameHint }) {
    const byName = categoryFromExtension(nameHint || url.pathname);
    if (byName) return byName;
    if (mime) {
      const byMime = categoryFromMime(mime);
      if (byMime) return byMime;
    }
    return elementCategory || null;
  }

  function collectImg(img, group) {
    const attrs = ['src', 'data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url'];
    for (const attr of attrs) {
      const value = img.attr(attr);
      if (value) group.push({ rawUrl: value });
    }
    for (const attr of ['srcset', 'data-srcset']) {
      group.push(...parseSrcset(img.attr(attr)));
    }
  }

  const handled = new Set();

  // <picture> groups its responsive variants into one result.
  $('picture').each((_, picture) => {
    const group = [];
    $(picture).find('source').each((__, source) => {
      group.push(...parseSrcset($(source).attr('srcset')));
      const src = $(source).attr('src');
      if (src) group.push({ rawUrl: src });
      handled.add(source);
    });
    const img = $(picture).find('img').first();
    if (img.length) {
      collectImg(img, group);
      handled.add(img[0]);
    }
    addEntries(group, { category: 'image' });
  });

  $('img').each((_, element) => {
    if (handled.has(element)) return;
    const img = $(element);
    const group = [];
    collectImg(img, group);
    addEntries(group, { category: 'image' });
  });

  $('video').each((_, element) => {
    const video = $(element);
    const group = [];
    const src = video.attr('src');
    if (src) group.push({ rawUrl: src });
    video.find('source').each((__, source) => {
      const sourceUrl = $(source).attr('src');
      const type = $(source).attr('type');
      if (sourceUrl) group.push({ rawUrl: sourceUrl, mime: type });
      handled.add(source);
    });
    for (const entry of group) {
      addEntries([entry], { category: categoryFor({ url: resolveUrl(entry.rawUrl, baseUrl) || { pathname: '' }, mime: entry.mime, elementCategory: 'video' }) });
    }
    const poster = video.attr('poster');
    if (poster) addEntries([{ rawUrl: poster }], { category: 'image', poster: true });
  });

  $('audio').each((_, element) => {
    const audio = $(element);
    const group = [];
    const src = audio.attr('src');
    if (src) group.push({ rawUrl: src });
    audio.find('source').each((__, source) => {
      const sourceUrl = $(source).attr('src');
      const type = $(source).attr('type');
      if (sourceUrl) group.push({ rawUrl: sourceUrl, mime: type });
      handled.add(source);
    });
    for (const entry of group) {
      addEntries([entry], { category: categoryFor({ url: resolveUrl(entry.rawUrl, baseUrl) || { pathname: '' }, mime: entry.mime, elementCategory: 'audio' }) });
    }
  });

  $('track').each((_, element) => {
    const src = $(element).attr('src');
    if (src) addEntries([{ rawUrl: src }], { category: 'subtitle' });
  });

  // Ordinary links only qualify when the URL (or its download/type hint)
  // identifies a supported file; navigation links are ignored.
  $('a[href]').each((_, element) => {
    const link = $(element);
    const href = link.attr('href');
    if (!href) return;
    const url = resolveUrl(href, baseUrl);
    if (!url) return;
    const type = link.attr('type');
    const downloadName = link.attr('download');
    const nameHint = downloadName && hasExtension(downloadName) ? downloadName : null;
    const category = categoryFor({ url, mime: type, elementCategory: null, nameHint });
    if (!category) return;
    addEntries([{ rawUrl: href }], { category, nameHint });
  });

  $('link[rel~="preload"][href]').each((_, element) => {
    const link = $(element);
    const as = (link.attr('as') || '').toLowerCase();
    const elementCategory = as === 'image' ? 'image' : as === 'video' ? 'video' : as === 'audio' ? 'audio' : null;
    if (!elementCategory) return;
    const href = link.attr('href');
    const type = link.attr('type');
    const url = resolveUrl(href, baseUrl);
    if (!url) return;
    addEntries([{ rawUrl: href }], { category: categoryFor({ url, mime: type, elementCategory }) });
  });

  // Open Graph / Twitter media. A player page is never labelled as media:
  // og:video / og:audio without a media extension or media MIME type are skipped.
  const metaTypes = new Map();
  $('meta[property], meta[name]').each((_, element) => {
    const meta = $(element);
    const key = (meta.attr('property') || meta.attr('name') || '').toLowerCase();
    if (key.endsWith(':content_type')) metaTypes.set(key.slice(0, -':content_type'.length), (meta.attr('content') || '').trim());
    else if (key.endsWith(':type')) metaTypes.set(key.slice(0, -':type'.length), (meta.attr('content') || '').trim());
  });

  const metaMedia = {
    'og:image': 'image',
    'og:image:url': 'image',
    'og:image:secure_url': 'image',
    'twitter:image': 'image',
    'twitter:image:src': 'image',
    'og:video': 'video',
    'og:video:url': 'video',
    'og:video:secure_url': 'video',
    'og:audio': 'audio',
    'og:audio:url': 'audio',
    'og:audio:secure_url': 'audio',
    'twitter:player:stream': 'video',
  };

  $('meta[property], meta[name]').each((_, element) => {
    const meta = $(element);
    const key = (meta.attr('property') || meta.attr('name') || '').toLowerCase();
    const elementCategory = metaMedia[key];
    if (!elementCategory) return;
    const content = meta.attr('content');
    if (!content) return;
    const url = resolveUrl(content, baseUrl);
    if (!url) return;
    const typeKey = key.replace(/:(url|secure_url|stream)$/, '');
    const mime = metaTypes.get(typeKey) || metaTypes.get(key) || null;
    if (elementCategory !== 'image' && !categoryFromExtension(url.pathname) && !categoryFromMime(mime)) return;
    addEntries([{ rawUrl: content }], { category: categoryFor({ url, mime, elementCategory }) });
  });

  const title = ($('title').first().text() || '').trim().slice(0, 200) || null;
  return { items, truncated, title, baseUrl };
}

export function buildDirectItem({ finalUrl, headers = {} }) {
  const contentType = String(headers['content-type'] || '');
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return null;

  const url = new URL(finalUrl);
  const dispositionName = filenameFromContentDisposition(headers['content-disposition']);
  const urlName = filenameFromUrl(url);
  let name = urlName;
  if (dispositionName && hasExtension(dispositionName)) name = sanitizeFilename(dispositionName);
  else if (!hasExtension(urlName) && dispositionName) name = sanitizeFilename(dispositionName);

  const category = categoryFromMime(mime) || categoryFromExtension(name) || categoryFromExtension(url.pathname);
  if (!category) return null;

  const size = parseContentLength(headers['content-length']);
  return {
    id: newId(),
    name,
    category,
    hostname: url.hostname,
    size,
    poster: false,
    url: url.href,
    variants: null,
    preview: PREVIEWABLE.has(category) && !isSvgName(name),
    thumb: category === 'image' && !isSvgName(name),
  };
}

export { CATEGORY_ORDER, EXTENSIONS };
