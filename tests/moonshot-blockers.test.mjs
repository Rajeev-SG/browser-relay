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
