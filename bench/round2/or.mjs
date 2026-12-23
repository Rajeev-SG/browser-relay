// OpenRouter calls for round two: every call asks for zero data retention
// (provider.zdr) and is pinned to one endpoint. The key is read in-process and
// never printed or stored. Calls stop before the $1.50 round cap.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LEDGER = fileURLToPath(new URL("results/openrouter-cost.jsonl", import.meta.url));
export const STOP_AT = 1.4;
let key, total;

const load = () => {
  if (total !== undefined) return;
  key = execFileSync("bash", ["-c", '. "$HOME/.config/claude-openrouter/env.sh" >/dev/null 2>&1; printf %s "$OPENROUTER_API_KEY"']).toString();
  if (!key) throw new Error("no OpenRouter key set up");
  mkdirSync(new URL("results/", import.meta.url), { recursive: true });
  try { total = readFileSync(LEDGER, "utf8").trim().split("\n").reduce((n, l) => n + JSON.parse(l).cost, 0); }
  catch { total = 0; }
};
export const spent = () => { load(); return total; };
const charge = (model, cost) => { total += cost || 0; appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), model, cost: cost || 0, total }) + "\n"); };

export const pin = (tag) => ({ only: [tag], allow_fallbacks: false, zdr: true });

async function post(path, body, timeoutMs) {
  load();
  if (total >= STOP_AT) throw new Error(`OpenRouter spend stop: $${total.toFixed(4)}`);
  const res = await fetch(`https://openrouter.ai/api/v1/${path}`, {
    method: "POST", signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 400)}`);
  return res.json();
}

export async function decide({ model, tag }, state, questions) {
  const started = performance.now();
  const out = await post("decisions", { model, state, questions, provider: pin(tag) }, 20000);
  const ms = performance.now() - started;
  charge(model, out.usage?.cost);
  if (!out.answers) throw new Error(`no answers: ${JSON.stringify(out).slice(0, 300)}`);
  return { answers: out.answers, ms, provider: out.provider, tag, cost: out.usage?.cost || 0, inTok: out.usage?.input_tokens };
}

export async function chat({ model, tag }, messages, { maxTokens = 200 } = {}) {
  const started = performance.now();
  const out = await post("chat/completions", { model, provider: pin(tag), messages, max_tokens: maxTokens, temperature: 0, reasoning: { enabled: false } }, 30000);
  const ms = performance.now() - started;
  charge(model, out.usage?.cost);
  return { text: out.choices?.[0]?.message?.content ?? "", ms, provider: out.provider, tag, cost: out.usage?.cost || 0, inTok: out.usage?.prompt_tokens };
}

export const PILOTS = {
  G1: { model: "typesafe/jev-1.16", tag: "typesafe/zdr" },
  G2: { model: "google/gemini-decision-2", tag: "google-vertex/global" },
  G3: { model: "liquid/d1.3", tag: "liquid" },
};
