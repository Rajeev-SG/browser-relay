import test from "node:test";
import assert from "node:assert/strict";
import { createWorkflowEngine } from "../server/workflow.js";
import { runAdaptiveTask } from "../server/adaptive-agent.js";

test("adaptive router uses Tier 1 batched LLM on cold run, compiles workflow, hits Tier 0 on warm run, and self-heals on drift", async () => {
  let brokenSelector = false;
  let llmCalls = 0;

  const request = async (_method, path, body) => {
    if (path === "/api/capabilities") return { ok: true, features: ["expect-url"] };
    if (path === "/api/observe") return { ok: true, snapshot: '[e1] textbox "Search"' };
    if (path === "/api/evaluate") return { ok: true, value: { url: "http://local/", controls: [{ sel: "#q" }, { sel: "#go" }] } };
    if (path === "/api/actions") {
      if (brokenSelector && body.actions.some((a) => a.target?.selector === "#old-go")) {
        // Drift is caught before any change (e.g. the expected page/selector is gone).
        return { ok: false, code: "invalid_target", message: "Expected one element; found 0", task: { completedActions: 0 } };
      }
      return { ok: true, task: { status: "completed", completedActions: body.actions.length, results: body.actions.map((a) => (a.type === "assert" ? { type: "assert", asserted: true } : { type: a.type })) } };
    }
    return { ok: true };
  };

  const callLlm = async () => {
    llmCalls++;
    const btn = brokenSelector ? "#go" : "#old-go";
    return {
      content: JSON.stringify({
        actions: [
          { type: "fill", selector: "#q", text: "alpha" },
          { type: "click", selector: btn },
        ],
        verifyActions: [{ type: "assert", selector: "#out", textIncludes: "alpha" }],
        done: true,
      }),
      latencyMs: 120,
      tokens: { input: 400, output: 60, cached: 0 },
      costUsd: 0.000045,
    };
  };

  const engine = createWorkflowEngine({ experimental: true, request });

  // 1. Cold run -> Tier 1 LLM, compiles v1
  const r1 = await runAdaptiveTask({ experimental: true,
    request,
    workflowEngine: engine,
    callLlm,
    tabId: "t_AAAAAAAAAA",
    workflowId: "search-wf",
    instruction: "Search alpha",
    params: { q: "alpha" },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.tier, "llm_batched");
  assert.equal(r1.modelCalls, 1);
  assert.equal(r1.compiledWorkflowVersion, 1);

  // 2. Warm run with new params -> Tier 0 (0 LLM calls, $0)
  const r2 = await runAdaptiveTask({ experimental: true,
    request,
    workflowEngine: engine,
    callLlm,
    tabId: "t_AAAAAAAAAA",
    workflowId: "search-wf",
    instruction: "Search beta",
    params: { q: "beta" },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.tier, "workflow_replay");
  assert.equal(r2.modelCalls, 0);
  assert.equal(r2.costUsd, 0);
  assert.equal(llmCalls, 1);

  // 3. Simulate DOM drift (#old-go removed) -> Tier 0 fails cleanly, escalates to Tier 1, self-heals to v2
  brokenSelector = true;
  const r3 = await runAdaptiveTask({ experimental: true,
    request,
    workflowEngine: engine,
    callLlm,
    tabId: "t_AAAAAAAAAA",
    workflowId: "search-wf",
    instruction: "Search alpha",
    params: { q: "alpha" },
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.tier, "llm_self_healed");
  assert.equal(r3.modelCalls, 1);
  assert.equal(r3.compiledWorkflowVersion, 2);

  // 4. Subsequent run hits healed v2 at 0 LLM calls!
  const r4 = await runAdaptiveTask({ experimental: true,
    request,
    workflowEngine: engine,
    callLlm,
    tabId: "t_AAAAAAAAAA",
    workflowId: "search-wf",
    instruction: "Search gamma",
    params: { q: "gamma" },
  });
  assert.equal(r4.ok, true);
  assert.equal(r4.tier, "workflow_replay");
  assert.equal(r4.workflowVersion, 2);
  assert.equal(r4.modelCalls, 0);
});
