// Stage 1: every candidate sees the same 20 practice decisions, interleaved so
// no model gets a quieter minute. One warm-up call each is not counted.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CASES } from "./cases.mjs";
import { questionsFor, read } from "./decide.mjs";
import { decide, spent } from "./openrouter.mjs";

export const CANDIDATES = [
  "typesafe/jev-1.16", "cloudflare/clef-flash", "perplexity/pplx-decider-flash-v1.2", "liquid/d1.3", "baseten/joey-1",
  "celeris/celeris-1.1-decision", "morph/reflex", "nvidia/nemotron-3.5-decision-8b", "google/gemini-decision-2",
  "microsoft/microsoft-decision-1.1", "upstage/solar-decide-flash", "subquadratic/subq-snap-1.3",
  // Added from the live catalogue: newer or "turbo/ultra" small models.
  "liquid/d1.3-ultra", "respan/span-02", "heygen/heygen-decision-1-turbo",
];
const grade = (kase, d) => {
  const got = d.target ? `${d.op}:${d.op === "select" ? d.option : d.target.name}` : d.op;
  return { got, ok: kase.ok.includes(got) };
};

const rows = [], dead = new Map();
const one = async (model, kase) => {
  const q = questionsFor({ goal: kase.goal, url: "http://127.0.0.1/practice", title: "Practice", snapshot: kase.snapshot, history: kase.history });
  const r = await decide(model, q.state, q.questions);
  const d = read(r.answers, q);
  return { model, case: kase.id, ms: r.ms, cost: r.cost, provider: r.provider, inTok: r.inTok, p: d.p, why: d.why, ...grade(kase, d) };
};
for (const model of CANDIDATES) await one(model, CASES[0]).catch((e) => dead.set(model, e.message));
for (const [i, kase] of CASES.entries()) {
  const order = CANDIDATES.map((_, k) => CANDIDATES[(k + i) % CANDIDATES.length]);
  for (const model of order) {
    if (dead.has(model)) continue;
    try { rows.push(await one(model, kase)); }
    catch (e) { rows.push({ model, case: kase.id, error: e.message, ok: false }); }
  }
}
const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))];
const table = CANDIDATES.map((model) => {
  const r = rows.filter((x) => x.model === model && !x.error);
  if (!r.length) return { model, dropped: dead.get(model) || rows.find((x) => x.model === model)?.error };
  const ms = r.map((x) => x.ms).sort((a, b) => a - b), right = r.filter((x) => x.ok), wrong = r.filter((x) => !x.ok);
  const mean = (a) => (a.length ? a.reduce((n, x) => n + (x.p ?? 0), 0) / a.length : null);
  return { model, correct: right.length, of: CASES.length, errors: rows.filter((x) => x.model === model && x.error).length, medianMs: Math.round((ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2), p90Ms: Math.round(pct(ms, 0.9)), maxMs: Math.round(ms.at(-1)), pRight: mean(right), pWrong: mean(wrong), lowestRight: right.length ? Math.min(...right.map((x) => x.p ?? 0)) : null, highestWrong: wrong.length ? Math.max(...wrong.map((x) => x.p ?? 0)) : null, cost: r.reduce((n, x) => n + x.cost, 0), wrong: wrong.map((x) => `${x.case}=${x.got}@${x.p?.toFixed(2)}`) };
}).sort((a, b) => (b.correct ?? -1) - (a.correct ?? -1) || a.medianMs - b.medianMs);
writeFileSync(fileURLToPath(new URL("results/bakeoff.json", import.meta.url)), JSON.stringify({ at: new Date().toISOString(), table, rows }, null, 1));
for (const t of table) console.log(t.dropped ? `${t.model}: DROPPED ${t.dropped.slice(0, 200)}` : `${t.model} ${t.correct}/${t.of} med ${t.medianMs} p90 ${t.p90Ms} max ${t.maxMs}ms p(right) ${t.pRight?.toFixed(2)} p(wrong) ${t.pWrong?.toFixed(2)} $${t.cost.toFixed(5)} ${t.wrong.join(" ")}`);
console.log("total spent", spent().toFixed(5));
