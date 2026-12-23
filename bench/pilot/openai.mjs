// Arm F: GPT-6 Luna on the direct API, reasoning off, with the test-only key
// from the login keychain. The key is read into this process only. Cost is list
// price times reported usage, held under its own $0.40 cap.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LEDGER = fileURLToPath(new URL("results/openai-cost.jsonl", import.meta.url));
const PRICE = [0.1, 0.5]; // $ per million input, output tokens (route test's figures)
export const STOP_AT = 0.36;
let key, total;

const load = () => {
  if (total !== undefined) return;
  key = execFileSync("security", ["find-generic-password", "-s", "openai-browser-speed-test", "-w"], { encoding: "utf8" }).trim();
  mkdirSync(new URL("results/", import.meta.url), { recursive: true });
  try { total = readFileSync(LEDGER, "utf8").trim().split("\n").reduce((n, l) => n + JSON.parse(l).cost, 0); }
  catch { total = 0; }
};
export const spent = () => { load(); return total; };

export async function luna(instructions, input) {
  load();
  if (total >= STOP_AT) throw new Error(`OpenAI spend stop: $${total.toFixed(4)}`);
  const started = performance.now();
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-6-luna", stream: true, store: false, max_output_tokens: 600, instructions, input, reasoning: { effort: "none" } }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  let buffer = "", text = "", firstMs, usage;
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line.startsWith("data: ")) continue;
      const event = JSON.parse(line.slice(6));
      if (event.type === "error" || event.type === "response.failed") throw new Error(line.slice(0, 300));
      if (event.type === "response.output_text.delta") { firstMs ??= performance.now() - started; text += event.delta; }
      if (event.type === "response.completed") usage = event.response.usage;
    }
  }
  const ms = performance.now() - started;
  const cost = ((usage?.input_tokens || 0) * PRICE[0] + (usage?.output_tokens || 0) * PRICE[1]) / 1e6;
  total += cost;
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), cost, total }) + "\n");
  return { text, ms, firstMs, cost, inTok: usage?.input_tokens, cachedTok: usage?.input_tokens_details?.cached_tokens || 0, outTok: usage?.output_tokens, reasonTok: usage?.output_tokens_details?.reasoning_tokens || 0 };
}
