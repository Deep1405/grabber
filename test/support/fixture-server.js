import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'site');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.csv': 'text/csv; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'application/x-subrip; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Deterministic fixture website for the acceptance tests. It runs inside the
 * test process on 127.0.0.1. Production network protections stay enabled in
 * the app; tests explicitly allow only this host and port.
 */
export async function startFixtureServer({ siteDir = SITE_DIR } = {}) {
  const state = {
    requests: [],
    lastHeaders: {},
    hits: {},
    streamClosed: false,
    slowClosed: false,
    blockedPort: null,
    streamBytesWritten: 0,
  };

  const photoBuffer = await fsp.readFile(path.join(siteDir, 'files', 'photo.jpg'));
  const reportBuffer = await fsp.readFile(path.join(siteDir, 'files', 'report.pdf'));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    state.lastHeaders[pathname] = req.headers;
    state.hits[pathname] = (state.hits[pathname] || 0) + 1;
    state.requests.push({ path: pathname, headers: req.headers });

    const send = (status, headers, body) => {
      res.writeHead(status, headers);
      res.end(body);
    };

    if (pathname === '/about') {
      send(200, { 'Content-Type': MIME['.html'] }, fs.readFileSync(path.join(siteDir, 'about.html')));
      return;
    }
    if (pathname === '/go') {
      send(302, { Location: '/nested/page.html' }, '');
      return;
    }
    if (pathname === '/redirect/file') {
      send(302, { Location: '/files/report.pdf' }, '');
      return;
    }
    if (pathname === '/redirect/metadata') {
      send(302, { Location: 'http://169.254.169.254/latest/meta-data/secret.jpg' }, '');
      return;
    }
    if (pathname === '/redirect/private') {
      send(302, { Location: 'http://10.0.0.1/secret.jpg' }, '');
      return;
    }
    if (pathname === '/redirect/ipv6-loopback') {
      send(302, { Location: 'http://[::1]/secret.jpg' }, '');
      return;
    }
    if (pathname === '/redirect/loop') {
      send(302, { Location: '/redirect/loop' }, '');
      return;
    }
    if (pathname === '/redirect/port') {
      const port = state.blockedPort || 9;
      send(302, { Location: `http://127.0.0.1:${port}/files/photo.jpg` }, '');
      return;
    }
    if (pathname === '/redirect/credentials') {
      send(302, { Location: 'http://user:pass@example.org/secret.jpg' }, '');
      return;
    }
    if (pathname === '/files/missing.jpg') {
      send(404, { 'Content-Type': 'text/html; charset=utf-8' }, '<h1>Not found</h1>');
      return;
    }
    if (pathname === '/files/truncated.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(50000) });
      res.write(photoBuffer.subarray(0, 2000));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    if (pathname === '/files/stream-large') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      const chunk = Buffer.alloc(8192, 0x61);
      let sent = 0;
      const timer = setInterval(() => {
        if (res.destroyed || sent >= 8 * 1024 * 1024) {
          clearInterval(timer);
          if (!res.writableEnded) res.end();
          return;
        }
        sent += chunk.length;
        state.streamBytesWritten += chunk.length;
        res.write(chunk);
      }, 2);
      res.on('close', () => {
        clearInterval(timer);
        state.streamClosed = true;
      });
      return;
    }
    if (pathname === '/files/slow') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      const chunk = Buffer.alloc(1024, 0x62);
      let sent = 0;
      const timer = setInterval(() => {
        if (res.destroyed || sent >= 1024 * 1024) {
          clearInterval(timer);
          if (!res.writableEnded) res.end();
          return;
        }
        sent += chunk.length;
        res.write(chunk);
      }, 25);
      res.on('close', () => {
        clearInterval(timer);
        state.slowClosed = true;
      });
      return;
    }
    if (pathname === '/download') {
      send(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="downloaded-report.pdf"',
        'Content-Length': String(reportBuffer.length),
      }, reportBuffer);
      return;
    }
    if (pathname === '/files/noext-image') {
      send(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(photoBuffer.length) }, photoBuffer);
      return;
    }
    if (pathname === '/files/not-a-file') {
      send(200, { 'Content-Type': 'text/html; charset=utf-8' }, '<!doctype html><title>Player page</title><p>Not a file</p>');
      return;
    }
    if (pathname === '/files/noext-file') {
      send(200, { 'Content-Type': 'application/pdf', 'Content-Length': String(reportBuffer.length) }, reportBuffer);
      return;
    }
    if (pathname === '/large-page') {
      send(200, { 'Content-Type': 'text/html; charset=utf-8' }, `<html><body>${'<p>padding</p>'.repeat(5000)}</body></html>`);
      return;
    }

    // Static files from the fixture site directory.
    const relative = path.normalize(pathname).replace(/^([/\\])+/, '');
    const filePath = path.resolve(siteDir, relative);
    if (!filePath.startsWith(siteDir + path.sep)) {
      send(403, { 'Content-Type': 'text/plain' }, 'Forbidden');
      return;
    }
    fs.stat(filePath, (error, stats) => {
      if (error || !stats.isFile()) {
        send(404, { 'Content-Type': 'text/html; charset=utf-8' }, '<h1>Not found</h1>');
        return;
      }
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : Math.max(0, stats.size - Number(range[2]));
        let end = range[1] && range[2] ? Number(range[2]) : stats.size - 1;
        if (!range[1]) end = stats.size - 1;
        if (start > end || start >= stats.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stats.size}` });
          res.end();
          return;
        }
        end = Math.min(end, stats.size - 1);
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stats.size}`,
          'Accept-Ranges': 'bytes',
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(stats.size), 'Accept-Ranges': 'bytes' });
      fs.createReadStream(filePath).pipe(res);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export { SITE_DIR };
