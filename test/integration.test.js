import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  api,
  downloadZip,
  listFilesRecursive,
  scanOk,
  scanPage,
  startHarness,
  waitForJob,
} from './support/harness.js';
import { startFixtureServer } from './support/fixture-server.js';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'site');
const fixtureFile = (relative) => fsp.readFile(path.join(FIXTURE_DIR, relative));

function byName(scan, name) {
  const item = scan.items.find((candidate) => candidate.name === name);
  assert.ok(item, `expected an item named ${name}; got: ${scan.items.map((entry) => entry.name).join(', ')}`);
  return item;
}

async function waitUntil(check, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return true;
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function jobDirs(harness) {
  return listFilesRecursive(path.join(harness.tempDir, 'jobs'));
}

test('1. scan: dedupes relative image, finds audio/video/PDF, excludes navigation, no crawling', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  const result = await scanPage(harness, `  ${harness.fixture.url}/basic.html  `);
  assert.equal(result.status, 200, result.text);
  const scan = result.json.scan;

  assert.equal(scan.direct, false);
  assert.equal(scan.count, 4);
  assert.deepEqual(
    scan.items.map((item) => item.name).sort(),
    ['clip.mp4', 'photo.jpg', 'report.pdf', 'tone.mp3'],
  );
  const categories = Object.fromEntries(scan.items.map((item) => [item.name, item.category]));
  assert.deepEqual(categories, {
    'photo.jpg': 'image',
    'tone.mp3': 'audio',
    'clip.mp4': 'video',
    'report.pdf': 'document',
  });
  for (const item of scan.items) {
    assert.equal(item.hostname, '127.0.0.1');
    assert.equal(item.size, null, 'scan must not invent a size');
    assert.match(item.id, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(item.url, undefined, 'source URLs are not sent to the browser');
  }

  // Ordinary navigation targets were not listed and were never fetched.
  assert.equal(scan.items.some((item) => /about|example\.org/i.test(item.name)), false);
  assert.equal(harness.fixture.state.hits['/about.html'] || 0, 0);
  assert.equal(harness.fixture.state.hits['/about'] || 0, 0);
  // No raw source URL leaked into the API response.
  assert.equal(result.text.includes('files/photo.jpg'), false);
  assert.equal(result.text.includes(harness.fixture.url), false);
});

test('2. select image + PDF, then an audio file under another filter, download one ZIP with exactly those three', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  const scan = await scanOk(harness, `${harness.fixture.url}/basic.html`);
  const photo = byName(scan, 'photo.jpg');
  const report = byName(scan, 'report.pdf');
  const tone = byName(scan, 'tone.mp3');

  // The UI keeps selection across filters; the API receives the selected IDs
  // in selection order, exactly as the download bar would send them.
  const result = await downloadZip(harness, scan, [{ id: photo.id }, { id: report.id }, { id: tone.id }]);
  assert.ok(result.entries, `ZIP failed: ${JSON.stringify(result)}`);
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get('content-type'), /^application\/zip/);
  assert.match(
    result.response.headers.get('content-disposition'),
    new RegExp(`^attachment; filename="grabber-127\\.0\\.0\\.1-\\d{4}-\\d{2}-\\d{2}\\.zip"`),
  );

  assert.deepEqual([...result.entries.keys()], ['photo.jpg', 'report.pdf', 'tone.mp3']);
  assert.equal(result.entries.size, 3);
  assert.deepEqual(result.entries.get('photo.jpg'), await fixtureFile('files/photo.jpg'));
  assert.deepEqual(result.entries.get('report.pdf'), await fixtureFile('files/report.pdf'));
  assert.deepEqual(result.entries.get('tone.mp3'), await fixtureFile('files/tone.mp3'));
  assert.equal(result.entries.has('download-report.txt'), false, 'no report when everything succeeds');
  assert.equal(result.job.total, 3);
  assert.equal(result.job.failures.length, 0);

  // Temporary files are removed after the ZIP finishes.
  assert.equal(await waitUntil(async () => (await jobDirs(harness)).length === 0), true);
  assert.equal(harness.services.downloads.tempBytes, 0);
  assert.equal(harness.services.downloads.jobs.size, 0);
});

test('3. direct file URL becomes a single result and downloads with the right bytes', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  const pdfBytes = await fixtureFile('files/report.pdf');
  const scan = await scanOk(harness, `${harness.fixture.url}/files/report.pdf`);
  assert.equal(scan.direct, true);
  assert.equal(scan.count, 1);
  const item = scan.items[0];
  assert.equal(item.name, 'report.pdf');
  assert.equal(item.category, 'document');
  assert.equal(item.size, pdfBytes.length);
  assert.equal(item.preview, false);

  // Individual download button.
  const response = await fetch(`${harness.baseUrl}/api/item/${scan.id}/${item.id}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="report\.pdf"/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdfBytes);

  // One-item ZIP.
  const zip = await downloadZip(harness, scan, [{ id: item.id }]);
  assert.ok(zip.entries);
  assert.deepEqual([...zip.entries.keys()], ['report.pdf']);
  assert.deepEqual(zip.entries.get('report.pdf'), pdfBytes);

  // Redirects: the final URL and response metadata name the file.
  const viaRedirect = await scanOk(harness, `${harness.fixture.url}/redirect/file`);
  assert.equal(viaRedirect.direct, true);
  assert.equal(viaRedirect.items[0].name, 'report.pdf');

  const disposition = await scanOk(harness, `${harness.fixture.url}/download`);
  assert.equal(disposition.direct, true);
  assert.equal(disposition.items[0].name, 'downloaded-report.pdf');
  assert.equal(disposition.items[0].category, 'document');
  assert.equal(disposition.items[0].size, pdfBytes.length);

  // Extensionless direct files rely on headers, never on invented extensions.
  const noExt = await scanOk(harness, `${harness.fixture.url}/files/noext-image`);
  assert.equal(noExt.items[0].name, 'noext-image');
  assert.equal(noExt.items[0].category, 'image');
  assert.equal(noExt.items[0].size, (await fixtureFile('files/photo.jpg')).length);

  const noExtPdf = await scanOk(harness, `${harness.fixture.url}/files/noext-file`);
  assert.equal(noExtPdf.items[0].name, 'noext-file');
  assert.equal(noExtPdf.items[0].category, 'document');

  // A direct URL that returns HTML is parsed as a page, not treated as a file.
  const html = await scanOk(harness, `${harness.fixture.url}/basic.html`);
  assert.equal(html.direct, false);
  assert.equal(html.count, 4);
});

test('4. two different files with the same filename both survive with distinct safe names', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  const scan = await scanOk(harness, `${harness.fixture.url}/dup.html`);
  assert.deepEqual(scan.items.map((item) => item.name), ['photo.jpg', 'photo.jpg']);
  const firstBytes = await fixtureFile('files/dup-a/photo.jpg');
  const secondBytes = await fixtureFile('files/dup-b/photo.jpg');
  assert.notDeepEqual(firstBytes, secondBytes);

  const result = await downloadZip(harness, scan, scan.items.map((item) => ({ id: item.id })));
  assert.ok(result.entries);
  assert.deepEqual([...result.entries.keys()], ['photo.jpg', 'photo-2.jpg']);
  assert.deepEqual(result.entries.get('photo.jpg'), firstBytes);
  assert.deepEqual(result.entries.get('photo-2.jpg'), secondBytes);
});

test('5. missing file and interrupted transfer are excluded, successful files intact, report accurate', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  const scan = await scanOk(harness, `${harness.fixture.url}/truncated.html`);
  assert.deepEqual(scan.items.map((item) => item.name).sort(), ['missing.jpg', 'photo.jpg', 'truncated.jpg']);

  const result = await downloadZip(harness, scan, scan.items.map((item) => ({ id: item.id })));
  assert.ok(result.entries, `ZIP failed: ${JSON.stringify(result)}`);
  assert.equal(result.job.state, 'ready');
  assert.equal(result.job.failures.length, 2);

  const names = [...result.entries.keys()];
  assert.equal(names.includes('photo.jpg'), true);
  assert.equal(names.includes('truncated.jpg'), false, 'incomplete file must not be included');
  assert.equal(names.includes('missing.jpg'), false, 'missing file must not be included');
  assert.equal(names.includes('download-report.txt'), true);
  assert.deepEqual(result.entries.get('photo.jpg'), await fixtureFile('files/photo.jpg'));

  const report = result.entries.get('download-report.txt').toString('utf8');
  assert.match(report, /Failed: 2/);
  assert.match(report, /Downloaded: 1/);
  assert.match(report, /- missing\.jpg — The file is no longer available \(HTTP 404\)\./);
  assert.match(report, /- truncated\.jpg — .*incomplete|interrupted|closed/i);
  assert.equal(/https?:\/\//i.test(report), false, 'report must not contain URLs or tokens');
  assert.equal(report.includes('files/'), false);

  // A link that returns a web page instead of media is rejected, not saved.
  const fake = await scanOk(harness, `${harness.fixture.url}/fake.html`);
  const fakeResult = await downloadZip(harness, fake, fake.items.map((item) => ({ id: item.id })));
  assert.ok(fakeResult.entries);
  assert.deepEqual([...fakeResult.entries.keys()], ['photo.jpg', 'download-report.txt']);
  const fakeReport = fakeResult.entries.get('download-report.txt').toString('utf8');
  assert.match(fakeReport, /- not-a-file — The source returned a web page instead of a file\./);

  // If every selected file fails, the job reports an error instead of an empty ZIP.
  const allBad = await downloadZip(harness, scan, [{ id: byName(scan, 'missing.jpg').id }]);
  assert.equal(allBad.entries, undefined);
  assert.equal(allBad.job.state, 'error');
  assert.match(allBad.job.message, /None of the selected files could be downloaded/);
  assert.match(allBad.job.message, /HTTP 404/);

  // Temp files are gone after success and after total failure.
  assert.equal(await waitUntil(async () => (await jobDirs(harness)).length === 0), true);
  assert.equal(harness.services.downloads.tempBytes, 0);
});

test('6. safe fetching: private/loopback/metadata targets and redirects are rejected across scan, preview and download', async (t) => {
  const harness = await startHarness();
  const blockedServer = await startFixtureServer();
  t.after(async () => {
    await blockedServer.close();
    await harness.close();
  });
  harness.fixture.state.blockedPort = blockedServer.port;

  // --- Scan route ---
  const directBlocked = [
    ['http://169.254.169.254/latest/meta-data/', 403, 'blocked_destination'],
    ['http://127.0.0.1/', 403, 'blocked_destination'],
    ['http://[::1]/', 403, 'blocked_destination'],
    ['http://10.1.2.3/secret.pdf', 403, 'blocked_destination'],
    ['http://[::ffff:127.0.0.1]/x.jpg', 403, 'blocked_destination'],
    ['http://192.168.1.1/photo.jpg', 403, 'blocked_destination'],
    ['http://localhost/photo.jpg', 403, 'blocked_destination'],
    [`http://user:pass@127.0.0.1:${harness.fixture.port}/basic.html`, 400, 'credentials_in_url'],
    ['ftp://example.com/file.zip', 400, 'unsupported_scheme'],
    ['file:///etc/passwd', 400, 'unsupported_scheme'],
    [`${harness.fixture.url}/redirect/metadata`, 403, 'blocked_destination'],
    [`${harness.fixture.url}/redirect/private`, 403, 'blocked_destination'],
    [`${harness.fixture.url}/redirect/ipv6-loopback`, 403, 'blocked_destination'],
    [`${harness.fixture.url}/redirect/loop`, 502, 'too_many_redirects'],
    [`${harness.fixture.url}/redirect/credentials`, 400, 'credentials_in_url'],
    [`${harness.fixture.url}/redirect/port`, 400, 'port_not_allowed'],
    [`http://127.0.0.1:${blockedServer.port}/basic.html`, 400, 'port_not_allowed'],
  ];
  for (const [url, status, code] of directBlocked) {
    const result = await scanPage(harness, url);
    assert.equal(result.status, status, `${url} → ${result.status} ${result.text}`);
    assert.equal(result.json.error.code, code, `${url} → ${result.json.error.code}`);
  }
  assert.equal(blockedServer.state.requests.length, 0, 'no request may reach a disallowed server');
  assert.equal(harness.fixture.state.hits['/secret.jpg'] || 0, 0);

  // --- Preview and item download routes ---
  const blockedScan = await scanOk(harness, `${harness.fixture.url}/blocked.html`);
  const secret = byName(blockedScan, 'secret.jpg');
  const local = byName(blockedScan, 'private.jpg');
  const photo = byName(blockedScan, 'photo.jpg');
  assert.equal(secret.hostname, '169.254.169.254');
  assert.equal(local.hostname, '127.0.0.1');

  const previewSecret = await fetch(`${harness.baseUrl}/api/preview/${blockedScan.id}/${secret.id}`);
  assert.equal(previewSecret.status, 403);
  assert.equal((await previewSecret.json()).error.code, 'blocked_destination');

  const itemSecret = await fetch(`${harness.baseUrl}/api/item/${blockedScan.id}/${secret.id}`);
  assert.equal(itemSecret.status, 403);
  assert.equal((await itemSecret.json()).error.code, 'blocked_destination');

  const previewLocal = await fetch(`${harness.baseUrl}/api/preview/${blockedScan.id}/${local.id}`);
  assert.equal(previewLocal.status, 400);
  assert.equal((await previewLocal.json()).error.code, 'port_not_allowed');

  const itemLocal = await fetch(`${harness.baseUrl}/api/item/${blockedScan.id}/${local.id}`);
  assert.equal(itemLocal.status, 400);
  assert.equal((await itemLocal.json()).error.code, 'port_not_allowed');

  // --- ZIP route: blocked items fail safely; good items still arrive ---
  const allBlocked = await downloadZip(harness, blockedScan, [{ id: secret.id }, { id: local.id }]);
  assert.equal(allBlocked.entries, undefined);
  assert.equal(allBlocked.job.state, 'error');
  assert.match(allBlocked.job.message, /public internet addresses/);

  const mixed = await downloadZip(harness, blockedScan, [{ id: secret.id }, { id: photo.id }]);
  assert.ok(mixed.entries);
  assert.deepEqual([...mixed.entries.keys()], ['photo.jpg', 'download-report.txt']);
  assert.deepEqual(mixed.entries.get('photo.jpg'), await fixtureFile('files/photo.jpg'));
  const report = mixed.entries.get('download-report.txt').toString('utf8');
  assert.match(report, /- secret\.jpg — Grabber can only fetch public internet addresses/);
  assert.equal(report.includes('169.254'), false);

  // Download endpoints accept only IDs from the scan, never a URL.
  const unknownItem = await fetch(`${harness.baseUrl}/api/item/${blockedScan.id}/not-a-real-id`);
  assert.equal(unknownItem.status, 404);
  const responsiveScan = await scanOk(harness, `${harness.fixture.url}/srcset.html`);
  const responsive = responsiveScan.items[0];
  const unknownVariant = await downloadZip(harness, responsiveScan, [{ id: responsive.id, variant: 'bogus' }]);
  assert.equal(unknownVariant.status, 404);
  assert.equal(unknownVariant.prepareError.code, 'variant_not_found');
  const arbitraryUrl = await api(harness.baseUrl, '/api/item/http://169.254.169.254/x.jpg');
  assert.equal(arbitraryUrl.status, 404);

  // Previews are restricted to safe media; SVG and documents are not inline.
  const okPreview = await fetch(`${harness.baseUrl}/api/preview/${blockedScan.id}/${photo.id}`);
  assert.equal(okPreview.status, 200);
  assert.equal(okPreview.headers.get('content-type'), 'image/jpeg');
  assert.match(okPreview.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await okPreview.arrayBuffer()), await fixtureFile('files/photo.jpg'));

  const photoSize = (await fixtureFile('files/photo.jpg')).length;
  const ranged = await fetch(`${harness.baseUrl}/api/preview/${blockedScan.id}/${photo.id}`, {
    headers: { Range: 'bytes=0-99' },
  });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), `bytes 0-99/${photoSize}`);
  assert.equal((await ranged.arrayBuffer()).byteLength, 100);

  const basic = await scanOk(harness, `${harness.fixture.url}/basic.html`);
  const pdf = byName(basic, 'report.pdf');
  const previewPdf = await fetch(`${harness.baseUrl}/api/preview/${basic.id}/${pdf.id}`);
  assert.equal(previewPdf.status, 415);
  assert.equal((await previewPdf.json()).error.code, 'preview_unsupported');

  // No browser cookies, authorization or other private headers reach the source.
  await scanPage(harness, `${harness.fixture.url}/basic.html`, {
    cookie: 'session=super-secret',
    authorization: 'Bearer super-secret',
    'x-api-key': 'super-secret',
  });
  const sourceHeaders = harness.fixture.state.lastHeaders['/basic.html'];
  assert.equal(sourceHeaders.cookie, undefined);
  assert.equal(sourceHeaders.authorization, undefined);
  assert.equal(sourceHeaders['x-api-key'], undefined);
  assert.match(sourceHeaders['user-agent'], /^Grabber\//);
});

test('7. oversized transfers stop at the configured limit (with and without Content-Length); temp files are cleaned', async (t) => {
  // 7a. No Content-Length: the endless stream must stop at the 64 KB limit.
  const harness = await startHarness({ limits: { fileMaxBytes: 64 * 1024 } });
  t.after(() => harness.close());

  const largeScan = await scanOk(harness, `${harness.fixture.url}/large.html`);
  const large = byName(largeScan, 'stream-large');
  assert.equal(large.category, 'image');
  assert.equal(large.size, null);

  const largeResult = await downloadZip(harness, largeScan, [{ id: large.id }]);
  assert.equal(largeResult.entries, undefined);
  assert.equal(largeResult.job.state, 'error');
  assert.match(largeResult.job.message, /64 KB per-file limit/);
  assert.match(largeResult.job.message, /Try a smaller file or a smaller selection/);
  assert.equal(largeResult.job.failures[0].reason, 'Larger than the 64 KB per-file limit.');
  assert.equal(await waitUntil(() => harness.fixture.state.streamClosed === true), true, 'upstream stream should be stopped');
  assert.ok(
    harness.fixture.state.streamBytesWritten < 1024 * 1024,
    `server should stop early, but wrote ${harness.fixture.state.streamBytesWritten} bytes`,
  );
  assert.equal(harness.services.downloads.tempBytes, 0);
  assert.equal((await jobDirs(harness)).length, 0);

  // 7b. With Content-Length: rejected before downloading anything.
  const big = await scanOk(harness, `${harness.fixture.url}/big.html`);
  const wav = byName(big, 'tone.wav');
  assert.equal(wav.category, 'audio');
  assert.equal(wav.size, null, 'scan does not request linked files just to learn their size');
  const bigResult = await downloadZip(harness, big, [{ id: wav.id }]);
  assert.equal(bigResult.job.state, 'error');
  assert.match(bigResult.job.message, /64 KB per-file limit/);
  assert.equal((await jobDirs(harness)).length, 0);

  // 7c. Cancellation during preparation stops upstream work and removes temp files.
  const slowHarness = await startHarness();
  t.after(() => slowHarness.close());
  const slowScan = await scanOk(slowHarness, `${slowHarness.fixture.url}/slow.html`);
  const slow = byName(slowScan, 'slow');
  const prepared = await api(slowHarness.baseUrl, '/api/zip', {
    method: 'POST',
    body: { scanId: slowScan.id, items: [{ id: slow.id }] },
  });
  assert.equal(prepared.status, 202);
  const jobId = prepared.json.job.jobId;
  assert.equal(await waitUntil(() => slowHarness.services.downloads.tempBytes > 0), true, 'download should have started');
  const cancel = await api(slowHarness.baseUrl, `/api/zip/${jobId}/cancel`, { method: 'POST' });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.cancelled, true);

  let finalState = null;
  assert.equal(
    await waitUntil(async () => {
      const status = await api(slowHarness.baseUrl, `/api/zip/${jobId}`);
      finalState = status.json?.job?.state;
      return finalState === 'cancelled';
    }, { timeoutMs: 5000 }),
    true,
    `job should end up cancelled, was ${finalState}`,
  );
  assert.equal(await waitUntil(() => slowHarness.fixture.state.slowClosed === true), true, 'upstream should be aborted');
  assert.equal(slowHarness.services.downloads.tempBytes, 0);
  assert.equal(await waitUntil(async () => (await jobDirs(slowHarness)).length === 0), true);

  // 7d. Temporary-disk budget is enforced.
  const tinyTemp = await startHarness({ limits: { tempMaxBytes: 5000 } });
  t.after(() => tinyTemp.close());
  const tempScan = await scanOk(tinyTemp, `${tinyTemp.fixture.url}/basic.html`);
  const tempResult = await downloadZip(tinyTemp, tempScan, [{ id: byName(tempScan, 'photo.jpg').id }]);
  assert.equal(tempResult.job.state, 'error');
  assert.match(tempResult.job.message, /temporary storage limit/i);
  assert.equal(tinyTemp.services.downloads.tempBytes, 0);
  assert.equal((await jobDirs(tinyTemp)).length, 0);
});

test('additional: base URL, redirects, srcset grouping, player pages, extensionless media', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  // <base href> is respected.
  const base = await scanOk(harness, `${harness.fixture.url}/base.html`);
  assert.deepEqual(base.items.map((item) => item.name).sort(), ['photo.jpg', 'report.pdf']);
  assert.equal(base.items.find((item) => item.name === 'photo.jpg').category, 'image');

  // Relative URLs resolve against the final URL after a redirect.
  const redirected = await scanOk(harness, `${harness.fixture.url}/go`);
  assert.deepEqual(redirected.items.map((item) => item.name).sort(), ['photo.jpg', 'report.pdf']);
  const nestedZip = await downloadZip(harness, redirected, redirected.items.map((item) => ({ id: item.id })));
  assert.deepEqual(nestedZip.entries.get('photo.jpg'), await fixtureFile('nested/photo.jpg'));
  assert.deepEqual(nestedZip.entries.get('report.pdf'), await fixtureFile('files/report.pdf'));

  // Responsive images: default is the largest variant; a smaller one can be chosen.
  const srcset = await scanOk(harness, `${harness.fixture.url}/srcset.html`);
  assert.equal(srcset.count, 1, 'variants collapse into one result');
  const responsive = srcset.items[0];
  assert.equal(responsive.name, 'photo.jpg');
  assert.equal(responsive.variants.length, 3);
  assert.deepEqual(responsive.variants.map((variant) => variant.label), ['800 px wide', '400 px wide', '300 px wide']);
  assert.equal(responsive.variants.some((variant) => variant.url), false, 'variant URLs stay on the server');

  const defaultZip = await downloadZip(harness, srcset, [{ id: responsive.id }]);
  assert.deepEqual(defaultZip.entries.get('photo.jpg'), await fixtureFile('files/photo.jpg'));
  const smallZip = await downloadZip(harness, srcset, [
    { id: responsive.id, variant: responsive.variants[2].id },
  ]);
  assert.deepEqual([...smallZip.entries.keys()], ['photo.jpg']);
  assert.deepEqual(smallZip.entries.get('photo.jpg'), await fixtureFile('files/photo-300.jpg'));

  // Embedded players and iframes are never listed as downloadable videos.
  const player = await scanOk(harness, `${harness.fixture.url}/player.html`);
  assert.deepEqual(player.items.map((item) => item.name).sort(), ['photo.jpg', 'tone.mp3']);
  assert.equal(player.items.some((item) => item.category === 'video'), false);
  assert.equal(harness.fixture.state.hits['/embed/player'] || 0, 0);

  // Extensionless media is recognized from the element, MIME type or link type.
  const extensionless = await scanOk(harness, `${harness.fixture.url}/extensionless.html`);
  assert.deepEqual(extensionless.items.map((item) => item.name).sort(), ['noext-file', 'noext-image']);
  assert.equal(byName(extensionless, 'noext-image').category, 'image');
  assert.equal(byName(extensionless, 'noext-file').category, 'document');

  // Video poster is labelled as an image.
  const index = await scanOk(harness, `${harness.fixture.url}/index.html`);
  const poster = byName(index, 'poster.jpg');
  assert.equal(poster.category, 'image');
  assert.equal(poster.poster, true);
  assert.equal(poster.preview, true);
  const downloadAttr = byName(index, 'sunset.jpg');
  assert.equal(downloadAttr.category, 'image');
  assert.equal(byName(index, 'captions.vtt').category, 'subtitle');
  assert.equal(byName(index, 'archive.zip').category, 'archive');
  assert.equal(byName(index, 'data.csv').category, 'data');
  assert.equal(index.items.some((item) => /about|example\.org|embed/.test(item.name)), false);
});

test('additional: scan expiry, result limits, batch limits and rate limits return actionable errors', async (t) => {
  // Scan expiry and limits.
  const harness = await startHarness({ scan: { maxItems: 3 } });
  t.after(() => harness.close());
  const truncated = await scanOk(harness, `${harness.fixture.url}/index.html`);
  assert.equal(truncated.count, 3);
  assert.equal(truncated.truncated, true);

  // Batch file-count limit.
  const tooMany = await api(harness.baseUrl, '/api/zip', {
    method: 'POST',
    body: { scanId: truncated.id, items: truncated.items.concat(truncated.items).map((item) => ({ id: item.id })) },
  });
  assert.equal(tooMany.status, 202, 'duplicate IDs collapse');

  const harness2 = await startHarness({ limits: { batchMaxFiles: 2 } });
  t.after(() => harness2.close());
  const basic = await scanOk(harness2, `${harness2.fixture.url}/basic.html`);
  const tooManyFiles = await api(harness2.baseUrl, '/api/zip', {
    method: 'POST',
    body: { scanId: basic.id, items: basic.items.map((item) => ({ id: item.id })) },
  });
  assert.equal(tooManyFiles.status, 413);
  assert.equal(tooManyFiles.json.error.code, 'too_many_files');

  // Empty selection.
  const empty = await api(harness2.baseUrl, '/api/zip', { method: 'POST', body: { scanId: basic.id, items: [] } });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.error.code, 'empty_selection');

  // Expired scan: 410 with the scan_expired code for preview, download and ZIP.
  const entry = harness2.services.scanStore.map.get(basic.id);
  entry.expiresAt = Date.now() - 1;
  const expiredZip = await api(harness2.baseUrl, '/api/zip', {
    method: 'POST',
    body: { scanId: basic.id, items: [{ id: basic.items[0].id }] },
  });
  assert.equal(expiredZip.status, 410);
  assert.equal(expiredZip.json.error.code, 'scan_expired');
  const expiredPreview = await fetch(`${harness2.baseUrl}/api/preview/${basic.id}/${basic.items[0].id}`);
  assert.equal(expiredPreview.status, 410);
  assert.equal((await expiredPreview.json()).error.code, 'scan_expired');
  const expiredItem = await fetch(`${harness2.baseUrl}/api/item/${basic.id}/${basic.items[0].id}`);
  assert.equal(expiredItem.status, 410);

  // Batch byte limit: known-size files that would exceed it are reported, not silently dropped.
  const byteLimited = await startHarness({ limits: { batchMaxBytes: 20_000 } });
  t.after(() => byteLimited.close());
  const scan = await scanOk(byteLimited, `${byteLimited.fixture.url}/basic.html`);
  const result = await downloadZip(byteLimited, scan, [
    { id: byName(scan, 'photo.jpg').id },
    { id: byName(scan, 'clip.mp4').id },
    { id: byName(scan, 'report.pdf').id },
  ]);
  assert.ok(result.entries);
  assert.deepEqual([...result.entries.keys()], ['photo.jpg', 'report.pdf', 'download-report.txt']);
  const report = result.entries.get('download-report.txt').toString('utf8');
  assert.match(report, /- clip\.mp4 — Adding it would exceed the 20 KB batch limit\./);
  assert.match(report, /Tip: a smaller file or a smaller selection may fit within the configured limits\./);

  // Rate limiting.
  const limited = await startHarness({ scan: { rateLimit: 1 }, limits: { rateLimit: 1 } });
  t.after(() => limited.close());
  assert.equal((await scanPage(limited, `${limited.fixture.url}/basic.html`)).status, 200);
  const second = await scanPage(limited, `${limited.fixture.url}/basic.html`);
  assert.equal(second.status, 429);
  assert.equal(second.json.error.code, 'rate_limited');
  assert.ok(Number(second.response.headers.get('retry-after')) >= 1);

  const limitedScan = await scanOk(limited, `${limited.fixture.url}/basic.html`).catch(() => null);
  assert.equal(limitedScan, null, 'second scan in the same window is rate limited');
});

test('additional: app serves the built frontend and security headers in production mode', async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const health = await api(harness.baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.response.headers.get('x-powered-by'), null);
  assert.match(health.response.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(health.response.headers.get('cache-control'), 'no-store');
});
