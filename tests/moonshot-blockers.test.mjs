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

test('Blocker 3: cancelling a batch task cancels its child jobs and reports partial progress', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      // The first child's evaluate hangs until it is cancelled.
      if (method === 'Runtime.evaluate' && params.expression === 'hang') return new Promise(() => {});
      if (method === 'Runtime.evaluate') return { result: { value: 1 } };
      return {};
    },
  });
  const batchId = `job_${crypto.randomUUID()}`;
  const pending = executor.request('POST', '/api/batch', {
    taskId: batchId, sessionId: 's1', parallel: false,
    requests: [
      { id: 'a', method: 'POST', path: '/api/evaluate', body: { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: 'hang' } },
      { id: 'b', method: 'POST', path: '/api/evaluate', body: { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '2' } },
    ],
  });
  await new Promise((r) => setTimeout(r, 30));
  const status = await executor.request('GET', `/api/tasks/${batchId}?sessionId=s1`);
  assert.equal(status.task.kind, 'batch');
  assert.equal(status.task.children[0].status, 'running');
  const cancel = await executor.request('POST', `/api/tasks/${batchId}/cancel`, { sessionId: 's1' });
  assert.equal(cancel.task.cancellationRequested, true);
  const result = await Promise.race([pending, new Promise((_, rej) => setTimeout(() => rej(new Error('batch kept running')), 2000))]);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'task_cancelled');
  assert.equal(result.taskId, batchId);
  assert.equal(result.results[0].ok, false);
  assert.match(result.results[0].taskId, /^job_/);
  assert.equal(result.results[1].skipped, true, 'later children are not started');
  assert.deepEqual(result.task.children.map((c) => c.status), ['cancelled', 'skipped']);
});

test('Blocker 3: WS SDK cancels server-side work on abort and timeout; pre-aborted signals reject cleanly', async (t) => {
  const { startRelay, connectExecutor } = await import('./helpers/relay-harness.mjs');
  const { createWsTransport } = await import('../server/sdk.js');
  const relay = await startRelay(t);
  const ext = await connectExecutor(t, relay.port, async (method, path) => {
    if (path === '/api/actions') return new Promise(() => {});
    if (path === '/api/evaluate') throw new Error('executor exploded');
    if (path.endsWith('/cancel')) return { ok: true, task: { status: 'cancelled', completedActions: 1 } };
    return { ok: true };
  });
  const ws = createWsTransport({ url: `http://127.0.0.1:${relay.port}` });
  t.after(() => ws.close());
  const body = { tabId: 't_AAAAAAAAAA', sessionId: 's1', actions: [{ type: 'key', key: 'Enter' }] };

  await assert.rejects(ws('POST', '/api/actions', body, { signal: AbortSignal.abort() }), (e) => e.code === 'request_cancelled');

  const timedOut = await ws('POST', '/api/actions', body, { timeoutMs: 100 }).catch((e) => e);
  assert.equal(timedOut.code, 'request_timeout');
  assert.match(timedOut.payload.taskId, /^job_/);
  assert.equal(timedOut.payload.task.completedActions, 1, 'partial progress returned');
  assert.ok(ext.calls.some((c) => c.path === `/api/tasks/${timedOut.payload.taskId}/cancel`));

  const controller = new AbortController();
  const aborted = ws('POST', '/api/actions', body, { signal: controller.signal }).catch((e) => e);
  setTimeout(() => controller.abort(), 50);
  const abortErr = await aborted;
  assert.equal(abortErr.code, 'request_cancelled');
  assert.ok(ext.calls.some((c) => c.path === `/api/tasks/${abortErr.payload.taskId}/cancel`));

  // A relay-side failure cancels the task instead of leaving it running.
  const failed = await ws('POST', '/api/evaluate', { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '1' }).catch((e) => e);
  assert.ok(failed instanceof Error);
  const { waitFor } = await import('./helpers/relay-harness.mjs');
  await waitFor(() => ext.calls.some((c) => c.path === `/api/tasks/${failed.payload.taskId}/cancel`));
});

test('Blocker 4: assertions need a boolean true; pending promises and truthy values do not verify', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method !== 'Runtime.evaluate') return {};
      // Run the fused page program for real (it needs no DOM for expression asserts).
      if (params.expression.includes('const specs')) return { result: { value: await (0, eval)(params.expression) } };
      if (params.expression === '"yes"') return { result: { value: 'yes' } };
      return { result: { value: true } };
    },
  });
  const run = (actions) => executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', sessionId: 's1', fastPath: true, observe: 'none', actions });
  const pendingFalse = await run([{ type: 'assert', expression: 'Promise.resolve(false)' }, { type: 'assert', expression: 'true' }]);
  assert.equal(pendingFalse.ok, false, 'a promise of false must not pass');
  assert.equal(pendingFalse.code, 'assertion_failed');
  const truthy = await run([{ type: 'assert', expression: '({})' }, { type: 'assert', expression: 'true' }]);
  assert.equal(truthy.ok, false, 'a truthy object is not a confirmed outcome');
  const ok = await run([{ type: 'assert', expression: 'Promise.resolve(true)' }, { type: 'assert', expression: '1 === 1' }]);
  assert.equal(ok.ok, true);
  const single = await run([{ type: 'assert', expression: '"yes"' }]);
  assert.equal(single.ok, false, 'non-compound path also needs boolean true');
});

test('Blocker 4: replay and planner report success only for completed, verified tasks', async () => {
  const { createWorkflowEngine } = await import('../server/workflow.js');
  const { runAdaptiveTask } = await import('../server/adaptive-agent.js');
  // A response that never says ok:false but confirms nothing.
  const engine = createWorkflowEngine({ experimental: true, request: async () => ({}) });
  engine.compileAndRegister({ id: 'wf', urlPattern: 'https://app.test/*', actions: [{ type: 'click', target: { selector: '#go' } }], verifyActions: [{ type: 'assert', target: { selector: '#out' } }] });
  const replay = await engine.replay('wf', { tabId: 't_AAAAAAAAAA' });
  assert.equal(replay.ok, false);

  const completedNoAsserts = createWorkflowEngine({ experimental: true, request: async () => ({ ok: true, task: { status: 'completed', results: [{ type: 'click' }] } }) });
  completedNoAsserts.compileAndRegister({ id: 'wf', urlPattern: 'https://app.test/*', actions: [{ type: 'click', target: { selector: '#go' } }], verifyActions: [{ type: 'assert', target: { selector: '#out' } }] });
  const unverified = await completedNoAsserts.replay('wf', { tabId: 't_AAAAAAAAAA' });
  assert.equal(unverified.verified, false);

  // An empty done turn must not count as a verified completion.
  const request = async (_m, path) => (path === '/api/observe' ? { ok: true, snapshot: '' } : { ok: true, value: {} });
  const callLlm = async () => ({ content: JSON.stringify({ actions: [], done: true }), latencyMs: 1, tokens: { input: 1, output: 1 }, costUsd: 0 });
  const planned = await runAdaptiveTask({ experimental: true, request, callLlm, tabId: 't_AAAAAAAAAA', instruction: 'x', maxTurns: 2 });
  assert.equal(planned.ok, false);
});

test('Blocker 5: workflow urlPattern is checked in the browser before any step, for replay and every batch item', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const { createWorkflowEngine } = await import('../server/workflow.js');
  let href = 'https://bank.evil.test/transfer';
  const dispatched = [];
  const executor = createAutomation({
    resolveTab: async (id) => (id === 't_AAAAAAAAAA' ? 1 : 2),
    send: async (tab, method, params) => {
      if (method === 'Runtime.evaluate' && params.expression === 'location.href') return { result: { value: tab === 1 ? href : 'https://app.test/form' } };
      if (method === 'Runtime.evaluate') { dispatched.push({ tab, expression: params.expression.slice(0, 30) }); return { result: { value: { ok: true, results: [{ type: 'click', clicked: true }, { type: 'assert', asserted: true }] } } }; }
      if (method.startsWith('Input.') || method.startsWith('DOM.')) dispatched.push({ tab, method });
      return {};
    },
  });
  const engine = createWorkflowEngine({ experimental: true, request: (m, p, b) => executor.request(m, p, b) });
  assert.throws(() => engine.compileAndRegister({ id: 'loose', actions: [{ type: 'click', target: { selector: '#go' } }] }), /urlPattern is required/);
  assert.throws(() => engine.compileAndRegister({ id: 'bad', urlPattern: 'https://app.test*', actions: [{ type: 'click', target: { selector: '#go' } }] }), /origin/);
  engine.compileAndRegister({
    id: 'pay', urlPattern: 'https://app.test/form*',
    actions: [{ type: 'click', target: { selector: '#pay' } }],
    verifyActions: [{ type: 'assert', target: { selector: '#done' } }],
  });

  const wrongSite = await engine.replay('pay', { tabId: 't_AAAAAAAAAA', sessionId: 's1', fastPath: true });
  assert.equal(wrongSite.ok, false);
  assert.equal(wrongSite.code, 'precondition_failed');
  assert.equal(dispatched.length, 0, 'nothing ran on the wrong site');

  const batch = await engine.replayBatch('pay', [{}, {}], { workers: [{ tabId: 't_AAAAAAAAAA', sessionId: 's1' }, { tabId: 't_BBBBBBBBBB', sessionId: 's2' }], fastPath: true });
  assert.equal(batch.results[0].ok, false);
  assert.equal(batch.results[0].code, 'precondition_failed');
  assert.equal(batch.results[1].ok, true, 'the item on the right page still runs');
  assert.ok(dispatched.every((d) => d.tab === 2), 'only the matching tab was touched');

  href = 'https://app.test/form?step=1';
  dispatched.length = 0;
  const rightSite = await engine.replay('pay', { tabId: 't_AAAAAAAAAA', sessionId: 's1', fastPath: true });
  assert.equal(rightSite.ok, true);
});

test('Blocker 6: no fallback after a partly applied replay; compile only complete traces from an untouched page', async () => {
  const { createWorkflowEngine } = await import('../server/workflow.js');
  const { runAdaptiveTask } = await import('../server/adaptive-agent.js');
  const asserted = (actions) => actions.map((a) => (a.type === 'assert' ? { type: 'assert', asserted: true } : { type: a.type }));
  let mode = 'partial';
  let llmCalls = 0;
  const actionCalls = [];
  const request = async (_m, path, body) => {
    if (path === "/api/capabilities") return { ok: true, features: ["expect-url"] };
    if (path === '/api/observe') return { ok: true, snapshot: '' };
    if (path === '/api/evaluate') return { ok: true, value: { url: 'https://app.test/form', controls: [] } };
    actionCalls.push(body.actions.map((a) => a.type).join(','));
    if (mode === 'partial') // fill (a write) applied, then the assertion failed
      return { ok: false, code: 'assertion_failed', message: 'no receipt', task: { status: 'failed', completedActions: 1 } };
    if (mode === 'plannerPartial' && actionCalls.length === 1)
      return { ok: false, code: 'element_obscured', message: 'covered', task: { status: 'failed', completedActions: 1 } };
    return { ok: true, task: { status: 'completed', completedActions: body.actions.length, results: asserted(body.actions) } };
  };
  const callLlm = async () => {
    llmCalls++;
    return { content: JSON.stringify({ actions: [{ type: 'click', selector: '#add' }, { type: 'click', selector: '#save' }], verifyActions: [{ type: 'assert', selector: '#ok' }], done: true }), latencyMs: 1, tokens: { input: 1, output: 1 }, costUsd: 0 };
  };

  const engine = createWorkflowEngine({ experimental: true, request });
  engine.compileAndRegister({ id: 'pay', urlPattern: 'https://app.test/form*', actions: [{ type: 'fill', target: { selector: '#amt' }, text: '5' }], verifyActions: [{ type: 'assert', target: { selector: '#receipt' } }] });
  const stopped = await runAdaptiveTask({ experimental: true, request, workflowEngine: engine, callLlm, tabId: 't_AAAAAAAAAA', workflowId: 'pay', instruction: 'pay' });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.code, 'partial_replay');
  assert.equal(llmCalls, 0, 'no planner run on a page the replay already changed');

  // Planner: the first batch applied a click then failed; the retry succeeded.
  mode = 'plannerPartial';
  actionCalls.length = 0;
  const engine2 = createWorkflowEngine({ experimental: true, request });
  const healed = await runAdaptiveTask({ experimental: true, request, workflowEngine: engine2, callLlm, tabId: 't_AAAAAAAAAA', workflowId: 'cart', instruction: 'add' });
  assert.equal(healed.ok, true);
  assert.equal(healed.traceComplete, false);
  assert.equal(healed.compiledWorkflowVersion, null, 'incomplete trace is not compiled');
  assert.equal(engine2.get('cart'), null);
});

test('Should-fix: observe cache honours includeNodes and is invalidated by evaluation and failed actions', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  let axCalls = 0;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1', url: 'https://example.test/' } } };
      if (method === 'Accessibility.getFullAXTree') { axCalls++; return { nodes: [{ nodeId: '1', role: { value: 'button' }, name: { value: 'Go' }, backendDOMNodeId: 10 }] }; }
      if (method === 'Runtime.evaluate' && params.expression === 'boom') return { exceptionDetails: { text: 'boom' } };
      if (method === 'Runtime.evaluate')
        return { result: { value: { url: 'https://example.test/', title: 'T', viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, dpr: 1 }, readyState: 'complete', background: false } } };
      return {};
    },
  });
  const obs = (extra = {}) => executor.request('POST', '/api/observe', { tabId: 't_AAAAAAAAAA', sessionId: 's1', cacheMs: 5000, ...extra });
  await obs();
  const withNodes = await obs({ includeNodes: true });
  assert.ok(Array.isArray(withNodes.nodes), 'includeNodes is never served from a node-less cache entry');
  assert.notEqual(withNodes.cached, true);
  await obs();
  const before = axCalls;
  assert.equal((await obs()).cached, true);
  await executor.request('POST', '/api/evaluate', { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '1' });
  assert.notEqual((await obs()).cached, true, 'evaluation invalidates the cache');
  assert.equal((await obs()).cached, true);
  await executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', sessionId: 's1', observe: 'none', actions: [{ type: 'assert', expression: 'boom' }] });
  assert.notEqual((await obs()).cached, true, 'a failed action invalidates the cache');
  assert.ok(axCalls > before);
});

test('Blocker 6: the interrupted action and expression asserts count as possible writes', async () => {
  const { countMutations } = await import('../server/workflow.js');
  const fill = { type: 'fill', target: { selector: '#a' }, text: 'x' };
  const click = { type: 'click', target: { selector: '#b' } };
  const jsAssert = { type: 'assert', expression: 'window.pay()' };
  const cssAssert = { type: 'assert', target: { selector: '#ok' } };
  // Click interrupted by a transport timeout may have been dispatched.
  assert.equal(countMutations([click, cssAssert], 0, 'cdp_timeout'), 1);
  // Target never resolved: nothing dispatched.
  assert.equal(countMutations([click, cssAssert], 0, 'invalid_target'), 0);
  assert.equal(countMutations([fill, jsAssert], 1, 'assertion_failed'), 2, 'a failed expression assert already ran page JavaScript');
  assert.equal(countMutations([cssAssert, jsAssert], 2), 1, 'expression asserts run page JavaScript');
  assert.equal(countMutations([{ type: 'mystery' }], 1), 1, 'unknown types are not read-only');
  assert.equal(countMutations([click], null), null);
});

test('Should-fix: WS RPC rejects duplicate pending ids, caps pending requests and validates envelopes', async (t) => {
  const { startRelay, connectExecutor } = await import('./helpers/relay-harness.mjs');
  const { WebSocket } = await import('ws');
  const { once } = await import('node:events');
  const relay = await startRelay(t);
  await connectExecutor(t, relay.port, async (_m, path) => (path === '/api/actions' ? new Promise(() => {}) : { ok: true }));
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/ws`);
  await once(ws, 'open');
  t.after(() => ws.terminate());
  const replies = [];
  ws.on('message', (raw) => replies.push(JSON.parse(raw.toString())));
  const send = (msg) => ws.send(JSON.stringify(msg));
  const body = { tabId: 't_AAAAAAAAAA', sessionId: 's1', actions: [{ type: 'key', key: 'Enter' }] };
  send({ id: 'dup', method: 'POST', path: '/api/actions', body });
  send({ id: 'dup', method: 'POST', path: '/api/actions', body });
  send({ id: 'bad', method: 7, path: '/api/actions' });
  send({ id: { x: 1 }, path: '/api/tabs' });
  for (let i = 0; i < 70; i++) send({ id: `p${i}`, method: 'POST', path: '/api/actions', body });
  const { waitFor } = await import('./helpers/relay-harness.mjs');
  await waitFor(() => replies.filter((r) => r.code === 'too_many_pending').length >= 7);
  assert.equal(replies.find((r) => r.id === 'dup')?.code, 'duplicate_request_id');
  assert.equal(replies.find((r) => r.id === 'bad')?.code, 'invalid_request');
  assert.ok(replies.some((r) => r.id === null && r.code === 'invalid_request'));
  assert.equal(replies.filter((r) => r.code === 'too_many_pending').length, 7, '63 + dup = 64 pending, the rest refused');
});

test('Should-fix: /ws refuses non-loopback peers even when the relay binds a wider host', async (t) => {
  const os = await import('node:os');
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (!lan) return t.skip('no non-loopback IPv4 interface');
  const { startRelay } = await import('./helpers/relay-harness.mjs');
  const { WebSocket } = await import('ws');
  // Bind only to the LAN address for the life of this test; no extension attaches.
  const relay = await startRelay(t, { BROWSER_RELAY_HOST: lan.address }, lan.address);
  // A forged loopback Host gets past the Host check; the peer address must still refuse it.
  const ws = new WebSocket(`ws://${lan.address}:${relay.port}/ws`, { headers: { host: `127.0.0.1:${relay.port}` } });
  const status = await new Promise((resolve) => {
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('open', () => resolve(101));
    ws.on('error', () => resolve('error'));
  });
  ws.terminate();
  assert.equal(status, 403);
});

test('Should-fix: SDK batch puts the session on GET children in the query', async () => {
  const { createBrowser } = await import('../server/sdk.js');
  let sent;
  const browser = createBrowser({ sessionId: 'lease-1', request: async (_m, path, body) => { if (path === '/api/batch') sent = body; return { ok: true }; } });
  await browser.batch([
    { method: 'GET', path: '/api/observe?tabId=t_AAAAAAAAAA' },
    { method: 'POST', path: '/api/read', body: { tabId: 't_AAAAAAAAAA' } },
  ]);
  await browser.dispose().catch(() => {});
  assert.equal(new URL(sent.requests[0].path, 'http://x').searchParams.get('sessionId'), 'lease-1');
  assert.equal(sent.requests[1].body.sessionId, 'lease-1');
});

test('Re-review 3: batch cancel reaches only server-owned child jobs and never another session', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const executor = createAutomation({
    // Tab C never resolves, so a child aimed at it stays "running".
    resolveTab: async (id) => (id === 't_CCCCCCCCCC' ? new Promise(() => {}) : 1),
    send: async (_tab, method, params) => {
      if (method === 'Runtime.evaluate' && params.expression === 'hang') return new Promise(() => {});
      return { result: { value: 1 } };
    },
  });
  const victim = `job_${crypto.randomUUID()}`;
  const victimRun = executor.request('POST', '/api/evaluate', { tabId: 't_AAAAAAAAAA', sessionId: 'A', taskId: victim, expression: 'hang' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  const batchId = `job_${crypto.randomUUID()}`;
  const pending = executor.request('POST', '/api/batch', {
    taskId: batchId, sessionId: 'B', parallel: true,
    requests: [
      { id: 'steal', method: 'POST', path: '/api/evaluate', body: { tabId: 't_CCCCCCCCCC', sessionId: 'B', taskId: victim, expression: '1' } },
      { id: 'hang', method: 'POST', path: '/api/evaluate', body: { tabId: 't_CCCCCCCCCC', sessionId: 'B', expression: '1' } },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));
  await executor.request('POST', `/api/tasks/${batchId}/cancel`, { sessionId: 'B' });
  const victimTask = await executor.request('GET', `/api/tasks/${victim}?sessionId=A`);
  assert.equal(victimTask.task.status, 'running', "B's batch cancel must not abort A's job");
  // Direct cancel of another session's job by id is refused by the queue too.
  const { createTaskQueue } = await import('../extension/tasks.js');
  const q = createTaskQueue();
  const { id } = q.start(1, () => new Promise(() => {}), 5000, undefined, 'A');
  assert.throws(() => q.cancel(id, 'task_cancelled', 'B'), /another session/);
  q.cancel(id, 'task_cancelled', 'A');
  await executor.request('POST', `/api/tasks/${victim}/cancel`, { sessionId: 'A' });
  await victimRun;
  void pending;
});

test('Re-review 3: a batch with a malformed child is still finalised', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const executor = createAutomation({ resolveTab: async () => 1, send: async () => ({ result: { value: 1 } }) });
  const batchId = `job_${crypto.randomUUID()}`;
  const res = await executor.request('POST', '/api/batch', {
    taskId: batchId, sessionId: 's1',
    requests: [{ id: 'bad', method: 'POST', path: 'http://[bad' }, { id: 'ok', method: 'POST', path: '/api/evaluate', body: { tabId: 't_AAAAAAAAAA', sessionId: 's1', expression: '1' } }],
  });
  assert.equal(res.results[0].code, 'invalid_request');
  assert.equal(res.results[1].ok, true);
  const status = await executor.request('GET', `/api/tasks/${batchId}?sessionId=s1`);
  assert.ok(status.task.finishedAt, 'outer batch finalised');
});

test('Re-review 3: WS does not dispatch for a socket that closed while waiting for the executor', async (t) => {
  const { startRelay, connectExecutor } = await import('./helpers/relay-harness.mjs');
  const { WebSocket } = await import('ws');
  const { once } = await import('node:events');
  const relay = await startRelay(t, { BROWSER_RELAY_EXPERIMENTAL: 'ws' });
  const body = { tabId: 't_AAAAAAAAAA', sessionId: 's1', actions: [{ type: 'key', key: 'Enter' }] };
  const stay = new WebSocket(`ws://127.0.0.1:${relay.port}/ws`);
  const leave = new WebSocket(`ws://127.0.0.1:${relay.port}/ws`);
  await Promise.all([once(stay, 'open'), once(leave, 'open')]);
  t.after(() => stay.terminate());
  const reply = new Promise((resolve) => stay.once('message', (raw) => resolve(JSON.parse(raw.toString()))));
  stay.send(JSON.stringify({ id: 'stay', method: 'POST', path: '/api/actions', body }));
  leave.send(JSON.stringify({ id: 'leave', method: 'POST', path: '/api/actions', body: { ...body, sessionId: 's2' } }));
  await new Promise((r) => setTimeout(r, 100));
  leave.close();
  await once(leave, 'close');
  // The executor connects only after one client has gone.
  const ext = await connectExecutor(t, relay.port);
  const answered = await reply;
  assert.equal(answered.ok, true, 'a waiting request runs once the executor has said hello');
  await new Promise((r) => setTimeout(r, 200));
  const sessions = ext.calls.filter((c) => c.path === '/api/actions').map((c) => c.body.sessionId);
  assert.deepEqual(sessions, ['s1'], 'nothing dispatched for the closed socket');
});

test('Re-review 4: replay and batch replay fail when a required assertion slot is unconfirmed', async () => {
  const { createWorkflowEngine } = await import('../server/workflow.js');
  const tpl = { id: 'wf', urlPattern: 'https://app.test/*', actions: [{ type: 'assert', target: { selector: '#pre' } }, { type: 'click', target: { selector: '#go' } }], verifyActions: [{ type: 'assert', target: { selector: '#done' } }] };
  // Completed task: an earlier assert passed, but the required verify slot is a wait.
  const task = { status: 'completed', completedActions: 3, results: [{ type: 'assert', asserted: true }, { type: 'click' }, { type: 'wait', matched: true }] };
  const engine = createWorkflowEngine({ experimental: true, request: async (_m, path, body) => (path === '/api/capabilities' ? { ok: true, features: ['expect-url'] } : path === '/api/batch'
    ? { ok: true, results: body.requests.map(() => ({ ok: true, result: { ok: true, task } })) }
    : { ok: true, task }) });
  engine.compileAndRegister(tpl);
  const replay = await engine.replay('wf', { tabId: 't_AAAAAAAAAA' });
  assert.equal(replay.ok, false);
  assert.equal(replay.fallbackRequired, true);
  assert.equal(replay.code, 'verification_unconfirmed');
  const batch = await engine.replayBatch('wf', [{}], { workers: [{ tabId: 't_AAAAAAAAAA', sessionId: 's1' }] });
  assert.equal(batch.ok, false);
  assert.equal(batch.results[0].ok, false);
  assert.equal(batch.results[0].fallbackRequired, true);
});

test('Re-review 5: register() rejects unbound templates; replay refuses executors without expect-url', async (t) => {
  const { createWorkflowEngine } = await import('../server/workflow.js');
  let features = [];
  const sent = [];
  const engine = createWorkflowEngine({ experimental: true, request: async (_m, path, body) => {
    if (path === '/api/capabilities') return { ok: true, protocolVersion: 2, features };
    sent.push(body);
    return { ok: true, task: { status: 'completed', results: [{ type: 'click' }, { type: 'assert', asserted: true }] } };
  } });
  const actions = [{ type: 'click', target: { selector: '#go' } }];
  const verifyActions = [{ type: 'assert', target: { selector: '#ok' } }];
  assert.throws(() => engine.register({ id: 'raw', actions, verifyActions }), /urlPattern/);
  assert.throws(() => engine.register({ id: 'raw', urlPattern: 'https://a.test*', actions, verifyActions }), /urlPattern/);
  engine.register({ id: 'ok', urlPattern: 'https://a.test/*', actions, verifyActions });
  const old = await engine.replay('ok', { tabId: 't_AAAAAAAAAA' });
  assert.equal(old.ok, false);
  assert.equal(old.code, 'executor_upgrade_required');
  const oldBatch = await engine.replayBatch('ok', [{}], { workers: [{ tabId: 't_AAAAAAAAAA' }] });
  assert.equal(oldBatch.results[0].code, 'executor_upgrade_required');
  assert.equal(sent.length, 0, 'nothing sent to an executor that ignores expectUrl');
  features = ['expect-url'];
  assert.equal((await engine.replay('ok', { tabId: 't_AAAAAAAAAA' })).ok, true);
  assert.equal(sent[0].expectUrl, 'https://a.test/*');

  // The daemon also refuses expectUrl for an executor that does not advertise it.
  const { startRelay, connectExecutor } = await import('./helpers/relay-harness.mjs');
  const relay = await startRelay(t);
  const ext = await connectExecutor(t, relay.port);
  const res = await fetch(`http://127.0.0.1:${relay.port}/api/actions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tabId: 't_AAAAAAAAAA', expectUrl: 'https://a.test/*', actions }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'executor_upgrade_required');
  assert.equal(ext.calls.length, 0);
});

test('Re-review 6: uncertain progress counts as a possible write and halts fallback', async () => {
  const { countMutations } = await import('../server/workflow.js');
  const fill = { type: 'fill', target: { selector: '#a' }, text: 'x' };
  const jsAssert = { type: 'assert', expression: 'window.pay()' };
  const jsWait = { type: 'wait', expression: 'window.ready' };
  assert.equal(countMutations([jsAssert], 0, 'assertion_failed'), 1);
  assert.equal(countMutations([jsWait], 0, 'wait_timeout'), 1);
  assert.equal(countMutations([fill, jsAssert], 1, 'assertion_failed'), 2);

  // A fused page program that times out cannot say how far it got.
  const { createAutomation } = await import('../extension/automation.js');
  let finishProgram;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method === 'Runtime.evaluate' && params.awaitPromise && params.expression.includes('const specs'))
        return new Promise((resolve) => { finishProgram = resolve; });
      if (method === 'Runtime.evaluate' && params.expression.includes('f() === true')) { setTimeout(() => finishProgram?.({ result: { value: { ok: false, results: [] } } }), 5); return { result: { value: true } }; }
      if (method === 'Runtime.evaluate') return { result: { value: 0 } };
      return {};
    },
  });
  const res = await executor.request('POST', '/api/actions', {
    tabId: 't_AAAAAAAAAA', observe: 'none', fastPath: true, timeoutMs: 100,
    actions: [{ type: 'click', target: { selector: '#pay' } }, { type: 'click', target: { selector: '#confirm' } }],
  });
  assert.equal(res.ok, false);
  assert.equal(res.task.completedActions, null, 'completed count is unknown, not 0');
  assert.equal(res.task.progressUncertain, true);

  // The planner then refuses to fall back from such a replay.
  const { createWorkflowEngine } = await import('../server/workflow.js');
  const { runAdaptiveTask } = await import('../server/adaptive-agent.js');
  let llmCalls = 0;
  const request = async (_m, path) => {
    if (path === '/api/capabilities') return { ok: true, features: ['expect-url'] };
    if (path === '/api/actions') return { ok: false, code: res.code, message: res.message, task: res.task };
    return { ok: true, value: [] };
  };
  const engine = createWorkflowEngine({ experimental: true, request });
  engine.register({ id: 'pay', urlPattern: 'https://shop.test/*', actions: [{ type: 'click', target: { selector: '#pay' } }, { type: 'click', target: { selector: '#confirm' } }], verifyActions: [{ type: 'assert', target: { selector: '#ok' } }] });
  const replay = await engine.replay('pay', { tabId: 't_AAAAAAAAAA' });
  assert.equal(replay.mutatedActions, null);
  const out = await runAdaptiveTask({ experimental: true, request, workflowEngine: engine, workflowId: 'pay', tabId: 't_AAAAAAAAAA', instruction: 'pay',
    callLlm: async () => { llmCalls++; return { content: '{"done":true,"actions":[]}' }; } });
  assert.equal(out.code, 'partial_replay');
  assert.equal(llmCalls, 0);
});

test('Re-review: assertion errors do not echo the value an expression returned', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method) => (method === 'Runtime.evaluate' ? { result: { type: 'object', value: { token: 's3cr3t' } } } : {}),
  });
  const res = await executor.request('POST', '/api/actions', { tabId: 't_AAAAAAAAAA', observe: 'none', actions: [{ type: 'assert', expression: 'window.secret' }] });
  assert.equal(res.code, 'assertion_failed');
  assert.doesNotMatch(res.message, /s3cr3t/);
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../extension/automation.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /must return true; got ' \+ \(typeof ok === 'object' \? JSON\.stringify/, 'the fused program does not echo values either');
});

test('Re-review 1: extension-origin requests are pinned to the executor that connects', async (t) => {
  const relay = await startRelay(t);
  const base = `http://127.0.0.1:${relay.port}`;
  const evil = { origin: 'chrome-extension://otherextension', 'content-type': 'application/json' };
  // No executor known yet: an extension Origin may not write at all.
  const write = await fetch(`${base}/api/actions`, { method: 'POST', headers: evil, body: JSON.stringify({ tabId: 't_AAAAAAAAAA', actions: [{ type: 'key', key: 'Enter' }] }) });
  assert.equal(write.status, 403);
  // A read waits for the executor, then is checked against its runtime ID.
  const pendingRead = fetch(`${base}/api/observe?tabId=t_AAAAAAAAAA`, { headers: { origin: evil.origin } });
  await new Promise((r) => setTimeout(r, 100));
  const ext = await connectExecutor(t, relay.port);
  const read = await pendingRead;
  assert.equal(read.status, 403);
  assert.equal((await read.json()).code, 'untrusted_origin');
  assert.equal(ext.calls.length, 0, 'nothing from the other extension reached the executor');
  const own = await fetch(`${base}/api/observe?tabId=t_AAAAAAAAAA`, { headers: { origin: 'chrome-extension://fakeruntimeid' } });
  assert.equal(own.status, 200);
  assert.equal(ext.calls.length, 1);
});

test('Third review: the daemon rechecks executor identity after reading the body, right before dispatch', async (t) => {
  const http = await import('node:http');
  const relay = await startRelay(t);
  const first = await connectExecutor(t, relay.port, undefined, { runtimeId: 'extfirst' });
  const body = JSON.stringify({ tabId: 't_AAAAAAAAAA', actions: [{ type: 'key', key: 'Enter' }] });
  const req = http.request({ host: '127.0.0.1', port: relay.port, path: '/api/actions', method: 'POST',
    headers: { origin: 'chrome-extension://extfirst', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
  const response = new Promise((resolve, reject) => {
    req.on('response', (res) => { let data = ''; res.on('data', (c) => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) })); });
    req.on('error', reject);
  });
  req.write(body.slice(0, 10));
  await new Promise((r) => setTimeout(r, 150));
  // While the body is still arriving, the executor reconnects as another extension.
  first.ws.close();
  await new Promise((r) => setTimeout(r, 100));
  const second = await connectExecutor(t, relay.port, undefined, { runtimeId: 'extsecond' });
  req.end(body.slice(10));
  const res = await response;
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'untrusted_origin');
  assert.equal(first.calls.length + second.calls.length, 0, 'nothing dispatched to either executor');
});

test('a repeat on a tab whose control was withdrawn sends nothing more to it', async () => {
  const { createAutomation } = await import('../extension/automation.js');
  const sent = [];
  let closed = false;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      sent.push({ closed, expression: params?.expression || '' });
      if (method === 'Runtime.evaluate' && params.expression.includes('__brRepeat'))
        return { result: { value: { href: 'http://a.test/', ready: true, leaving: false, native: 0, dialogs: 0, kinds: [], signature: 'same' } } };
      if (method === 'Runtime.evaluate') return { result: { value: 'http://a.test/' } };
      return {};
    },
  });
  const pending = executor.request('POST', '/api/actions', {
    tabId: 't_AAAAAAAAAA', sessionId: 's1', observe: 'none',
    actions: [{ type: 'repeat', action: { type: 'key', key: 'ArrowDown' } }],
  });
  await new Promise((r) => setTimeout(r, 100));
  closed = true;
  executor.close(1);
  await pending;
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(sent.length > 0, 'the repeat had started');
  assert.deepEqual(sent.filter((c) => c.closed), []);
});
