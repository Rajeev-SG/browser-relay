// Times each zero-retention typing host, and checks the three decision models
// answer a many-option question. No page content is sent.
import { appendFileSync } from "node:fs";
import { loadavg } from "node:os";
import { chat, decide, PILOTS, spent } from "./or.mjs";

const log = (row) => { appendFileSync(new URL("results/probe.jsonl", import.meta.url), JSON.stringify({ at: new Date().toISOString(), load: loadavg()[0], ...row }) + "\n"); };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const filler = Array.from({ length: 150 }, (_, i) => `Row ${i}: Public library branch ${i} opens at ${8 + (i % 4)}:00.`).join("\n");

const HOSTS = ["together", "together/us", "fireworks", "deepinfra/fp8", "digitalocean", "perplexity", "baseten", "modelrun/fp4", "sail-research/fp4", "ionstream"];
const times = {};
for (let i = 0; i < 5; i++) for (const tag of HOSTS) {
  try {
    const r = await chat({ model: "deepseek/deepseek-v4.1-flash", tag }, [
      { role: "system", content: 'Return one JSON object {"text": "..."} and nothing else.' },
      { role: "user", content: `GOAL: type the opening time of branch ${40 + i}.\n${filler}` },
    ], { maxTokens: 60 });
    const ok = r.text.includes(`${8 + ((40 + i) % 4)}:00`);
    (times[tag] ||= []).push(r.ms);
    log({ kind: "typing", tag, ms: r.ms, provider: r.provider, ok, cost: r.cost });
  } catch (error) { log({ kind: "typing", tag, error: error.message }); }
}
for (const [tag, t] of Object.entries(times)) console.log(tag, t.length, median(t).toFixed(0), Math.max(...t).toFixed(0));

for (const [name, pilot] of Object.entries(PILOTS)) for (const n of [100, 200, 300]) {
  const criteria = Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), `link "Branch ${i + 1}"`]));
  try {
    const r = await decide(pilot, { page: "a list of branches" }, { target: { type: "choice", instructions: "Which link opens Branch 57?", criteria } });
    console.log(name, n, r.answers.target.choice, r.ms.toFixed(0), r.provider);
    log({ kind: "options", name, n, ms: r.ms, choice: r.answers.target.choice, provider: r.provider });
  } catch (error) { console.log(name, n, error.message.slice(0, 200)); log({ kind: "options", name, n, error: error.message.slice(0, 200) }); }
}
console.log("spent", spent().toFixed(5));
