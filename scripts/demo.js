#!/usr/bin/env node
/**
 * Development-only demo server for trying the UI against the project's own
 * fixture website (test/fixtures/site) when localhost is otherwise blocked by
 * the SSRF policy. It is NOT used by `pnpm start` and must never be exposed
 * publicly.
 *
 *   pnpm build && node scripts/demo.js
 *   → http://127.0.0.1:4173
 */
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { startFixtureServer } from '../test/support/fixture-server.js';

const port = Number(process.env.DEMO_PORT || 4173);
const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'grabber-demo-'));
const fixture = await startFixtureServer();

const config = loadConfig({
  env: process.env,
  overrides: {
    host: '127.0.0.1',
    port,
    tempDir,
    logRequests: true,
    network: {
      allowedPorts: [80, 443, fixture.port],
      // Demo-only: allow the local fixture server this script just started.
      allowPrivateHosts: [{ host: '127.0.0.1', port: fixture.port }],
    },
    scan: { rateLimit: 1000 },
    limits: { rateLimit: 1000 },
  },
});

const { app, services } = createApp({ config });
const server = http.createServer(app);
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

console.log(`Grabber demo UI:      http://127.0.0.1:${port}`);
console.log(`Fixture website:      ${fixture.url}`);
console.log(`Fixture pages:        ${fixture.url}/basic.html`);
console.log(`                      ${fixture.url}/index.html`);
console.log(`                      ${fixture.url}/srcset.html`);
console.log(`                      ${fixture.url}/truncated.html`);
console.log(`                      ${fixture.url}/player.html`);
console.log(`                      ${fixture.url}/slow.html`);
console.log('Demo only: 127.0.0.1 on the fixture port is allowlisted. Ctrl+C to stop.');

async function shutdown() {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(() => resolve()));
  await services.close();
  await fixture.close();
  await fsp.rm(tempDir, { recursive: true, force: true });
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
