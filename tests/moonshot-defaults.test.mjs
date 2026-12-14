// Part B of the re-review: an installed build behaves like today plus the
// observe/read/wait speedups unless a caller opts in. Every experimental
// surface below must be off by default and on only when asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startRelay, connectExecutor } from './helpers/relay-harness.mjs';
import { createAutomation } from '../extension/automation.js';
import { createWorkflowEngine } from '../server/workflow.js';
import { runAdaptiveTask } from '../server/adaptive-agent.js';

const ACTIONS = [{ type: 'click', target: { selector: '#a' } }, { type: 'click', target: { selector: '#b' } }];

function recordingExecutor() {
  const log = [];
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      const entry = { method, type: params?.type, fused: method === 'Runtime.evaluate' && !!params?.expression?.includes('const specs'), done: false };
      log.push(entry);
      await new Promise((r) => setTimeout(r, 5));
      entry.done = true;
      if (entry.fused) return { result: { value: { ok: true, results: [{ type: 'click', clicked: true }, { type: 'click', clicked: true }] } } };
      if (method === 'Runtime.evaluate') return { result: { value: 0 } };
      return {};
    },
  });
  return { executor, log };
}

test('Defaults: the daemon keeps /api/batch and /ws off unless BROWSER_RELAY_EXPERIMENTAL names them', async (t) => {
  const relay = await startRelay(t, { BROWSER_RELAY_EXPERIMENTAL: '' });
  const ext = await connectExecutor(t, relay.port);
  const base = `http://127.0.0.1:${relay.port}`;
  const batch = await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ method: 'POST', path: '/api/actions', body: { tabId: 't_AAAAAAAAAA', actions: [{ type: 'key', key: 'Enter' }] } }] }) });
  assert.equal(batch.status, 404);
  assert.equal((await batch.json()).code, 'feature_disabled');
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/ws`);
  const refused = await new Promise((resolve) => { ws.once('open', () => resolve(false)); ws.once('error', () => resolve(true)); });
  assert.equal(refused, true, '/ws upgrade is refused');
  assert.equal(ext.calls.length, 0);
  // The ordinary API still works.
  const actions = await fetch(`${base}/api/actions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tabId: 't_AAAAAAAAAA', actions: [{ type: 'key', key: 'Enter' }] }) });
  assert.equal(actions.status, 200);
  assert.equal(ext.calls.length, 1);

  const on = await startRelay(t, { BROWSER_RELAY_EXPERIMENTAL: 'batch,ws' });
  await connectExecutor(t, on.port);
  const enabled = await fetch(`http://127.0.0.1:${on.port}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ method: 'GET', path: '/api/tabs' }] }) });
  assert.equal(enabled.status, 200);
  const ws2 = new WebSocket(`ws://127.0.0.1:${on.port}/ws`);
  await new Promise((resolve, reject) => { ws2.once('open', resolve); ws2.once('error', reject); });
  ws2.close();
});

test('Defaults: workflow replay and the adaptive planner require an explicit opt-in', async () => {
  const request = async () => ({ ok: true });
  const saved = process.env.BROWSER_RELAY_EXPERIMENTAL;
  delete process.env.BROWSER_RELAY_EXPERIMENTAL;
  try {
    assert.throws(() => createWorkflowEngine({ request }), (e) => e.code === 'feature_disabled');
    await assert.rejects(runAdaptiveTask({ request, callLlm: async () => ({}), tabId: 't_AAAAAAAAAA', instruction: 'x' }), (e) => e.code === 'feature_disabled');
    assert.ok(createWorkflowEngine({ request, experimental: true }));
    process.env.BROWSER_RELAY_EXPERIMENTAL = 'workflow';
    assert.ok(createWorkflowEngine({ request }));
  } finally {
    if (saved === undefined) delete process.env.BROWSER_RELAY_EXPERIMENTAL;
    else process.env.BROWSER_RELAY_EXPERIMENTAL = saved;
  }
});

test('Defaults: no synthetic compound execution without fastPath', async () => {
  const off = recordingExecutor();
  await off.executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', observe: 'none', actions: ACTIONS }).catch(() => {});
  assert.equal(off.log.some((e) => e.fused), false, 'no fused page program by default, even on a hidden tab');

  const on = recordingExecutor();
  const fast = await on.executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', observe: 'none', fastPath: true, actions: ACTIONS });
  assert.equal(fast.ok, true);
  assert.equal(on.log.some((e) => e.fused), true, 'fastPath opts into the fused program');
});

test('Defaults: key events are sequential unless the job opted into fastPath', async () => {
  const run = async (fastPath) => {
    const order = [];
    const executor = createAutomation({
      resolveTab: async () => 1,
      send: async (_tab, method, params) => {
        if (method === 'Input.dispatchKeyEvent') {
          order.push(`start:${params.type}`);
          await new Promise((r) => setTimeout(r, 5));
          order.push(`end:${params.type}`);
        }
        return method === 'Runtime.evaluate' ? { result: { value: 0 } } : {};
      },
    });
    const res = await executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', observe: 'none', ...(fastPath ? { fastPath: true } : {}), actions: [{ type: 'key', key: 'a' }] });
    assert.equal(res.ok, true);
    return order.join(' ');
  };
  assert.equal(await run(false), 'start:keyDown end:keyDown start:keyUp end:keyUp');
  assert.equal(await run(true), 'start:keyDown start:keyUp end:keyDown end:keyUp');
});

test('Defaults: the extension refuses /api/batch from non-local transports', async () => {
  const { executor } = recordingExecutor();
  await assert.rejects(
    executor.request('POST', '/api/batch', { requests: [{ method: 'GET', path: '/api/tabs' }] }, 'remote'),
    (e) => e.code === 'feature_disabled',
  );
});
