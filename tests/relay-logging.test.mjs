import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(fn, { timeoutMs = 3000, intervalMs = 25, message = 'condition timed out' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
      lastError = undefined;
    } catch (err) {
      lastError = err;
    }
    await delay(intervalMs);
  }
  if (lastError) throw lastError;
  throw new Error(message);
}

async function startRelay(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'browser-relay-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server/relay-server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      BROWSER_RELAY_HOST: '127.0.0.1',
      BROWSER_RELAY_PORT: String(port),
      BROWSER_RELAY_LOG_DIR: dir,
      BROWSER_RELAY_PROFILE: '',
      XPC_SERVICE_NAME: '',
      BROWSER_RELAY_EXTENSION_IDS: 'fakeruntimeid',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  t.after(() => { if (!child.killed) child.kill('SIGTERM'); });
  await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
    return res.ok;
  }, { timeoutMs: 5000, message: `relay did not start on port ${port}\n${output}` });
  return { port, dir, output: () => output };
}

async function connectFakeExtension(t, port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/extension`, { origin: 'chrome-extension://fakeruntimeid' });
  await once(ws, 'open');
  t.after(() => ws.close());
  ws.on('message', async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.method === 'ping') return ws.send(JSON.stringify({ method: 'pong' }));
    if (typeof msg.id !== 'number' || msg.method !== 'forwardCDPCommand') return;
    try {
      let result = {};
      if (msg.params.method === 'Runtime.evaluate') {
        result = msg.params.params?.expression?.includes('__browserRelayWait')
          ? { result: { value: { matched: false, matchCount: 0, visibleCount: 0 } } }
          : { result: { value: 'ok' } };
      }
      ws.send(JSON.stringify({ id: msg.id, result }));
    } catch (err) {
      ws.send(JSON.stringify({ id: msg.id, error: String(err) }));
    }
  });
  ws.send(JSON.stringify({
    method: 'forwardCDPEvent',
    params: {
      sessionId: 'session-log',
      method: 'Target.attachedToTarget',
      params: {
        sessionId: 'session-log',
        tabId: 't_AAAAAAAAAA',
        targetInfo: { targetId: 'target-log', type: 'page', title: 'Example', url: 'https://example.test/', attached: true },
        waitingForDebugger: false,
      },
    },
  }));
  await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/tabs`);
    const body = await res.json();
    return body.tabs?.length === 1;
  });
  return ws;
}

function readEvents(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('http.request logs status and duration on success, error and timeout without leaking URLs or bodies', async (t) => {
  const relay = await startRelay(t);
  await connectFakeExtension(t, relay.port);
  const logFile = join(relay.dir, 'browser-relay.log');

  const response = await fetch(`http://127.0.0.1:${relay.port}/api/tabs?url=https://canary.example/query&token=CANARY_QUERY`, {
    headers: { cookie: 'CANARY_COOKIE' },
  });
  assert.equal(response.status, 200);

  const evalResponse = await fetch(`http://127.0.0.1:${relay.port}/api/eval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tabId: 't_AAAAAAAAAA',
      expression: '1',
      url: 'https://canary.example/body',
      title: 'CANARY_TITLE',
      selector: '#CANARY_SELECTOR',
      text: 'CANARY_TYPED',
    }),
  });
  assert.equal(evalResponse.status, 200);

  const missing = await fetch(`http://127.0.0.1:${relay.port}/api/not-real?url=https://canary.example/missing`);
  assert.equal(missing.status, 404);

  const urlPath = await fetch(`http://127.0.0.1:${relay.port}/https://canary.example/path-secret`);
  assert.equal(urlPath.status, 404);

  const timedOut = await fetch(`http://127.0.0.1:${relay.port}/api/wait`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId: 't_AAAAAAAAAA', selector: '#CANARY_SELECTOR', timeoutMs: 100, pollMs: 50 }),
  });
  assert.equal(timedOut.status, 408);

  await waitFor(() => {
    if (!existsSync(logFile)) return false;
    const events = readEvents(logFile);
    const requests = events.filter((entry) => entry.event === 'http.request');
    const paths = new Set(requests.map((entry) => entry.path));
    return paths.has('/api/tabs') && paths.has('/api/eval') && paths.has('/api/not-real') && paths.has('/api/wait')
      && requests.filter((entry) => entry.status === 404).length >= 2;
  });
  const events = readEvents(logFile);
  const requests = events.filter((entry) => entry.event === 'http.request');

  const tabsLine = requests.find((entry) => entry.path === '/api/tabs');
  assert.equal(tabsLine.status, 200);
  assert.equal(typeof tabsLine.durationMs, 'number');
  assert.ok(tabsLine.durationMs >= 0);
  assert.deepEqual(Object.keys(tabsLine).sort(), ['durationMs', 'event', 'level', 'method', 'path', 'remote', 'status', 'timestamp']);

  const evalLine = requests.find((entry) => entry.path === '/api/eval');
  assert.equal(evalLine.status, 200);
  assert.equal(typeof evalLine.durationMs, 'number');

  const errorLine = requests.find((entry) => entry.path === '/api/not-real');
  assert.equal(errorLine.status, 404);
  assert.equal(typeof errorLine.durationMs, 'number');

  const timeoutLine = requests.find((entry) => entry.path === '/api/wait');
  assert.equal(timeoutLine.status, 408);
  assert.equal(typeof timeoutLine.durationMs, 'number');
  assert.ok(timeoutLine.durationMs >= 80, `timeout duration should include the wait, got ${timeoutLine.durationMs}`);

  const rawLog = readFileSync(logFile, 'utf8');
  const combined = `${rawLog}\n${relay.output()}`;
  for (const leaked of [
    'canary.example',
    'CANARY_',
    'CANARY_QUERY',
    'CANARY_COOKIE',
    'CANARY_SELECTOR',
    'CANARY_TITLE',
    'CANARY_TYPED',
    'token=',
  ]) {
    assert.equal(combined.includes(leaked), false, `log leaked ${leaked}`);
  }
  assert.ok(events.some((entry) => entry.event === 'api.error'), 'timeout error should still be logged');
});

test('persistent log uses the launchd profile name and rotates by size within a bounded folder', async (t) => {
  const relay = await startRelay(t, {
    XPC_SERVICE_NAME: 'org.browser-relay.acorn.service',
    BROWSER_RELAY_LOG_MAX_BYTES: '300',
  });
  const logFile = join(relay.dir, 'browser-relay-acorn.log');

  for (let i = 0; i < 12; i++) {
    const res = await fetch(`http://127.0.0.1:${relay.port}/`);
    assert.equal(res.status, 200);
  }
  const debug = await fetch(`http://127.0.0.1:${relay.port}/api/debug`);
  assert.equal(debug.status, 200);

  await waitFor(() => existsSync(logFile) && readEvents(logFile).some((entry) => entry.path === '/api/debug'));
  const files = readdirSync(relay.dir).sort();
  assert.ok(files.includes('browser-relay-acorn.log'));
  assert.ok(files.includes('browser-relay-acorn.log.1'));
  assert.ok(files.length <= 4, `expected at most active + 3 rotations, got ${files.join(', ')}`);
  assert.ok(statSync(logFile).size <= 300, `active log should stay within the limit, got ${statSync(logFile).size}`);
  let requestLines = 0;
  for (const name of files) {
    for (const line of readFileSync(join(relay.dir, name), 'utf8').split('\n').filter(Boolean)) {
      const entry = JSON.parse(line);
      if (entry.event !== 'http.request') continue;
      requestLines += 1;
      assert.equal(typeof entry.status, 'number');
      assert.equal(typeof entry.durationMs, 'number');
    }
  }
  assert.ok(requestLines >= 4, `expected retained request lines across rotations, got ${requestLines}`);
});
