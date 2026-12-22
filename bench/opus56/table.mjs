#!/usr/bin/env node
// Merges result parts into one compact file, or prints a result file as Markdown.
// The same operation in several parts is pooled: every sample of every launch
// counts. Frame-bound operations need that, because each browser launch has its
// own display-clock phase and one launch alone can be 30 ms off either way.
// Usage: node bench/opus56/table.mjs merge out.json part-a.json part-b.json ...
//        node bench/opus56/table.mjs file.json
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./env.mjs";
import { speedup, summary } from "./stats.mjs";

const dir = join(HERE, "results"), load = (f) => JSON.parse(readFileSync(join(dir, f)));
const pool = (into, table) => {
  for (const [id, row] of Object.entries(table)) for (const [name, r] of Object.entries(row)) {
    const to = ((into[id] ||= {})[name] ||= { launches: [], samples: [], errors: [] });
    if (r.p50 !== undefined) to.launches.push(r.p50);
    to.samples.push(...r.samples);
    to.errors = [...new Set([...to.errors, ...r.errors])];
  }
};
const settle = (table) => {
  for (const row of Object.values(table)) for (const [name, r] of Object.entries(row)) {
    const good = (x) => x.samples.filter(Number.isFinite);
    row[name] = { pass: `${good(r).length}/${r.samples.length}`, ...summary(good(r)), ...(name !== "mine" && row.mine ? { mineIsFasterBy: speedup(good(r), good(row.mine)) } : {}), ...r };
  }
};
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "merge") {
  const [out, ...parts] = rest, all = parts.map(load), first = all[0], tables = {};
  for (const p of all) for (const [k, t] of Object.entries(p.rtts || { ops: p.ops })) pool((tables[k] ||= {}), t);
  Object.values(tables).forEach(settle);
  writeFileSync(join(dir, out), JSON.stringify({ kind: first.kind, node: first.node, chrome: first.chrome, builds: first.builds, pauseMs: first.pauseMs,
    parts: all.map((p) => ({ startedAt: p.startedAt, runs: p.runs, load: p.load })), ...(first.rtts ? { rtts: tables } : tables) }) + "\n");
} else {
  const file = load(cmd), names = file.builds.map((b) => b.name), rows = [];
  const cell = (r) => (!r?.n ? `fails (${r?.pass ?? "-"})` : `${r.p50} / ${r.p95}${r.n === r.samples.length ? "" : ` (${r.pass})`}`);
  const gain = (r) => (r?.mineIsFasterBy ? `${r.mineIsFasterBy.x}x [${r.mineIsFasterBy.ci.join("–")}]` : "-");
  const add = (label, row) => rows.push([label, `${row.mine?.n ?? "-"}${row.mine?.launches?.length > 1 ? ` in ${row.mine.launches.length}` : ""}`, ...names.map((n) => cell(row[n])), gain(row.live), gain(row.neon)]);
  if (file.ops) for (const [id, row] of Object.entries(file.ops)) add(`\`${id}\``, row);
  else for (const [rtt, tasks] of Object.entries(file.rtts)) for (const [id, row] of Object.entries(tasks)) add(`\`${id}\` @${rtt} ms`, row);
  console.log(`| Operation | n | ${names.join(" | ")} | vs live | vs neon |\n|---|---|${names.map(() => "---|").join("")}---|---|`);
  for (const r of rows) console.log(`| ${r.join(" | ")} |`);
}
