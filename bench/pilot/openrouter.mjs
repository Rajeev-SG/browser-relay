// OpenRouter calls with the key already set up on this Mac (read in-process,
// never printed or stored). Every call's cost is added to a running ledger and
// calls stop at $0.90 of the $1 cap. Only local fixture text is sent.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LEDGER = fileURLToPath(new URL("results/openrouter-cost.jsonl", import.meta.url));
export const STOP_AT = 0.9;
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

async function post(path, body, timeoutMs) {
  load();
  if (total >= STOP_AT) throw new Error(`OpenRouter spend stop: $${total.toFixed(4)}`);
  const res = await fetch(`https://openrouter.ai/api/v1/${path}`, {
    method: "POST", signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

export async function decide(model, state, questions) {
  const started = performance.now();
  const res = await post("decisions", { model, state, questions }, 20000);
  const out = await res.json();
  const ms = performance.now() - started;
  charge(model, out.usage?.cost);
  if (!out.answers) throw new Error(`no answers: ${JSON.stringify(out).slice(0, 300)}`);
  return { answers: out.answers, ms, provider: out.provider, cost: out.usage?.cost || 0, inTok: out.usage?.input_tokens, outTok: out.usage?.output_tokens };
}

// Streamed so first-token time and total time are both measured.
export async function chat(route, messages, { maxTokens = 200 } = {}) {
  const started = performance.now();
  const res = await post("chat/completions", { ...route, messages, stream: true, max_tokens: maxTokens, temperature: 0, reasoning: { enabled: false } }, 30000);
  let buffer = "", text = "", firstMs, provider, tier, usage;
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
      const event = JSON.parse(line.slice(6));
      if (event.error) throw new Error(JSON.stringify(event.error).slice(0, 300));
      provider = event.provider ?? provider;
      tier = event.service_tier ?? tier;
      usage = event.usage ?? usage;
      const delta = event.choices?.[0]?.delta?.content;
      if (delta) { firstMs ??= performance.now() - started; text += delta; }
    }
  }
  const ms = performance.now() - started;
  charge(route.model, usage?.cost);
  return { text, ms, firstMs, provider, tier: tier ?? null, cost: usage?.cost || 0, inTok: usage?.prompt_tokens, cachedTok: usage?.prompt_tokens_details?.cached_tokens || 0, outTok: usage?.completion_tokens, reasonTok: usage?.completion_tokens_details?.reasoning_tokens || 0 };
}

export const DEEPSEEK = "deepseek/deepseek-v4.1-flash";
export const ROUTES = {
  latency: { model: DEEPSEEK, provider: { sort: "latency" } },
  nitro: { model: `${DEEPSEEK}:nitro` },
  "latency-priority": { model: DEEPSEEK, provider: { sort: "latency" }, service_tier: "priority" },
};
