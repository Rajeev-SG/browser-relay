import test from "node:test";
import assert from "node:assert/strict";
import { createAutomation } from "../extension/automation.js";
import { observationRecords } from "../extension/observations.js";

test("compact observation mode strips unnamed containers and false booleans while keeping interactive controls", () => {
  const data = {
    frames: [{ id: "main" }],
    redundantRefs: new Set(),
    nodes: [
      { ref: "e1", role: "RootWebArea", name: "Page", frameId: "main" },
      { ref: "e2", role: "form", name: "", parentRef: "e1", frameId: "main" },
      { ref: "e3", role: "textbox", name: "Search", focused: false, disabled: false, parentRef: "e2", frameId: "main" },
      { ref: "e4", role: "button", name: "Submit", disabled: false, parentRef: "e2", frameId: "main" },
      { ref: "e5", role: "status", name: "Ready", parentRef: "e1", frameId: "main" },
    ],
  };
  const full = [...observationRecords(data, { compact: false }).values()].join("\n");
  const compact = [...observationRecords(data, { compact: true }).values()].join("\n");
  assert.ok(compact.length < full.length);
  assert.match(compact, /textbox "Search"/);
  assert.match(compact, /button "Submit"/);
  assert.match(compact, /status "Ready"/);
  assert.doesNotMatch(compact, /RootWebArea/);
  assert.doesNotMatch(compact, /disabled=false/);
});

test("batch endpoint enforces tab lease isolation across sessions and rejects nested batches", async () => {
  const executor = createAutomation({
    resolveTab: async (id) => (id === "t_AAAAAAAAAA" ? 1 : 2),
    send: async (_tab, method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f1", url: "https://example.test/" } } };
      if (method === "Accessibility.getFullAXTree") return { nodes: [] };
      if (method === "Runtime.evaluate")
        return { result: { value: { url: "https://example.test/", title: "T", viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, dpr: 1 }, readyState: "complete", background: false } } };
      return {};
    },
  });

  await executor.request("POST", "/api/tabs/claim", { tabId: "t_AAAAAAAAAA", sessionId: "owner-s" });
  const batch = await executor.request("POST", "/api/batch", {
    parallel: true,
    requests: [
      { id: "ok1", method: "POST", path: "/api/observe", body: { tabId: "t_AAAAAAAAAA", sessionId: "owner-s" } },
      { id: "bad1", method: "POST", path: "/api/observe", body: { tabId: "t_AAAAAAAAAA", sessionId: "intruder-s" } },
      { id: "nested", method: "POST", path: "/api/batch", body: { requests: [] } },
    ],
  });
  assert.equal(batch.ok, false);
  assert.equal(batch.count, 3);
  assert.equal(batch.succeeded, 1);
  assert.equal(batch.results[0].ok, true);
  assert.equal(batch.results[1].ok, false);
  assert.equal(batch.results[1].code, "tab_claimed");
  assert.equal(batch.results[2].ok, false);
  assert.equal(batch.results[2].code, "invalid_request");
});

test("observe cacheMs avoids redundant CDP calls and ifNoneMatch returns notModified with empty snapshot", async () => {
  let axCalls = 0;
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f1", url: "https://example.test/" } } };
      if (method === "Accessibility.getFullAXTree") {
        axCalls++;
        return { nodes: [{ nodeId: "1", role: { value: "button" }, name: { value: "Go" }, backendDOMNodeId: 10 }] };
      }
      if (method === "Runtime.evaluate")
        return { result: { value: { url: "https://example.test/", title: "T", viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, dpr: 1 }, readyState: "complete", background: false } } };
      return {};
    },
  });

  const first = await executor.request("POST", "/api/observe", { tabId: "t_AAAAAAAAAA", sessionId: "s1" });
  assert.equal(axCalls, 1);
  assert.ok(first.etag);

  const cached = await executor.request("POST", "/api/observe", { tabId: "t_AAAAAAAAAA", sessionId: "s1", cacheMs: 5000 });
  assert.equal(axCalls, 1);
  assert.equal(cached.cached, true);
  assert.equal(cached.etag, first.etag);

  const notMod = await executor.request("POST", "/api/observe", { tabId: "t_AAAAAAAAAA", sessionId: "s1", ifNoneMatch: first.etag });
  assert.equal(notMod.notModified, true);
  assert.equal(notMod.snapshot, "");
});

test("assert action validates expression and fails cleanly with assertion_failed", async () => {
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method === "Runtime.evaluate") {
        if (params.expression === "1 === 1") return { result: { value: true } };
        if (params.expression === "1 === 2") return { result: { value: false } };
      }
      return {};
    },
  });

  const okRes = await executor.request("POST", "/api/actions", {
    tabId: "t_AAAAAAAAAA",
    sessionId: "s1",
    observe: "none",
    actions: [{ type: "assert", expression: "1 === 1" }],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.task.results[0].asserted, true);

  const failRes = await executor.request("POST", "/api/actions", {
    tabId: "t_AAAAAAAAAA",
    sessionId: "s1",
    observe: "none",
    actions: [{ type: "assert", expression: "1 === 2", message: "Math broke" }],
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, "assertion_failed");
  assert.equal(failRes.message, "Math broke");
});
