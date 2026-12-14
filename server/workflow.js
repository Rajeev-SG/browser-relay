// Deterministic Workflow Compilation & Verified Replay Engine for Browser Relay.
// Compiles a verified action trace into a parameterized template, replays it in one
// extension round-trip with built-in assertions (0 LLM calls), and returns structured
// fallback context on any selector/assertion drift.

import { urlPatternError } from "../extension/protocol.js";

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function deepReplace(value, replacer) {
  if (typeof value === "string") return replacer(value);
  if (Array.isArray(value)) return value.map((v) => deepReplace(v, replacer));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepReplace(v, replacer);
    return out;
  }
  return value;
}

/**
 * Generalize a concrete action sequence into a parameterized template by replacing
 * literal parameter values with `{{paramName}}` placeholders (longest values first).
 */
function assertBound(urlPattern) {
  if (urlPattern === null || urlPattern === undefined) throw new Error("urlPattern is required: a workflow must be bound to the page it was recorded on");
  const error = urlPatternError(urlPattern);
  if (error) throw new Error(`urlPattern: ${error}`);
}

export function compileWorkflow({
  id,
  urlPattern = null,
  actions,
  verifyActions = [],
  sampleParams = {},
  fastPath = true,
  metadata = {},
}) {
  if (!id || typeof id !== "string") throw new Error("workflow id is required");
  if (!Array.isArray(actions) || !actions.length) throw new Error("actions must be a non-empty array");
  // A workflow is bound to the page it was recorded on.
  assertBound(urlPattern);

  // Sort string param values by descending length to avoid partial substring collisions
  const stringBindings = Object.entries(sampleParams)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort((a, b) => b[1].length - a[1].length);

  const boolBindings = Object.entries(sampleParams).filter(([, v]) => typeof v === "boolean");

  const parameterize = (node) =>
    deepReplace(node, (str) => {
      let out = str;
      for (const [k, v] of stringBindings) {
        if (out.includes(v)) {
          out = out.replace(new RegExp(escapeRegex(v), "g"), `{{${k}}}`);
        }
      }
      return out;
    });

  const parameterizeAction = (action) => {
    const next = parameterize(action);
    if (action.type === "check" && typeof action.checked === "boolean") {
      const match = boolBindings.find(([, v]) => v === action.checked);
      if (match) next.checked = `{{bool:${match[0]}}}`;
    }
    return next;
  };

  return {
    id,
    version: 1,
    compiledAt: new Date().toISOString(),
    urlPattern,
    fastPath: fastPath !== false,
    actions: actions.map(parameterizeAction),
    verifyActions: verifyActions.map(parameterizeAction),
    paramKeys: Object.keys(sampleParams),
    metadata,
  };
}

/**
 * Instantiate a compiled workflow template with concrete runtime parameters.
 */
export function instantiateWorkflow(template, params = {}) {
  const resolveString = (str) => {
    const boolMatch = /^\{\{bool:([\w.-]+)\}\}$/.exec(str);
    if (boolMatch) {
      const val = params[boolMatch[1]];
      if (typeof val !== "boolean") {
        throw new Error(`Missing boolean workflow parameter: ${boolMatch[1]}`);
      }
      return val;
    }
    return str.replace(/\{\{([\w.-]+)\}\}/g, (_, key) => {
      if (!(key in params) || params[key] === undefined) {
        throw new Error(`Missing workflow parameter: ${key}`);
      }
      return String(params[key]);
    });
  };
  return {
    actions: deepReplace(template.actions, resolveString),
    verifyActions: deepReplace(template.verifyActions || [], resolveString),
  };
}

// Failure codes the executor raises while resolving or checking a target,
// before it dispatches anything, so the interrupted action had no effect.
const NO_EFFECT_CODES = new Set([
  "precondition_failed", "invalid_target", "element_not_found", "element_not_visible",
  "element_disabled", "element_obscured", "not_editable", "not_select", "option_not_found",
  "option_disabled", "not_multiple_select", "not_checkable", "wait_timeout", "assertion_failed",
]);
// Read-only only when declarative: an expression runs page JavaScript and an
// unknown type may do anything, so both count as possible writes.
const isReadOnly = (a) => (a?.type === "wait" || a?.type === "assert") && a.expression === undefined;
/**
 * Possible writes among the actions that ran. The interrupted action (index
 * `completed`) counts too unless the failure code proves it never dispatched.
 * Returns null when progress is unknown.
 */
export function countMutations(actions, completed, failureCode) {
  if (completed === null || completed === undefined || !Number.isFinite(completed)) return null;
  // A failure code only proves "no effect" for declarative actions; an
  // expression has already run page JavaScript by the time it fails.
  const interrupted = actions[completed];
  const noEffect = NO_EFFECT_CODES.has(failureCode) && interrupted?.expression === undefined;
  const ran = completed < actions.length && !noEffect ? completed + 1 : completed;
  return actions.slice(0, ran).filter((a) => !isReadOnly(a)).length;
}

/**
 * A run counts as verified only when the browser reports a completed task
 * and the result slot of every required assertion (the `verifyCount` actions
 * after the first `actionCount`) is an assert with `asserted: true`. Other
 * asserts elsewhere in the task do not count towards it.
 */
export function confirmOutcome(res, actionCount, verifyCount) {
  if (!res || res.ok !== true) return { completed: false, verified: false };
  const task = res.task;
  if (!task || task.status !== "completed") return { completed: false, verified: false };
  const results = Array.isArray(task.results) ? task.results : [];
  let verified = verifyCount > 0;
  for (let i = actionCount; i < actionCount + verifyCount; i++)
    if (results[i]?.type !== "assert" || results[i].asserted !== true) verified = false;
  return { completed: true, verified };
}

/**
 * Workflow registry and deterministic verified replay engine.
 */
/**
 * Workflow replay and the adaptive planner are experimental and off by
 * default: callers opt in with `experimental: true`, or the process opts in
 * with BROWSER_RELAY_EXPERIMENTAL naming the feature (or "all").
 */
export function requireExperimental(feature, flag) {
  if (flag === true) return;
  const env = typeof process !== "undefined" ? process.env?.BROWSER_RELAY_EXPERIMENTAL || "" : "";
  const on = new Set(env.split(",").map((s) => s.trim()));
  if (on.has(feature) || on.has("all")) return;
  const err = new Error(`${feature} is experimental and off; pass experimental: true or set BROWSER_RELAY_EXPERIMENTAL=${feature}`);
  err.code = "feature_disabled";
  throw err;
}

export function createWorkflowEngine({ request, sessionId = "workflow-engine", experimental } = {}) {
  requireExperimental("workflow", experimental);
  const templates = new Map();
  const stats = new Map();
  // expectUrl is only a precondition if the executor enforces it; an older
  // protocol-2 executor silently ignores the field. Ask before every replay
  // (the executor can change on reconnect).
  async function executorEnforcesUrl() {
    try {
      const caps = await request("GET", "/api/capabilities");
      return Array.isArray(caps?.features) && caps.features.includes("expect-url");
    } catch {
      return false;
    }
  }
  const unsupported = () => ({
    ok: false,
    verified: false,
    fallbackRequired: false,
    code: "executor_upgrade_required",
    message: "The connected executor does not enforce workflow URL preconditions (feature expect-url); no actions were run",
    completedActions: 0,
    mutatedActions: 0,
  });

  function register(template) {
    if (!template || typeof template.id !== "string" || !template.id) throw new Error("workflow id is required");
    if (!Array.isArray(template.actions) || !template.actions.length) throw new Error("actions must be a non-empty array");
    assertBound(template.urlPattern);
    const prev = templates.get(template.id);
    const version = prev ? prev.version + 1 : template.version || 1;
    const saved = { ...template, version };
    templates.set(template.id, saved);
    if (!stats.has(template.id)) {
      stats.set(template.id, { hits: 0, successes: 0, fallbacks: 0, totalMs: 0 });
    }
    return saved;
  }

  function compileAndRegister(spec) {
    return register(compileWorkflow(spec));
  }

  function get(id) {
    return templates.get(id) || null;
  }

  function list() {
    return [...templates.values()].map((t) => ({
      ...t,
      stats: stats.get(t.id) || { hits: 0, successes: 0, fallbacks: 0, totalMs: 0 },
    }));
  }

  async function replay(
    id,
    { tabId, params = {}, sessionId: sid = sessionId, observe = "none", fastPath, timeoutMs = 15000 } = {},
  ) {
    const template = templates.get(id);
    if (!template) {
      return { ok: false, fallbackRequired: true, code: "workflow_not_found", message: `No workflow registered: ${id}` };
    }
    const st = stats.get(id);
    st.hits++;

    let materialized;
    try {
      materialized = instantiateWorkflow(template, params);
    } catch (err) {
      st.fallbacks++;
      return { ok: false, fallbackRequired: true, code: "invalid_params", message: err.message };
    }

    const combinedActions = [...materialized.actions, ...materialized.verifyActions];
    if (!(await executorEnforcesUrl())) {
      st.fallbacks++;
      return unsupported();
    }
    const t0 = performance.now();
    try {
      const res = await request("POST", "/api/actions", {
        tabId,
        sessionId: sid,
        expectUrl: template.urlPattern,
        actions: combinedActions,
        fastPath: fastPath !== undefined ? fastPath : template.fastPath,
        observe,
        timeoutMs,
      });
      const elapsedMs = performance.now() - t0;
      st.totalMs += elapsedMs;
      const verifyCount = materialized.verifyActions.length;
      const outcome = confirmOutcome(res, materialized.actions.length, verifyCount);
      if (!outcome.completed || (verifyCount > 0 && !outcome.verified)) {
        st.fallbacks++;
        const completedActions = res?.task?.completedActions ?? (res?.code === "precondition_failed" ? 0 : null);
        const unverified = outcome.completed;
        return {
          ok: false,
          verified: false,
          fallbackRequired: true,
          code: unverified ? "verification_unconfirmed" : res?.code || "workflow_unconfirmed",
          message: unverified ? "Replay completed but a required verification was not confirmed" : res?.message || "Replay did not report a completed task",
          elapsedMs,
          completedActions,
          // null = unknown; the caller must assume the page may have changed.
          mutatedActions: countMutations(combinedActions, completedActions, res?.code),
        };
      }
      st.successes++;
      return {
        ok: true,
        verified: outcome.verified,
        workflowId: id,
        version: template.version,
        elapsedMs,
        task: res.task,
      };
    } catch (err) {
      const elapsedMs = performance.now() - t0;
      st.totalMs += elapsedMs;
      st.fallbacks++;
      const known = err.payload?.task?.completedActions ?? (err.code === "precondition_failed" ? 0 : null);
      return {
        ok: false,
        fallbackRequired: true,
        code: err.code || "workflow_failed",
        message: err.message || String(err),
        elapsedMs,
        completedActions: known,
        mutatedActions: countMutations(combinedActions, known, err.code),
        payload: err.payload,
      };
    }
  }

  /**
   * Replay a compiled workflow across multiple isolated tabs in parallel waves via /api/batch.
   */
  async function replayBatch(
    id,
    items,
    { workers, observe = "none", fastPath, timeoutMs = 15000 } = {},
  ) {
    const template = templates.get(id);
    if (!template) throw new Error(`No workflow registered: ${id}`);
    if (!Array.isArray(workers) || !workers.length) throw new Error("workers array is required");

    const st = stats.get(id);
    if (!(await executorEnforcesUrl()))
      return { ok: false, verified: false, workflowId: id, total: items.length, succeeded: 0, failed: items.length,
        results: items.map((_, index) => ({ index, ...unsupported() })), code: "executor_upgrade_required" };
    const results = new Array(items.length);
    const waveSize = workers.length;

    for (let offset = 0; offset < items.length; offset += waveSize) {
      const slice = items.slice(offset, offset + waveSize);
      const batchRequests = slice.map((item, idx) => {
        const w = workers[idx];
        const mat = instantiateWorkflow(template, item.params || item);
        return {
          id: `wf-${offset + idx}`,
          method: "POST",
          path: "/api/actions",
          body: {
            tabId: w.tabId,
            sessionId: w.sessionId || `${sessionId}-w${idx}`,
            expectUrl: template.urlPattern,
            actions: [...mat.actions, ...mat.verifyActions],
            fastPath: fastPath !== undefined ? fastPath : template.fastPath,
            observe,
            timeoutMs,
          },
        };
      });

      const t0 = performance.now();
      let batchRes;
      try {
        batchRes = await request("POST", "/api/batch", {
          parallel: true,
          requests: batchRequests,
        });
      } catch (err) {
        if (err?.payload && Array.isArray(err.payload.results)) {
          batchRes = err.payload;
        } else {
          throw err;
        }
      }
      const waveMs = performance.now() - t0;

      for (let idx = 0; idx < slice.length; idx++) {
        const sub = batchRes.results?.[idx];
        st.hits++;
        st.totalMs += waveMs / slice.length;
        const verifyCount = template.verifyActions?.length || 0;
        const outcome = sub?.ok === true ? confirmOutcome(sub.result, template.actions.length, verifyCount) : { completed: false, verified: false };
        const ok = outcome.completed && (verifyCount === 0 || outcome.verified);
        if (ok) st.successes++;
        else st.fallbacks++;
        results[offset + idx] = {
          index: offset + idx,
          tabId: workers[idx].tabId,
          ok,
          verified: outcome.verified,
          fallbackRequired: !ok,
          code: ok ? undefined : outcome.completed ? "verification_unconfirmed" : sub?.code || sub?.result?.code || "workflow_unconfirmed",
          message: ok ? undefined : sub?.message || sub?.result?.message,
          waveMs,
        };
      }
    }

    return {
      ok: results.every((r) => r.ok),
      verified: results.every((r) => r.verified),
      workflowId: id,
      total: items.length,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  return {
    register,
    compileAndRegister,
    get,
    list,
    replay,
    replayBatch,
  };
}
