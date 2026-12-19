#!/usr/bin/env node
// Per-step breakdown of default-path click and scroll inside the extension.
// Bench-only: the COPIED extension gets timing wrappers around cdp() and awaitPaint(); shipped code is untouched.
// Usage: node bench/profile-steps.mjs [--runs 40] [--out steps-baseline.json] [--label x]
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer } from "./lib/env.mjs";
import { summarize, round } from "./lib/stats.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const runs = Number(opt("runs", 40));
const out = opt("out", "steps.json");
const label = opt("label", "run");

async function instrument(extDir) {
  const f = join(extDir, "automation.js");
  let src = await readFile(f, "utf8");
  const wrap = (sig, name, keyExpr) => {
    if (!src.includes(sig)) throw new Error(`instrument: ${sig} not found`);
    src = src.replace(sig, `${sig.replace(/^async function (\w+)/, "async function $1")}
    const __t0 = performance.now();
    try { return await ${name}__inner(...arguments); }
    finally { (globalThis.__steps ||= []).push({ k: ${keyExpr}, ms: performance.now() - __t0, t: __t0 }); }
  }
  async function ${name}__inner${sig.slice(sig.indexOf("("))}`);
  };
  wrap("async function cdp(tabId, method, params = {}, sessionId) {", "cdp",
    `method + (params && params.type ? ":" + params.type : (params && params.expression ? ":" + String(params.expression).slice(0, 24) : ""))`);
  wrap("async function awaitPaint(tabId, sessionId) {", "awaitPaint", `"awaitPaint"`);
  wrap("async function awaitScrollSettled(tabId, before, sessionId) {", "awaitScrollSettled", `"awaitScrollSettled"`);
  await writeFile(f, src);
}

const fixtures = await startFixtureServer();
const env = await setupBenchEnv({ gitRef: "WORKTREE", startUrl: `${fixtures.baseUrl}/invoice-form.html`, patchExtension: instrument });
try {
  const tab = await env.waitForTab((t) => t.url.startsWith(fixtures.baseUrl));
  const sw = env.context.serviceWorkers()[0];
  const drain = async () => sw.evaluate(() => { const s = globalThis.__steps || []; globalThis.__steps = []; return s; });
  await env.page.setContent(`<!doctype html><title>t</title><body style="margin:0"><div style="height:6000px"><button id="b" style="margin:40px">go</button></div><script>document.getElementById('b').onclick=()=>{window.__c=(window.__c||0)+1}</script></body>`);
  const act = async (sessionId, actions) => {
    const t0 = performance.now();
    await env.request("POST", "/api/actions", { tabId: tab.id, sessionId, actions, observe: "none" });
    return performance.now() - t0;
  };
  const results = {};
  const measure = async (name, actions, reset, mk) => {
    const totals = [], steps = {}, counts = {};
    for (let i = 0; i < runs + 3; i++) {
      if (reset) await reset();
      await drain();
      const ms = await act("prof", mk ? mk() : actions);
      const s = await drain();
      if (i < 3) continue;
      totals.push(ms);
      const per = {};
      for (const e of s) (per[e.k] ||= []).push(e.ms);
      for (const [k, v] of Object.entries(per)) { (steps[k] ||= []).push(v.reduce((a, b) => a + b, 0)); counts[k] = v.length; }
    }
    results[name] = { clientWallMs: summarize(totals), steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, { ...summarize(v), callsPerRun: counts[k] }])) };
  };
  await measure("click", [{ type: "click", target: { selector: "#b" } }]);
  const clicks = await env.page.evaluate(() => window.__c);
  await measure("scroll", [{ type: "scroll", x: 400, y: 350, deltaY: 300 }], () => env.page.evaluate(() => window.scrollTo(0, 0)));
  const urls = [`${fixtures.baseUrl}/todomvc.html`, `${fixtures.baseUrl}/invoice-form.html`];
  let flip = 0;
  await measure("navigate", null, null, () => [{ type: "navigate", url: urls[flip++ % 2] }]);
  await env.page.setContent(`<!doctype html><title>k</title><input id="i" autofocus>`);
  await measure("key", [{ type: "key", key: "a" }], () => env.page.focus("#i"));
  const payload = { label, node: process.version, runs, measuredAt: new Date().toISOString(), clicksObserved: clicks, results };
  await writeFile(resolve(dirname(fileURLToPath(import.meta.url)), "results", out), JSON.stringify(payload, null, 2));
  for (const [n, r] of Object.entries(results)) {
    console.log(`${n}: wall p50 ${r.clientWallMs.p50} p95 ${r.clientWallMs.p95}`);
    for (const [k, v] of Object.entries(r.steps)) console.log("   ", k.padEnd(44), `p50 ${v.p50}  p95 ${v.p95}  x${v.callsPerRun}`);
  }
} finally {
  await env.close();
  await fixtures.close();
}
