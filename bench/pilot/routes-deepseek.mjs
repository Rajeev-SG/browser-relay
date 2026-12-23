// Practice calls only: DeepSeek V4.1 Flash by latency sort, :nitro, and latency
// sort on the priority tier, interleaved; 10 each after one warm-up.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CASES } from "./cases.mjs";
import { SYSTEM } from "./pilot.mjs";
import { chat, ROUTES, spent } from "./openrouter.mjs";

const names = process.argv[2] ? Object.keys(JSON.parse(process.argv[2])) : Object.keys(ROUTES);
const routes = process.argv[2] ? JSON.parse(process.argv[2]) : ROUTES;
const ask = (name, k) => chat(routes[name], [{ role: "system", content: SYSTEM }, { role: "user", content: `GOAL: ${k.goal}\nPAGE:\n${k.snapshot}` }]);
const rows = [];
for (const name of names) await ask(name, CASES[0]).catch((e) => console.log(name, "warm-up:", e.message.slice(0, 200)));
for (let i = 0; i < 10; i++) for (let j = 0; j < names.length; j++) {
  const name = names[(i + j) % names.length];
  try { const r = await ask(name, CASES[i + 1]); rows.push({ name, ...r }); }
  catch (e) { rows.push({ name, error: e.message.slice(0, 200) }); }
}
const med = (a) => { const s = a.filter((x) => x !== undefined).sort((x, y) => x - y); return s.length ? Math.round((s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2) : null; };
for (const name of names) {
  const r = rows.filter((x) => x.name === name && !x.error);
  const hosts = {};
  for (const x of r) hosts[`${x.provider}/${x.tier}`] = (hosts[`${x.provider}/${x.tier}`] || 0) + 1;
  console.log(name, "n", r.length, "first", med(r.map((x) => x.firstMs)), "total", med(r.map((x) => x.ms)), "slowest", Math.round(Math.max(...r.map((x) => x.ms))), "reasonTok", med(r.map((x) => x.reasonTok)), "json", r.filter((x) => /\{.*"action"/s.test(x.text)).length, JSON.stringify(hosts), rows.find((x) => x.name === name && x.error)?.error ?? "");
}
writeFileSync(fileURLToPath(new URL(`results/deepseek-routes${process.argv[3] || ""}.json`, import.meta.url)), JSON.stringify(rows, null, 1));
console.log("total spent", spent().toFixed(5));
