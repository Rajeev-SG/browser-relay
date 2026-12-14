// Pinned OpenRouter LLM client matching web-automation-microbench (z-ai/glm-5.3-flash, latency-sorted).
// Reads API key from OPENROUTER_API_KEY or macOS Keychain (codex-openrouter); NEVER logs or prints it.

import { execFileSync } from "node:child_process";

export const PINNED_MODEL = "z-ai/glm-5.3-flash";
// Published Makora latency-sorted rates from web-automation-microbench
export const PRICE_PER_MTOK = { input: 0.075, output: 0.25, cached: 0.0375 };

let cachedKey = null;

export function getOpenRouterKey() {
  if (cachedKey) return cachedKey;
  if (process.env.OPENROUTER_API_KEY) {
    cachedKey = process.env.OPENROUTER_API_KEY.trim();
    return cachedKey;
  }
  try {
    cachedKey = execFileSync("security", ["find-generic-password", "-s", "codex-openrouter", "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return cachedKey;
  } catch {
    return "";
  }
}

export function estimateCostUsd(tokens) {
  const uncachedIn = Math.max(0, (tokens.input || 0) - (tokens.cached || 0));
  const cached = tokens.cached || 0;
  const output = tokens.output || 0;
  const usd =
    (uncachedIn * PRICE_PER_MTOK.input +
      cached * PRICE_PER_MTOK.cached +
      output * PRICE_PER_MTOK.output) /
    1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}

export async function callOpenRouter(messages, { maxTokens = 1600, timeoutMs = 45000 } = {}) {
  const key = getOpenRouterKey();
  if (!key) throw new Error("OpenRouter API key unavailable");
  const t0 = performance.now();
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: PINNED_MODEL,
      messages,
      max_tokens: maxTokens,
      temperature: 0,
      reasoning: { effort: "low", exclude: true },
      response_format: { type: "json_object" },
      provider: { sort: "latency" },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Math.round((performance.now() - t0) * 10) / 10;
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenRouter HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  const usage = data.usage || {};
  const cached = usage.prompt_tokens_details?.cached_tokens || 0;
  const tokens = {
    input: usage.prompt_tokens || 0,
    output: usage.completion_tokens || 0,
    cached,
  };
  const content = data.choices?.[0]?.message?.content || "";
  return {
    content,
    latencyMs,
    provider: data.provider || "unknown",
    model: data.model || PINNED_MODEL,
    tokens,
    costUsd: estimateCostUsd(tokens),
  };
}
