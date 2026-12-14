// Regression tests for the blockers in docs/moonshot/REVIEW.md. Each test
// failed on af76bff and passes after its fix commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, connectExecutor } from './helpers/relay-harness.mjs';

const BATCH = JSON.stringify({ requests: [{ method: 'POST', path: '/api/actions', body: { tabId: 't_AAAAAAAAAA', actions: [{ type: 'key', key: 'Enter' }] } }] });

test('Blocker 1: browser-originated or non-JSON requests are rejected before dispatch', async (t) => {
  const relay = await startRelay(t);
  const ext = await connectExecutor(t, relay.port);
  const base = `http://127.0.0.1:${relay.port}`;
  const attempts = [
    // CORS "simple" request from a web page: text/plain body, page Origin.
    { path: '/api/batch', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, want: 403 },
    { path: '/api/batch', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, want: 403 },
    { path: '/api/actions', headers: { origin: 'null', 'content-type': 'application/json' }, want: 403 },
    { path: '/api/eval', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, want: 403 },
    // Originless but form-encoded: still not a JSON client.
    { path: '/api/batch', headers: { 'content-type': 'application/x-www-form-urlencoded' }, want: 415 },
    { path: '/api/actions', headers: {}, want: 415 },
    { path: '/api/click', headers: { 'content-type': 'text/plain' }, want: 415 },
    // An unrelated extension is not the connected executor.
    { path: '/api/batch', headers: { origin: 'chrome-extension://otherextension', 'content-type': 'application/json' }, want: 403 },
  ];
  for (const a of attempts) {
    const res = await fetch(base + a.path, { method: 'POST', headers: a.headers, body: BATCH });
    assert.equal(res.status, a.want, `${a.path} ${JSON.stringify(a.headers)}`);
    assert.equal((await res.json()).code, a.want === 403 ? 'untrusted_origin' : 'unsupported_media_type');
  }
  const preflight = await fetch(`${base}/api/batch`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(preflight.status, 403);
  assert.equal(ext.calls.length, 0, 'no rejected request reached the executor');
  const getRes = await fetch(`${base}/api/observe?tabId=t_AAAAAAAAAA`, { headers: { origin: 'https://evil.example' } });
  assert.equal(getRes.status, 403);
  assert.equal(ext.calls.length, 0);

  // Local JSON clients and the connected extension still work.
  const ok = await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: BATCH });
  assert.equal(ok.status, 200);
  const fromExt = await fetch(`${base}/api/batch`, { method: 'POST', headers: { origin: 'chrome-extension://fakeruntimeid', 'content-type': 'application/json' }, body: BATCH });
  assert.equal(fromExt.status, 200);
  assert.equal(ext.calls.length, 2);
});

test('Blocker 2: a cancelled compound page program is told to stop and holds the tab until it settles', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const sent = [];
  let finishProgram;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      sent.push({ method, expression: params?.expression || '' });
      if (method === 'Runtime.evaluate' && params.awaitPromise && params.expression.includes('const specs'))
        return new Promise((resolve) => { finishProgram = resolve; });
      if (method === 'Runtime.evaluate' && params.expression.includes('f() === true')) return { result: { value: true } };
      if (method === 'Runtime.evaluate') return { result: { value: 0 } };
      return {};
    },
  });
  const taskId = `job_${crypto.randomUUID()}`;
  const pending = executor.request('POST', '/api/actions', {
    tabId: 't_AAAAAAAAAA', sessionId: 's1', taskId, fastPath: true, observe: 'none',
    actions: [{ type: 'wait', target: { selector: '#late' }, timeoutMs: 2000 }, { type: 'click', target: { selector: '#late' } }],
  });
  await new Promise((r) => setTimeout(r, 20));
  executor.request('POST', `/api/tasks/${taskId}/cancel`, { sessionId: 's1' });
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.task.status, 'cancelled');
  assert.ok(sent.some((c) => c.expression.includes('f() === true')), 'stop flag raised in page');

  // The next job on the tab must wait until the old program has settled.
  let nextStarted = false;
  const next = executor.request('POST', '/api/evaluate', { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '1' })
    .then((r) => { nextStarted = true; return r; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(nextStarted, false, 'tab stays held while the old program can still run');
  finishProgram({ result: { value: { ok: false, results: [], error: { code: 'task_cancelled' } } } });
  await next;
  assert.equal(nextStarted, true);
});

test('Blocker 2: an unconfirmed stop (page tampered with the hook) holds the tab until the program settles', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  let finishProgram;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method === 'Runtime.evaluate' && params.awaitPromise && params.expression.includes('const specs'))
        return new Promise((resolve) => { finishProgram = resolve; });
      if (method === 'Runtime.evaluate' && params.expression.includes('f() === true')) return { result: { value: false } };
      if (method === 'Runtime.evaluate') return { result: { value: 0 } };
      return {};
    },
  });
  const taskId = `job_${crypto.randomUUID()}`;
  const pending = executor.request('POST', '/api/actions', {
    tabId: 't_AAAAAAAAAA', sessionId: 's1', taskId, fastPath: true, observe: 'none',
    actions: [{ type: 'wait', target: { selector: '#late' }, timeoutMs: 5000 }, { type: 'click', target: { selector: '#late' } }],
  });
  await new Promise((r) => setTimeout(r, 20));
  executor.request('POST', `/api/tasks/${taskId}/cancel`, { sessionId: 's1' });
  await pending;
  let nextStarted = false;
  const next = executor.request('POST', '/api/evaluate', { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '1' })
    .then(() => { nextStarted = true; });
  await new Promise((r) => setTimeout(r, 2300));
  assert.equal(nextStarted, false, 'no 2 s release when the stop was not confirmed');
  finishProgram({ result: { value: { ok: false, results: [] } } });
  await next;
});
