// The pilot: a small model in a tight loop beside the browser. It knows the
// action format and the hard rules; nothing about any task, page or answer.
import { claudeSession } from "./models.mjs";

export const SYSTEM = `You operate one web page to reach a GOAL. Each turn you get the goal, your last steps and the page: the whole page the first time, afterwards only what changed (+ added, ~ changed, - removed). Elements look like [ref] role "name" state.
Reply with exactly one JSON object on one line and nothing else. One of:
{"action":"click","ref":"R"}
{"action":"fill","ref":"R","text":"T"}
{"action":"select","ref":"R","value":"V"}   (R is the combobox, V the option text)
{"action":"check","ref":"R","checked":true}
{"action":"key","key":"Enter"}   (sent to the focused element)
{"action":"scroll","deltaY":600}
{"action":"wait"}   (the page is still working)
{"action":"done","answer":"..."}   (only when the page shows the goal is complete; answer with what the goal asks you to report, read from the page)
{"action":"ask","question":"..."}   (you are unsure, a dialog appeared, or the next step is risky and the goal did not ask for it)
Rules: use only refs that are on the page now. Before moving on from a page, do whatever that page asks you to do first, and nothing it does not ask for. Take one action at a time.`;

const ALLOWED = ["click", "fill", "select", "check", "key", "scroll", "wait"];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const structural = (text) => /^[+-]/m.test(text);

const parse = (text) => {
  const match = text.match(/\{.*\}/s);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
};

// Model reply → relay action, or null if the rules forbid it.
function toAction(d) {
  if (!ALLOWED.includes(d.action) || d.action === "wait") return null;
  if (d.action === "key") return { type: "key", key: String(d.key) };
  if (d.action === "scroll") return { type: "scroll", x: 640, y: 380, deltaY: Number(d.deltaY) || 600 };
  if (typeof d.ref !== "string") return null;
  const target = { ref: d.ref.replace(/^\[|\]$/g, "") };
  if (d.action === "click") return { type: "click", target };
  if (d.action === "fill") return { type: "fill", target, text: String(d.text ?? "") };
  if (d.action === "select") return { type: "select", target, value: String(d.value ?? "") };
  return { type: "check", target, checked: d.checked !== false };
}

// A "brain" turns (goal, last steps, page) into one decision. The default is the
// arm B one: a kept-open small-model session fed page diffs.
export const claudeBrain = (model = "claude-haiku-5-5") => () => {
  const llm = claudeSession({ model, system: SYSTEM });
  return {
    async decide({ goal, history, page, url, full }) {
      const reply = await llm.ask(`GOAL: ${goal}\nLAST STEPS:\n${history.slice(-5).join("\n") || "(none)"}\n${full ? "PAGE" : "PAGE CHANGES"} (${url}):\n${page || "(nothing changed)"}`);
      return { d: parse(reply.text), ms: reply.ms, record: { inTok: reply.inTok, cachedTok: reply.cachedTok, outTok: reply.outTok, thought: reply.thought, reply: reply.text } };
    },
    close: () => llm.close(),
  };
};

// selectByText: the model names a dropdown option by its visible text; the relay
// wants the option's value. Off in the frozen arm B runs.
export async function runPilot({ request, tabId, sessionId, origin, goal, brain = claudeBrain(), selectByText = false, cap = 80 }) {
  const started = performance.now();
  const mind = brain();
  const steps = [], history = [];
  let outcome = "cap", answer = null, refused = 0;
  const observe = async () => {
    for (let i = 0; ; i++) {
      try { return await request("POST", "/api/observe", { tabId, sessionId, diff: true }); }
      catch (error) { if (i === 3) throw error; await delay(100); } // mid-navigation
    }
  };
  // Wait for the page to stop changing. A new document comes back whole
  // (diff: false) and replaces what was seen. A click that has visibly done
  // nothing yet gets longer: the next page may still be on its way.
  const settle = async (first, expectChange) => {
    let seen = "", url, full = false;
    const merge = (o) => {
      url = o.url ?? url;
      const text = o.snapshot || "";
      if (!text) return false;
      if (o.diff === false) { seen = text; full = true; return true; }
      seen += (seen ? "\n" : "") + text;
      return structural(text);
    };
    let moved = first ? merge(first) : false;
    const from = performance.now();
    for (let i = 0; i < 20; i++) {
      await delay(100);
      const o = await observe();
      const changing = merge(o);
      moved ||= changing;
      if (!changing && o.readyState === "complete" && (!expectChange || moved || performance.now() - from > 600)) break;
    }
    return { changes: seen, url, full };
  };
  try {
    let page = await observe();
    let changes = page.snapshot, url = page.url, full = true, title = page.title;
    while (steps.length < cap) {
      if (new URL(url).origin !== origin) { outcome = "left_origin"; break; }
      if (/\] (alert)?dialog\b/.test(changes)) { outcome = "ask"; answer = "a dialog appeared"; break; }
      const stepStart = performance.now();
      if (mind.fullPage) {
        const now = await request("POST", "/api/observe", { tabId, sessionId, diff: false });
        ({ snapshot: changes, url, title } = now);
        full = true;
      }
      const reply = await mind.decide({ goal, history, page: changes, url, title, full });
      const step = { modelMs: reply.ms, ...reply.record };
      steps.push(step);
      full = false;
      changes = "";
      // One reply may hold several actions for the page in front of the model;
      // each is checked, and the rest are dropped on anything unexpected.
      const list = Array.isArray(reply.d) ? reply.d : [reply.d];
      const relayStart = performance.now();
      let stop = false;
      step.actions = 0;
      for (const [i, d] of list.entries()) {
        if (d?.action === "done") { outcome = "done"; answer = d.answer ?? null; stop = true; break; }
        if (d?.action === "ask") { outcome = "ask"; answer = d.question ?? null; stop = true; break; }
        let note, broke = false;
        const action = d && toAction(d);
        if (d?.action === "wait") {
          await delay(300);
          ({ changes, url, full } = await settle(null, false));
          note = "waited";
        } else if (!action) {
          refused++;
          note = "REFUSED: not one allowed action in the given format";
          broke = true;
        } else {
          const act = async (a) => {
            const { task } = await request("POST", "/api/actions", { tabId, sessionId, taskId: `job_${crypto.randomUUID()}`, actions: [a], observe: "snapshot", diff: true });
            if (task.status !== "completed") throw Object.assign(new Error(task.error?.message || task.status), { code: task.error?.code });
            return task;
          };
          try {
            let task;
            try { task = await act(action); }
            catch (error) {
              if (!(selectByText && action.type === "select" && /option/i.test(`${error.code} ${error.message}`))) throw error;
              const { result } = await request("POST", "/api/eval", { tabId, sessionId, expression: `(()=>{const t=${JSON.stringify(action.value)};for(const s of document.querySelectorAll("select"))for(const o of s.options)if(o.text.trim()===t)return o.value;return t})()` });
              task = await act({ ...action, value: String(result?.value) });
            }
            const settled = await settle(task.observation, ["click", "key"].includes(action.type));
            changes = changes && !settled.full ? `${changes}\n${settled.changes}` : settled.changes;
            url = settled.url;
            full ||= settled.full;
            step.actions++;
            note = "ok";
            // A new page, a dialog or another site: what was planned is stale.
            broke = settled.full || /\] (alert)?dialog\b/.test(settled.changes) || new URL(url).origin !== origin;
          } catch (error) {
            if (/dialog|cdp_timeout/i.test(`${error.code} ${error.message}`)) { outcome = "ask"; answer = `dialog or hung page: ${error.message}`; stop = true; break; }
            ({ changes, url, full } = await settle(null, false));
            note = `FAILED: ${error.message}`;
            step.error = error.message;
            broke = true;
          }
        }
        history.push(`${steps.length}. ${d?.label ?? JSON.stringify(d)} -> ${note}`);
        if (broke && i < list.length - 1) { step.dropped = list.length - 1 - i; break; }
      }
      step.relayMs = performance.now() - relayStart;
      step.ms = performance.now() - stepStart;
      if (stop) break;
    }
  } catch (error) {
    outcome = "error"; answer = `${error.code || ""} ${error.message}`;
  } finally { await mind.close(); }
  return { outcome, answer, refused, wallMs: performance.now() - started, steps };
}
