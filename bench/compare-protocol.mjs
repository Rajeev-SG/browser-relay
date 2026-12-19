#!/usr/bin/env node
// Print p50/p95 of the default-path "actions" variant per task and RTT; with a second file, show before -> after.
// Usage: node bench/compare-protocol.mjs before.json [after.json]
import { readFileSync } from "node:fs";
const load = (f) => {
  const j = JSON.parse(readFileSync(f, "utf8"));
  const rows = {};
  for (const build of Object.values(j.protocol || {})) for (const s of Object.values(build)) {
    if (!s || s.rttMs === undefined || !s.tasks) continue;
    for (const [id, t] of Object.entries(s.tasks)) {
      const a = t.variants?.actions;
      if (a) rows[`${id}@${s.rttMs}`] = { p50: a.latencyMs.p50, p95: a.latencyMs.p95, n: a.warmPassed, of: a.warmRuns };
    }
  }
  return rows;
};
const a = load(process.argv[2]);
const b = process.argv[3] ? load(process.argv[3]) : null;
for (const k of Object.keys(a)) {
  const x = a[k], y = b?.[k];
  console.log(k.padEnd(32), `p50 ${x.p50}  p95 ${x.p95}  (${x.n}/${x.of})` + (y ? `  ->  p50 ${y.p50} (${(100 * (y.p50 / x.p50 - 1)).toFixed(1)}%)  p95 ${y.p95}  (${y.n}/${y.of})` : ""));
}
