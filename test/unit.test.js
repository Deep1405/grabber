import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress } from '../server/lib/address.js';
import { parseTargetUrl } from '../server/lib/safe-fetch.js';
import {
  NameAllocator,
  archiveName,
  filenameFromContentDisposition,
  filenameFromUrl,
  sanitizeFilename,
} from '../server/lib/names.js';
import { extractItems, buildDirectItem, categoryFromExtension, categoryFromMime } from '../server/lib/scan.js';

test('address policy: public unicast allowed, private/reserved/IPv6 forms rejected', () => {
  for (const address of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:80f::200e']) {
    assert.equal(isPublicAddress(address), true, `${address} should be allowed`);
  }
  for (const address of [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.20',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '192.0.2.10',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '2001:db8::1',
    'not-an-ip',
  ]) {
    assert.equal(isPublicAddress(address), false, `${address} should be rejected`);
  }
});

test('URL policy: trims, adds https, rejects credentials and non-standard ports', () => {
  assert.equal(parseTargetUrl('  example.com/gallery ').href, 'https://example.com/gallery');
  assert.equal(parseTargetUrl('http://example.com:80/a?b=1').href, 'http://example.com/a?b=1');
  assert.equal(parseTargetUrl('https://example.com:443/a').href, 'https://example.com/a');
  assert.throws(() => parseTargetUrl('ftp://example.com/file'), /HTTP and HTTPS/);
  assert.throws(() => parseTargetUrl('https://user:pass@example.com/file'), /username and password/);
  assert.throws(() => parseTargetUrl('http://example.com:8080/file'), /standard web ports/);
  assert.throws(() => parseTargetUrl(''), /Enter a webpage/);
  assert.throws(() => parseTargetUrl('not a url'), /valid web address/);
  assert.equal(parseTargetUrl('http://127.0.0.1:9000/x', { allowedPorts: [80, 443, 9000] }).port, '9000');
});

test('filename sanitization removes traversal, control characters and reserved names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\windows\\system32\\config'), 'config');
  assert.equal(sanitizeFilename('hello\u0000\u001fworld.txt'), 'helloworld.txt');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.txt'), '_nul.txt');
  assert.equal(sanitizeFilename('com1.pdf'), '_com1.pdf');
  assert.equal(sanitizeFilename('trailing... '), 'trailing');
  assert.equal(sanitizeFilename('...hidden'), 'hidden');
  assert.equal(sanitizeFilename(''), 'file');
  assert.equal(sanitizeFilename('a:b*c?d"e<f>g|h.jpg'), 'a_b_c_d_e_f_g_h.jpg');
  assert.equal(sanitizeFilename('folder/sub/café photo.jpg'), 'café photo.jpg');
});

test('filename helpers: URL names, Content-Disposition, unique allocation', () => {
  assert.equal(filenameFromUrl('https://example.com/a/My%20Photo.JPG?x=1#frag'), 'My Photo.JPG');
  assert.equal(filenameFromUrl('https://example.com/'), 'example.com');
  assert.equal(filenameFromContentDisposition('attachment; filename="report.pdf"'), 'report.pdf');
  assert.equal(
    filenameFromContentDisposition("attachment; filename=\"fallback.pdf\"; filename*=UTF-8''caf%C3%A9%20menu.pdf"),
    'café menu.pdf',
  );
  assert.equal(filenameFromContentDisposition(null), null);

  const allocator = new NameAllocator();
  assert.equal(allocator.allocate('photo.jpg'), 'photo.jpg');
  assert.equal(allocator.allocate('photo.jpg'), 'photo-2.jpg');
  assert.equal(allocator.allocate('PHOTO.JPG'), 'PHOTO-3.JPG');
  assert.equal(allocator.allocate('photo.jpg'), 'photo-4.jpg');
  assert.equal(allocator.allocate('report.pdf'), 'report.pdf');

  assert.equal(archiveName('www.example.com', new Date('2026-12-22T10:00:00Z')), 'grabber-example.com-2026-12-22.zip');
  assert.equal(archiveName('localhost', new Date('2026-12-22T10:00:00Z')), 'grabber-localhost-2026-12-22.zip');
});

test('category detection from extensions and MIME types', () => {
  assert.equal(categoryFromExtension('a.PDF'), 'document');
  assert.equal(categoryFromExtension('a.webm'), 'video');
  assert.equal(categoryFromExtension('a.srt'), 'subtitle');
  assert.equal(categoryFromExtension('a.csv'), 'data');
  assert.equal(categoryFromExtension('a.zip'), 'archive');
  assert.equal(categoryFromExtension('page.html'), null);
  assert.equal(categoryFromExtension('noext'), null);
  assert.equal(categoryFromMime('image/webp; charset=x'), 'image');
  assert.equal(categoryFromMime('video/mp4'), 'video');
  assert.equal(categoryFromMime('audio/ogg'), 'audio');
  assert.equal(categoryFromMime('application/pdf'), 'document');
  assert.equal(categoryFromMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'document');
  assert.equal(categoryFromMime('application/zip'), 'archive');
  assert.equal(categoryFromMime('text/vtt'), 'subtitle');
  assert.equal(categoryFromMime('application/json'), 'data');
  assert.equal(categoryFromMime('text/html'), null);
});

test('extraction: dedupes, strips fragments, keeps query order, groups srcset, skips navigation', () => {
  const html = `<!doctype html><html><head>
    <base href="/assets/">
    <meta property="og:image" content="/og.jpg">
    <meta property="og:video" content="https://example.org/embed/player">
    <meta property="og:video:type" content="text/html">
    <meta name="twitter:player:stream" content="/stream">
    <meta name="twitter:player:stream:content_type" content="video/mp4">
  </head><body>
    <nav><a href="/about">About</a><a href="/about.html">HTML page</a><a href="/files/archive.zip">Archive</a></nav>
    <img src="photo.jpg?b=2&a=1#one" srcset="photo-300.jpg?b=2&a=1 300w, photo.jpg?b=2&a=1 1200w" alt="">
    <img src="/assets/photo.jpg?b=2&a=1#two" alt="duplicate with fragment">
    <img data-src="lazy.webp" alt="lazy">
    <picture><source srcset="pic-small.jpg 400w, pic-large.jpg 1600w"><img src="pic-small.jpg" alt=""></picture>
    <video poster="/poster.jpg"><source src="/clip" type="video/mp4"></video>
    <audio><source src="/song.ogg" type="audio/ogg"></audio>
    <a href="/download.php?id=7" download="brochure.pdf">Brochure</a>
    <a href="/extensionless-link">No evidence</a>
    <iframe src="/embed.mp4"></iframe>
  </body></html>`;
  const { items } = extractItems(html, 'https://example.com/page.html');
  const byUrl = new Map(items.map((item) => [item.url, item]));

  // Image with src + srcset collapses into one item with two variants.
  const photo = items.find((item) => item.name === 'photo.jpg');
  assert.ok(photo, 'photo.jpg should exist');
  assert.equal(photo.category, 'image');
  assert.equal(photo.url, 'https://example.com/assets/photo.jpg?b=2&a=1');
  assert.equal(photo.variants.length, 2);
  assert.equal(photo.variants[0].url, 'https://example.com/assets/photo.jpg?b=2&a=1');
  assert.equal(photo.variants[0].label, '1200 px wide');
  assert.equal(photo.variants[1].url, 'https://example.com/assets/photo-300.jpg?b=2&a=1');
  assert.equal(items.filter((item) => item.name.startsWith('photo.jpg')).length, 1, 'duplicates collapse');
  assert.equal(byUrl.has('https://example.com/assets/photo-300.jpg'), false, 'variant is not a separate result');

  // Picture variants collapse as well.
  const pic = items.find((item) => item.name === 'pic-large.jpg');
  assert.ok(pic);
  assert.equal(pic.variants.length, 2);
  assert.equal(pic.variants[0].label, '1600 px wide');

  // Poster is an image labelled as a poster; extensionless video/audio recognized.
  const poster = items.find((item) => item.name === 'poster.jpg');
  assert.equal(poster.category, 'image');
  assert.equal(poster.poster, true);
  const clip = items.find((item) => item.url === 'https://example.com/clip');
  assert.equal(clip.category, 'video');
  assert.equal(clip.name, 'clip');
  const song = items.find((item) => item.url === 'https://example.com/song.ogg');
  assert.equal(song.category, 'audio');

  // Query strings preserved; download attribute gives the filename.
  const brochure = items.find((item) => item.name === 'brochure.pdf');
  assert.equal(brochure.url, 'https://example.com/download.php?id=7');
  assert.equal(brochure.category, 'document');

  // Nav links, iframes and player pages are excluded.
  assert.equal(items.some((item) => /about|embed|player|extensionless-link/.test(item.url)), false);
  assert.equal(items.some((item) => item.url.endsWith('.html')), false);
  assert.equal(items.some((item) => item.url === 'https://example.com/files/archive.zip'), true);
  // twitter:player:stream with video MIME is accepted; og:video text/html is not.
  assert.equal(items.some((item) => item.url === 'https://example.com/stream' && item.category === 'video'), true);
  assert.equal(items.some((item) => item.url === 'https://example.org/embed/player'), false);
  assert.equal(byUrl.has('https://example.com/og.jpg'), true);
  // The <base> tag was respected for relative paths.
  assert.equal(items.some((item) => item.name === 'lazy.webp' && item.url === 'https://example.com/assets/lazy.webp'), true);
});

test('extraction: lazy-loading attributes, tracks, srcset widths and result limit', () => {
  const html = `<html><body>
    <img data-original="/a.jpg"><img data-lazy-src="/b.png"><img data-lazy="/c.gif">
    <video><track src="/subs.vtt"><source src="/movie.webm" type="video/webm"></video>
    <img srcset="/s.jpg 320w, /m.jpg 800w, /l.jpg 1600w">
  </body></html>`;
  const { items } = extractItems(html, 'https://example.com/');
  assert.deepEqual(
    items.map((item) => item.name).sort(),
    ['a.jpg', 'b.png', 'c.gif', 'l.jpg', 'movie.webm', 'subs.vtt'].sort(),
  );
  const large = items.find((item) => item.name === 'l.jpg');
  assert.equal(large.variants.length, 3);
  assert.equal(large.url, 'https://example.com/l.jpg');
  assert.equal(large.variants[2].label, '320 px wide');
  assert.equal(large.preview, true);

  const limited = extractItems(html, 'https://example.com/', { maxItems: 2 });
  assert.equal(limited.items.length, 2);
  assert.equal(limited.truncated, true);
});

test('direct file items use response metadata without inventing extensions', () => {
  const item = buildDirectItem({
    finalUrl: 'https://example.com/get?id=42',
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="../../Quarterly Report.pdf"',
      'content-length': '1234',
    },
  });
  assert.equal(item.name, 'Quarterly Report.pdf');
  assert.equal(item.category, 'document');
  assert.equal(item.size, 1234);
  assert.equal(item.url, 'https://example.com/get?id=42');

  const noLength = buildDirectItem({
    finalUrl: 'https://example.com/files/photo.jpg',
    headers: { 'content-type': 'image/jpeg' },
  });
  assert.equal(noLength.size, null);
  assert.equal(noLength.name, 'photo.jpg');
  assert.equal(noLength.thumb, true);

  const svg = buildDirectItem({
    finalUrl: 'https://example.com/icon.svg',
    headers: { 'content-type': 'image/svg+xml' },
  });
  assert.equal(svg.category, 'image');
  assert.equal(svg.preview, false, 'SVG is never previewed inline');
  assert.equal(svg.thumb, false);

  const extensionless = buildDirectItem({
    finalUrl: 'https://example.com/stream',
    headers: { 'content-type': 'video/mp4', 'content-disposition': 'inline; filename="clip"' },
  });
  assert.equal(extensionless.name, 'clip');
  assert.equal(extensionless.category, 'video');

  assert.equal(buildDirectItem({ finalUrl: 'https://example.com/page', headers: { 'content-type': 'text/html' } }), null);
  assert.equal(buildDirectItem({ finalUrl: 'https://example.com/unknown', headers: { 'content-type': 'application/octet-stream' } }), null);
});
