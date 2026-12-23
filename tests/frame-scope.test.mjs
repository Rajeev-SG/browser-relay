// Third review blocker: a scoped role/name locator must keep its ancestry
// across nested frames whatever order the frame-owner lookups complete in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutomation } from '../extension/automation.js';

const ax = (nodes) => ({ nodes: nodes.map(([id, role, name, backend, childIds = [], parentId]) => ({
  nodeId: id, role: { value: role }, name: { value: name }, backendDOMNodeId: backend, childIds, ...(parentId ? { parentId } : {}),
})) });

function nestedFrameExecutor() {
  const owners = [];
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params = {}) => {
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: 'top', url: 'https://app.test/' }, childFrames: [
          { frame: { id: 'mid', parentId: 'top', url: 'https://app.test/mid' }, childFrames: [
            { frame: { id: 'leaf', parentId: 'mid', url: 'https://app.test/leaf' } }] }] } };
      if (method === 'Accessibility.getFullAXTree') {
        // top: region "Billing" holds a "Pay" button and the mid iframe.
        if (!params.frameId || params.frameId === 'top')
          return ax([['1', 'RootWebArea', 'Top', 1, ['2']], ['2', 'region', 'Billing', 2, ['3', '4'], '1'],
            ['3', 'button', 'Pay', 3, [], '2'], ['4', 'Iframe', 'mid', 4, [], '2']]);
        if (params.frameId === 'mid') return ax([['1', 'RootWebArea', 'Mid', 11, ['2']], ['2', 'Iframe', 'leaf', 12, [], '1']]);
        if (params.frameId === 'leaf') return ax([['1', 'RootWebArea', 'Leaf', 21, ['2']], ['2', 'button', 'Pay', 22, [], '1']]);
      }
      if (method === 'DOM.getFrameOwner') {
        owners.push(params.frameId);
        // The grandchild's owner answers first; its parent's answers later.
        if (params.frameId === 'mid') { await new Promise((r) => setTimeout(r, 30)); return { backendNodeId: 4 }; }
        if (params.frameId === 'leaf') return { backendNodeId: 12 };
      }
      if (method === 'Runtime.evaluate') return { result: { value: { url: 'https://app.test/', title: 'Top', viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, dpr: 1 }, readyState: 'complete', background: false } } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { visible: true, enabled: true, x: 10, y: 10, width: 10, height: 10 } } };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'o1' } };
      return {};
    },
  });
  return { executor, owners };
}

test('Third review: a scoped locator sees both matching buttons across nested frames (ambiguous_target)', async () => {
  const { executor, owners } = nestedFrameExecutor();
  const res = await executor.request('POST', '/api/actions', {
    tabId: 't_AAAAAAAAAA', observe: 'none', timeoutMs: 2000,
    actions: [{ type: 'click', target: { role: 'button', name: 'Pay', scope: { role: 'region', name: 'Billing' } } }],
  });
  assert.deepEqual(owners.slice(0, 2).sort(), ['leaf', 'mid'], 'both owner lookups ran');
  assert.equal(res.ok, false, 'the candidate must not pick one of two matching controls');
  assert.equal(res.code, 'ambiguous_target');
});
