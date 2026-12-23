// Web pages must not reach the relay: DNS rebinding arrives with a foreign Host,
// and a page posing as the extension arrives with its own Origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

const root = fileURLToPath(new URL('..', import.meta.url));
// Chrome's id for an unpacked extension: its path, hashed, spelled in a-p.
const ownId = [...createHash('sha256').update(join(root, 'extension')).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const own = `chrome-extension://${ownId}`;
const stranger = `chrome-extension://${'a'.repeat(32)}`;

async function startRelay(t, env = {}) {
  const reservation = net.createServer();
  await new Promise((r) => reservation.listen(0, '127.0.0.1', r));
  const { port } = reservation.address();
  await new Promise((r) => reservation.close(r));
  const logDir = await mkdtemp(join(tmpdir(), 'relay-guard-'));
  const child = spawn(process.execPath, ['server/relay-server.js'], {
    cwd: root,
    env: { ...process.env, BROWSER_RELAY_HOST: '127.0.0.1', BROWSER_RELAY_PORT: String(port), BROWSER_RELAY_LOG_DIR: logDir,
      BROWSER_RELAY_EXPERIMENTAL: 'ws', BROWSER_RELAY_EXTENSION_IDS: '', ...env },
    stdio: 'ignore',
  });
  t.after(async () => {
    // Windows cannot remove the log folder until the relay has exited.
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await rm(logDir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return { port, child }; } catch { /* starting */ }
    await delay(50);
  }
  throw new Error('relay did not start');
}

const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, headers, setHost: headers.host === undefined }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end();
});

// Resolves to 101 (opened, then closed again) or the refusal status.
const upgrade = (port, path, headers) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  ws.on('open', () => { ws.close(); ws.once('close', () => resolve(101)); });
  ws.on('unexpected-response', (req, res) => { req.destroy(); resolve(res.statusCode); });
  ws.on('error', reject);
});

test('HTTP answers only loopback Host names with the relay port', async (t) => {
  const { port, child } = await startRelay(t);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LocalHost:${port}`, `[::1]:${port}`])
    assert.equal(await get(port, '/api/debug', { host }), 200, host);
  for (const host of [`evil.example:${port}`, 'evil.example', `127.0.0.1.evil.example:${port}`, `localhost.evil.example:${port}`,
    `0.0.0.0:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `user@127.0.0.1:${port}`, 'bad host', '['])
    for (const path of ['/', '/api/debug', '/api/tabs', '/json/list', '/extension/status'])
      assert.equal(await get(port, path, { host }), 403, `${host} ${path}`);
  assert.equal(child.exitCode, null, 'a malformed Host must not stop the relay');
});

test('every WebSocket upgrade refuses a foreign Host', async (t) => {
  const { port } = await startRelay(t);
  for (const path of ['/extension', '/cdp', '/ws']) {
    const headers = { host: `evil.example:${port}`, ...(path === '/extension' ? { origin: own } : {}) };
    assert.equal(await upgrade(port, path, headers), 403, path);
  }
  assert.equal(await upgrade(port, '/cdp', {}), 101);
  assert.equal(await upgrade(port, '/ws', {}), 101);
});

test('/extension accepts only the Browser Relay extension Origin', async (t) => {
  const { port } = await startRelay(t);
  for (const origin of [undefined, 'null', 'https://evil.example', `http://127.0.0.1:${port}`])
    assert.equal(await upgrade(port, '/extension', origin ? { origin } : {}), 403, String(origin));
  // Known limit: the id check is not applied on Windows (see server/extension-id.js).
  for (const origin of [stranger, `${own}.evil.example`])
    assert.equal(await upgrade(port, '/extension', { origin }), process.platform === 'win32' ? 101 : 403, origin);
  assert.equal(await upgrade(port, '/extension', { origin: own }), 101);
});

test('an extension loaded from another folder can be named in BROWSER_RELAY_EXTENSION_IDS', async (t) => {
  const { port } = await startRelay(t, { BROWSER_RELAY_EXTENSION_IDS: ` ${'b'.repeat(32)} , ${'a'.repeat(32)}` });
  assert.equal(await upgrade(port, '/extension', { origin: stranger }), 101);
  assert.equal(await upgrade(port, '/extension', { origin: own }), 101);
});

test('a malformed request gets an error and the relay keeps running', async (t) => {
  const { port, child } = await startRelay(t);
  const send = (head) => new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(`${head}Host: 127.0.0.1:${port}\r\n\r\n`));
    let reply = '';
    socket.on('data', (chunk) => { reply += chunk; socket.destroy(); });
    socket.on('close', () => resolve(reply.split('\r\n')[0]));
    socket.on('error', reject);
  });
  assert.match(await send('GET http://[ HTTP/1.1\r\nConnection: close\r\n'), / 400 /);
  assert.match(await send('GET http://[ HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'), / 400 /);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  assert.equal(child.exitCode, null);
});
