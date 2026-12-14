import test from "node:test";
import assert from "node:assert/strict";
import { compileWorkflow, instantiateWorkflow, createWorkflowEngine } from "../server/workflow.js";

test("compileWorkflow generalizes string and boolean params cleanly", () => {
  const tpl = compileWorkflow({
    id: "invoice-search",
    urlPattern: "https://app.test/invoices*",
    sampleParams: { query: "invoice-42", owner: "alice", active: true },
    actions: [
      { type: "fill", target: { selector: "#query" }, text: "invoice-42" },
      { type: "select", target: { selector: "#owner" }, value: "alice" },
      { type: "check", target: { selector: "#active" }, checked: true },
      { type: "click", target: { selector: "#submit" } },
    ],
    verifyActions: [
      { type: "assert", target: { selector: "#status" }, textEquals: "Found: invoice-42 / alice / active" },
    ],
  });

  assert.equal(tpl.actions[0].text, "{{query}}");
  assert.equal(tpl.actions[1].value, "{{owner}}");
  assert.equal(tpl.actions[2].checked, "{{bool:active}}");
  assert.equal(tpl.verifyActions[0].textEquals, "Found: {{query}} / {{owner}} / active");

  const inst = instantiateWorkflow(tpl, { query: "PO-999", owner: "carol", active: false });
  assert.equal(inst.actions[0].text, "PO-999");
  assert.equal(inst.actions[1].value, "carol");
  assert.equal(inst.actions[2].checked, false);
  assert.equal(inst.verifyActions[0].textEquals, "Found: PO-999 / carol / active");
});

test("workflow engine replays with verification and signals fallback on assertion/selector drift", async () => {
  let failNext = false;
  const calls = [];
  const engine = createWorkflowEngine({ experimental: true,
    request: async (method, path, body) => {
      if (path === "/api/capabilities") return { ok: true, features: ["expect-url"] };
      calls.push({ method, path, body });
      if (failNext) {
        return { ok: false, code: "assertion_failed", message: "Expected status mismatch", task: { completedActions: 3 } };
      }
      return { ok: true, task: { status: "completed", completedActions: body.actions.length, results: body.actions.map((a) => (a.type === "assert" ? { type: "assert", asserted: true } : { type: a.type })) } };
    },
  });

  engine.compileAndRegister({
    id: "wf-demo",
    urlPattern: "https://app.test/*",
    sampleParams: { q: "abc" },
    actions: [{ type: "fill", target: { selector: "#q" }, text: "abc" }],
    verifyActions: [{ type: "assert", target: { selector: "#out" }, textIncludes: "abc" }],
  });

  const ok = await engine.replay("wf-demo", { tabId: "t_AAAAAAAAAA", params: { q: "xyz" } });
  assert.equal(ok.ok, true);
  assert.equal(ok.verified, true);
  assert.equal(calls[0].body.actions[0].text, "xyz");
  assert.equal(calls[0].body.actions[1].textIncludes, "xyz");

  failNext = true;
  const drifted = await engine.replay("wf-demo", { tabId: "t_AAAAAAAAAA", params: { q: "xyz" } });
  assert.equal(drifted.ok, false);
  assert.equal(drifted.fallbackRequired, true);
  assert.equal(drifted.code, "assertion_failed");

  const [entry] = engine.list();
  assert.equal(entry.stats.hits, 2);
  assert.equal(entry.stats.successes, 1);
  assert.equal(entry.stats.fallbacks, 1);
});

test("replayBatch fans out waves across isolated workers via /api/batch", async () => {
  const batches = [];
  const engine = createWorkflowEngine({ experimental: true,
    request: async (_method, path, body) => {
      if (path === "/api/capabilities") return { ok: true, features: ["expect-url"] };
      assert.equal(path, "/api/batch");
      batches.push(body);
      return {
        ok: true,
        results: body.requests.map((r) => ({ id: r.id, ok: true, result: { ok: true, task: { status: "completed", results: [] } } })),
      };
    },
  });

  engine.compileAndRegister({
    id: "batch-wf",
    urlPattern: "https://app.test/*",
    sampleParams: { q: "seed" },
    actions: [{ type: "fill", target: { selector: "#q" }, text: "seed" }],
  });

  const res = await engine.replayBatch(
    "batch-wf",
    [{ q: "a" }, { q: "b" }, { q: "c" }, { q: "d" }, { q: "e" }],
    {
      workers: [
        { tabId: "t_AAAAAAAAAA", sessionId: "s1" },
        { tabId: "t_BBBBBBBBBB", sessionId: "s2" },
      ],
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.succeeded, 5);
  assert.equal(batches.length, 3); // 2 + 2 + 1 waves
  assert.equal(batches[0].requests.length, 2);
  assert.equal(batches[2].requests.length, 1);
});
