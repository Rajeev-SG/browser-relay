#!/usr/bin/env node
// Stage trace: where one default call's time goes, client to page and back.
//   http   client + HTTP + daemon entry/exit   = client total - daemon's own request time
//   link   daemon <-> extension messages        = daemon time - time the extension held the message
//   ext    extension JavaScript                 = extension time not covered by any browser call
//   cdp    browser calls (union of overlaps)    = CDP, page script, paint waits, input acks
// Instrumentation goes into a temp copy of the extension, never the build.
// Usage: node bench/opus56/trace.mjs [--build live] [--only ids] [--runs 15] [--pause ms] [--out f.json]
import { readFile, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { HERE, launchBuild, pickBuilds, startFixtures } from "./env.mjs";
import { quantile, round } from "./stats.mjs";
import { openTabs } from "./run-heldout.mjs";
import { OPS } from "./ops.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const runs = Number(opt("runs", 15)), pauseMs = Number(opt("pause", 0));
const only = opt("only")?.split(",");
const ops = OPS.filter((o) => o.run && (!only || only.some((x) => (x.endsWith("*") ? o.id.startsWith(x.slice(0, -1)) : o.id === x))));

const PRELUDE = `
globalThis.__t=[];{const now=()=>performance.timeOrigin+performance.now();
const id=d=>{if(d.length>2e5)return /"id":(\\d+)/.exec(d.slice(0,200)+d.slice(-200))?.[1]|0;try{return JSON.parse(d).id}catch{}};const W=globalThis.WebSocket;globalThis.WebSocket=class extends W{constructor(...a){super(...a);this.addEventListener('message',e=>__t.push(['in',now(),e.data.length,id(e.data)]))}send(d){__t.push(['out',now(),d.length,id(d)]);super.send(d)}};
const c=chrome.debugger.sendCommand.bind(chrome.debugger);chrome.debugger.sendCommand=(target,method,params)=>{const s=now(),e=['cdp',s,0,method+(params?.type?':'+params.type:''),0];__t.push(e);const p=c(target,method,params);const f=()=>{e[2]=now()};p.then(f,f);return p};}
`;
const union = (spans) => { let sum = 0, end = -Infinity; for (const [s, e] of spans.sort((a, b) => a[0] - b[0])) { if (e <= end) continue; sum += e - Math.max(s, end); end = e; } return sum; };

const fixtures = await startFixtures(join(HERE, "fixtures"));
const out = { build: opt("build", "live"), runs, pauseMs, ops: {} };
let env;
try {
  env = await launchBuild({ ...pickBuilds(out.build)[0], patchExtension: async (dir) => {
    // Imports are hoisted, so the prelude still runs before any module-level connect().
    const f = join(dir, "background.js"); await writeFile(f, PRELUDE + (await readFile(f, "utf8")));
  } });
  const tabs = await openTabs(env, fixtures.base, "ops.html");
  const logFile = () => join(env.logDir, readdirSync(env.logDir).find((f) => f.endsWith(".log")));
  const daemonMs = async () => {
    const lines = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.event === "http.request" && l.path !== "/api/debug");
    return lines;
  };
  for (const op of ops) {
    const rows = [], per = new Map();
    for (let rep = 0; rep < (op.heavy ? 5 : runs) + 2; rep++) {
      const { page, tabId } = op.bg ? tabs.background : tabs.foreground;
      const file = `${fixtures.base}/${op.page || "ops.html"}`;
      const c = { request: env.request, page, tabId, base: fixtures.base, rep, nonce: `n${rep}`, ink: [30, 60, 90], sessionId: "ops" };
      if (!page.url().startsWith(file)) await page.goto(file);
      await page.evaluate((n) => window.reset(n, "rgb(30,60,90)"), c.nonce);
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      await op.prep?.(c);
      await env.worker().evaluate(() => { __t.length = 0; });
      const before = (await daemonMs()).length;
      const t0 = performance.now(), r = await op.run(c), total = performance.now() - t0;
      const t = await env.worker().evaluate(() => __t.slice());
      const v = await op.check(c, r);
      if (!v.ok) throw new Error(`${op.id}: effect check failed`);
      const daemon = (await daemonMs()).slice(before).reduce((s, l) => s + l.durationMs, 0);
      // Pair each request with its reply by id; pushed events are not replies.
      const spans = t.filter((e) => e[0] === "in" && e[3]).flatMap((e) => { const o = t.find((x) => x[0] === "out" && x[3] === e[3]); return o ? [[e[1], o[1]]] : []; });
      const ext = union(spans), lo = spans[0]?.[0] ?? 0, hi = Math.max(0, ...spans.map((x) => x[1]));
      const calls = t.filter((e) => e[0] === "cdp" && e[2] && e[1] < hi).map((e) => [Math.max(e[1], lo), Math.min(e[2], hi), e[3], e[2] - e[1]]);
      // clip browser calls to the message spans
      const cdp = union(calls.flatMap(([s, e]) => spans.map(([a, b]) => [Math.max(s, a), Math.min(e, b)]).filter(([x, y]) => y > x)));
      if (rep < 2) continue;
      rows.push({ total, http: total - daemon, link: daemon - ext, ext: ext - cdp, cdp, msgs: spans.length, calls: calls.length });
      calls.forEach(([, , m, d], i) => { const k = `${String(i + 1).padStart(2)} ${m}`; if (!per.has(k)) per.set(k, []); per.get(k).push(d); });
    }
    const p = (k) => round(quantile(rows.map((x) => x[k]), 0.5), 2);
    const stage = { total: p("total"), http: p("http"), link: p("link"), ext: p("ext"), cdp: p("cdp"), msgs: p("msgs"), calls: p("calls") };
    stage.sharesPct = round(((stage.http + stage.link + stage.ext + stage.cdp) / stage.total) * 100, 1);
    stage.cdpCalls = [...per].filter(([, v]) => v.length >= rows.length / 2).map(([k, v]) => [k.trim(), round(quantile(v, 0.5), 2)]);
    out.ops[op.id] = stage;
    console.log(`${op.id.padEnd(20)} total ${stage.total}  http ${stage.http}  link ${stage.link}  ext ${stage.ext}  cdp ${stage.cdp}  sum ${stage.sharesPct}%  msgs ${stage.msgs}\n   ${stage.cdpCalls.map(([k, v]) => `${k}=${v}`).join("  ")}`);
  }
} finally { await env?.close(); await fixtures.close(); }
if (opt("out")) await writeFile(join(HERE, "results", opt("out")), JSON.stringify(out));
