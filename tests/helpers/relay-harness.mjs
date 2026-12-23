// Spawns an isolated relay on a free port and a fake extension that speaks
// protocol 2, so moonshot regression tests can exercise HTTP and WS routes.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '../../extension/protocol.js';

export async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function waitFor(fn, { timeoutMs = 3000, intervalMs = 25, message = 'condition timed out' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (err) { lastError = err; }
    await delay(intervalMs);
  }
  if (lastError) throw lastError;
  throw new Error(message);
}

export async function startRelay(t, env = {}, host = '127.0.0.1') {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server/relay-server.js'], {
    cwd: new URL('../..', import.meta.url),
    env: { ...process.env, BROWSER_RELAY_HOST: host, BROWSER_RELAY_PORT: String(port), BROWSER_RELAY_EXPERIMENTAL: 'batch,ws', BROWSER_RELAY_EXTENSION_IDS: 'fakeruntimeid,extfirst,extsecond', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  t.after(() => { if (!child.killed) child.kill('SIGTERM'); });
  // Any reply means it is listening: a relay bound off loopback refuses the Host.
  await waitFor(async () => (await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(500) })).status,
    { timeoutMs: 5000, message: `relay did not start on ${port}\n${output}` });
  return { port, child, output: () => output };
}

// `automation(method, path, body)` answers BrowserRelay.automation commands.
export async function connectExecutor(t, port, automation = async () => ({ ok: true }), { runtimeId = 'fakeruntimeid' } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/extension`, { origin: `chrome-extension://${runtimeId}` });
  await once(ws, 'open');
  t.after(() => ws.close());
  const calls = [];
  ws.send(JSON.stringify({ method: 'BrowserRelay.hello', params: { protocolVersion: PROTOCOL_VERSION, extensionVersion: 'test', runtimeId, features: [] } }));
  ws.on('message', async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.method === 'ping') return ws.send(JSON.stringify({ method: 'pong' }));
    if (typeof msg.id !== 'number' || msg.method !== 'forwardCDPCommand') return;
    const { method, params } = msg.params;
    if (method !== 'BrowserRelay.automation') return ws.send(JSON.stringify({ id: msg.id, result: {} }));
    calls.push(params);
    try { ws.send(JSON.stringify({ id: msg.id, result: await automation(params.method, params.path, params.body) })); }
    catch (err) { ws.send(JSON.stringify({ id: msg.id, error: err.message })); }
  });
  await delay(50);
  return { ws, calls };
}
