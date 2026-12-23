// Adaptive Multi-Tier Browser Agent Router:
// - Tier 0: Deterministic verified workflow replay (0 LLM calls, $0, 1 round-trip).
// - Tier 1: Compact-observation batched multi-action LLM planner (1-2 LLM turns on cold/novel tasks),
//           which automatically compiles successful traces into Tier 0 workflows.
// - Self-healing: Any Tier 0 selector/assertion failure escalates cleanly to Tier 1 and recompiles.

import { confirmOutcome, countMutations, requireExperimental } from "./workflow.js";

const COMPACT_CONTROLS_JS = `(() => {
  const controls = [];
  const walk = (root, prefix = '') => {
    for (const el of root.querySelectorAll('input,select,textarea,button,a,[role="checkbox"],[role="switch"],[role="button"]')) {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width === 0 && r.height === 0 && s.display === 'none') continue;
      let sel = '';
      if (el.id) sel = '#' + CSS.escape(el.id);
      else if (el.name) sel = el.tagName.toLowerCase() + '[name=' + JSON.stringify(el.name) + ']';
      else if (el.classList.length) sel = el.tagName.toLowerCase() + '.' + [...el.classList].map(c => CSS.escape(c)).join('.');
      else if (el.tagName === 'A' && el.getAttribute('href')) sel = 'a[href=' + JSON.stringify(el.getAttribute('href')) + ']';
      const item = { tag: el.tagName.toLowerCase(), sel };
      if (el.type) item.type = el.type;
      if (el.getAttribute('role')) item.role = el.getAttribute('role');
      if (el.placeholder) item.placeholder = el.placeholder;
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 50);
      if (txt) item.text = txt;
      if (el.tagName === 'SELECT') item.options = [...el.options].filter(o => !o.disabled).map(o => o.value);
      if (el.disabled) item.disabled = true;
      controls.push(item);
    }
  };
  walk(document);
  const statuses = [...document.querySelectorAll('[role="status"],#status,#receipt,#queue-status,#dash-status,.todo-count')]
    .map(el => ({ sel: el.id ? '#' + el.id : '.' + (el.className || '').split(' ')[0], text: (el.innerText || '').trim().slice(0, 120) }));
  return { url: location.href, title: document.title, controls: controls.slice(0, 60), statuses };
})()`;

const BATCH_SYSTEM_PROMPT = [
  "You are a fast, precise browser automation planner using Browser Relay batched actions.",
  "Plan ALL deterministic steps into ONE `actions` array whenever possible to minimize round-trips.",
  "Reply with STRICT JSON only:",
  '{"actions":[...],"verifyActions":[...],"done":true|false}',
  "Supported action objects:",
  '- {"type":"fill","selector":"#id","text":"...","submit":false}',
  '- {"type":"select","selector":"#id","value":"option_value"}',
  '- {"type":"check","selector":"#id","checked":true}',
  '- {"type":"click","selector":"#id"}',
  '- {"type":"wait","selector":"#status[data-ready]","timeoutMs":5000}',
  '- {"type":"assert","selector":"#status","textIncludes":"..."} (for verifyActions)',
  "Rules:",
  "1. Prefer exact CSS selectors from `controls` (e.g. #id, .class, a[href=\"#/active\"]).",
  "2. Include a `wait` action after any button that triggers an async update (e.g., wait for [data-ready], [data-applied], [data-confirmed], or visible receipt).",
  "3. If a click reveals new controls not yet visible, emit actions up to that click with done:false; otherwise emit the full batch with done:true and 1-2 verifyActions (assert) checking the final visible state.",
  "4. Set done:true ONLY when the actions in this turn will complete the entire task (or the task is already complete).",
  "5. done:true MUST include at least one verifyActions assert that checks the final state; without it the task is not complete.",
].join("\n");

function normalizeAction(act) {
  if (!act || typeof act !== "object" || !act.type) return null;
  const target = act.target
    ? act.target
    : act.ref
      ? { ref: act.ref }
      : act.selector
        ? { selector: act.selector }
        : undefined;
  return {
    type: act.type,
    ...(target ? { target } : {}),
    ...(act.text !== undefined ? { text: String(act.text) } : {}),
    ...(act.submit !== undefined ? { submit: !!act.submit } : {}),
    ...(act.value !== undefined ? { value: act.value } : {}),
    ...(act.checked !== undefined ? { checked: !!act.checked } : {}),
    ...(act.key !== undefined ? { key: act.key } : {}),
    ...(act.state !== undefined ? { state: act.state } : {}),
    ...(act.timeoutMs !== undefined ? { timeoutMs: Number(act.timeoutMs) } : {}),
    ...(act.textIncludes !== undefined ? { textIncludes: String(act.textIncludes) } : {}),
    ...(act.textEquals !== undefined ? { textEquals: String(act.textEquals) } : {}),
    ...(act.attr !== undefined ? { attr: String(act.attr) } : {}),
    ...(act.attrValue !== undefined ? { attrValue: String(act.attrValue) } : {}),
    ...(act.count !== undefined ? { count: Number(act.count) } : {}),
    ...(act.expression !== undefined ? { expression: String(act.expression) } : {}),
  };
}

export async function runAdaptiveTask({
  request,
  workflowEngine,
  callLlm,
  tabId,
  sessionId = "adaptive-agent",
  workflowId,
  instruction,
  params = {},
  maxTurns = 4,
  compileOnSuccess = true,
  fastPath = true,
  experimental,
}) {
  requireExperimental("adaptive", experimental);
  const tStart = performance.now();
  let fallbackReason = null;
  let pageTouched = false;
  // The trace is complete only if every executed batch ran in full; a
  // partly applied batch leaves effects that are not in executedActions.
  let traceComplete = true;

  // --- Tier 0: Deterministic Verified Workflow Cache Hit ---
  if (workflowEngine && workflowId && workflowEngine.get(workflowId)) {
    const replay = await workflowEngine.replay(workflowId, {
      tabId,
      sessionId,
      params,
      fastPath,
      observe: "none",
    });
    if (replay.ok && replay.verified) {
      return {
        ok: true,
        tier: "workflow_replay",
        workflowId,
        workflowVersion: replay.version,
        verified: replay.verified,
        totalWallMs: performance.now() - tStart,
        llmTimeMs: 0,
        browserTimeMs: replay.elapsedMs,
        modelCalls: 0,
        tokens: { input: 0, output: 0, cached: 0 },
        costUsd: 0,
      };
    }
    fallbackReason = replay.ok ? "workflow_unverified: replay completed without confirmed assertions" : `${replay.code}: ${replay.message}`;
    // Continuing after a partly applied replay can repeat a write (and a
    // healed template would then rely on effects a fresh page lacks). Only
    // fall back when nothing was changed, or the workflow is declared
    // idempotent; otherwise stop and hand the decision to the caller.
    const template = workflowEngine.get(workflowId);
    const mutated = replay.ok ? countMutations(template.actions, template.actions.length) : replay.mutatedActions;
    pageTouched = mutated !== 0;
    if (pageTouched && template.metadata?.idempotent !== true) {
      return {
        ok: false,
        verified: false,
        tier: "workflow_replay",
        code: "partial_replay",
        message: `Replay stopped after ${replay.completedActions ?? "an unknown number of"} actions (${mutated ?? "unknown"} changes); not retrying a non-idempotent workflow`,
        fallbackReason,
        completedActions: replay.completedActions ?? null,
        totalWallMs: performance.now() - tStart,
        llmTimeMs: 0,
        browserTimeMs: replay.elapsedMs || 0,
        modelCalls: 0,
        tokens: { input: 0, output: 0, cached: 0 },
        costUsd: 0,
      };
    }
  }

  // --- Tier 1: Compact-Observation Batched Multi-Action LLM Planner ---
  const tokens = { input: 0, output: 0, cached: 0 };
  let costUsd = 0;
  let modelCalls = 0;
  let llmTimeMs = 0;
  let browserTimeMs = 0;
  const executedActions = [];
  let compiledVerifyActions = [];

  const tbInit = performance.now();
  const [obs0, domInfo] = await Promise.all([
    request("POST", "/api/observe", { tabId, sessionId, compact: true, diff: false }),
    request("POST", "/api/evaluate", { tabId, sessionId, expression: COMPACT_CONTROLS_JS }),
  ]);
  browserTimeMs += performance.now() - tbInit;
  // Bind any compiled workflow to the page the task started on.
  let startPattern = null;
  try {
    const u = new URL(domInfo?.value?.url);
    if (/^https?:$/.test(u.protocol)) startPattern = `${u.origin}${u.pathname}*`;
  } catch {}

  const messages = [
    { role: "system", content: BATCH_SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        `Task: ${instruction}`,
        fallbackReason ? `Note: Previous cached workflow failed (${fallbackReason}); inspect current controls carefully.` : "",
        `Page controls JSON:\n${JSON.stringify(domInfo.value)}`,
        `Compact AX:\n${obs0.snapshot}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  let finished = false;
  let lastError = null;

  for (let turn = 0; turn < maxTurns; turn++) {
    let llmRes;
    try {
      llmRes = await callLlm(messages);
    } catch (err) {
      lastError = err.message;
      break;
    }
    modelCalls++;
    llmTimeMs += llmRes.latencyMs;
    tokens.input += llmRes.tokens.input;
    tokens.output += llmRes.tokens.output;
    tokens.cached += llmRes.tokens.cached || 0;
    costUsd += llmRes.costUsd;

    messages.push({ role: "assistant", content: llmRes.content });

    let parsed;
    try {
      parsed = JSON.parse(llmRes.content);
    } catch {
      messages.push({ role: "user", content: "Invalid JSON. Respond with strict JSON only." });
      continue;
    }

    const planned = Array.isArray(parsed.actions)
      ? parsed.actions.map(normalizeAction).filter(Boolean)
      : [];
    const plannedVerify = Array.isArray(parsed.verifyActions)
      ? parsed.verifyActions.map(normalizeAction).filter((a) => a && a.type === "assert")
      : [];

    if (parsed.done && !plannedVerify.length) {
      messages.push({ role: "user", content: "done:true needs verifyActions (assert) that confirm the final state. Resend with verifyActions." });
      continue;
    }
    if (!planned.length && !parsed.done) {
      messages.push({ role: "user", content: "No actions returned. Provide actions[] or done:true with verifyActions." });
      continue;
    }

    const batchToRun = parsed.done ? [...planned, ...plannedVerify] : planned;
    const tb0 = performance.now();
    try {
      const actRes = await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: batchToRun,
        fastPath,
        observe: parsed.done ? "none" : "compact",
        diff: true,
      });
      browserTimeMs += performance.now() - tb0;

      const outcome = confirmOutcome(actRes, planned.length, parsed.done ? plannedVerify.length : 0);
      if (!outcome.completed || (parsed.done && !outcome.verified)) {
        lastError = `${actRes?.code || "unconfirmed"}: ${actRes?.message || "batch did not report a completed, verified task"}`;
        const done = actRes?.task?.completedActions ?? null;
        if (countMutations(batchToRun, done, actRes?.code) !== 0) traceComplete = false;
        const domNow = await request("POST", "/api/evaluate", { tabId, sessionId, expression: COMPACT_CONTROLS_JS }).catch(() => ({ value: null }));
        messages.push({
          role: "user",
          content: `Batch failed at step ${actRes?.task?.completedActions || 0} (${lastError}). Current controls:\n${JSON.stringify(domNow.value)}`,
        });
        continue;
      }

      executedActions.push(...planned);
      if (plannedVerify.length) compiledVerifyActions = plannedVerify;

      if (parsed.done) {
        finished = true;
        break;
      }

      const obsSnap = actRes.task?.observation?.snapshot || "(no changes)";
      const domNow = await request("POST", "/api/evaluate", { tabId, sessionId, expression: COMPACT_CONTROLS_JS });
      messages.push({
        role: "user",
        content: `Batch succeeded (${planned.length} actions).\nDiff AX:\n${obsSnap}\nUpdated controls:\n${JSON.stringify(domNow.value)}`,
      });
    } catch (err) {
      browserTimeMs += performance.now() - tb0;
      lastError = `${err.code || "error"}: ${err.message}`;
      if (countMutations(batchToRun, err.payload?.task?.completedActions ?? null, err.code) !== 0) traceComplete = false;
      const domNow = await request("POST", "/api/evaluate", { tabId, sessionId, expression: COMPACT_CONTROLS_JS }).catch(() => ({ value: null }));
      messages.push({
        role: "user",
        content: `Batch error (${err.code || "error"}: ${err.message}). Inspect current controls and continue:\n${JSON.stringify(domNow.value)}`,
      });
    }
  }

  // Compile successful trace into Tier 0 workflow for future zero-LLM replays!
  let compiledWorkflow = null;
  // Compile only a complete, verified trace recorded from an untouched page.
  if (finished && traceComplete && !pageTouched && compileOnSuccess && workflowEngine && workflowId && executedActions.length) {
    // Only compile if all executed actions use durable selectors (not ephemeral AX refs)
    const allDurable = executedActions.every((a) => !a.target?.ref);
    if (allDurable && startPattern) {
      compiledWorkflow = workflowEngine.compileAndRegister({
        id: workflowId,
        urlPattern: startPattern,
        actions: executedActions,
        verifyActions: compiledVerifyActions,
        sampleParams: params,
        fastPath,
        metadata: { healedFrom: fallbackReason || undefined },
      });
    }
  }

  return {
    ok: finished,
    verified: finished,
    tier: fallbackReason ? "llm_self_healed" : "llm_batched",
    fallbackReason,
    compiledWorkflowVersion: compiledWorkflow?.version || null,
    traceComplete,
    totalWallMs: performance.now() - tStart,
    llmTimeMs,
    browserTimeMs,
    modelCalls,
    tokens,
    costUsd,
    error: finished ? null : lastError,
  };
}
