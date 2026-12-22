#!/usr/bin/env node
// Per-operation scoreboard. Every build does the same operation in turn; the
// order rotates each repetition. Latency = max(call returned, page effect) - start.
// Usage: node bench/opus56/run-ops.mjs [--builds before,neon,live,mine] [--runs 30]
//          [--only id,id] [--rtt 0] [--pause ms] [--out file.json] [--check]
// --pause waits before each call, so the extension's idle machinery has settled
// (a real agent thinks for seconds between calls; back-to-back loops hide that cost).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { HERE, launchBuild, pickBuilds, startFixtures } from "./env.mjs";
import { summary, speedup, round } from "./stats.mjs";
import { openTabs } from "./run-heldout.mjs";
import { OPS } from "./ops.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const builds = pickBuilds(opt("builds"));
const runs = Number(opt("runs", 30)), rttMs = Number(opt("rtt", 0)), pauseMs = Number(opt("pause", 0));
const check = args.includes("--check");
const only = opt("only")?.split(",");
const ops = OPS.filter((o) => !only || only.some((x) => (x.endsWith("*") ? o.id.startsWith(x.slice(0, -1)) : o.id === x)));
const absNow = () => performance.timeOrigin + performance.now();

function cli(env, argv) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [join(env.buildDir, "server/cli.js"), ...argv.map(String), ...(argv.includes("--tab") ? ["--session", "ops"] : [])], { env: env.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d)); p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => (code ? reject(new Error(`cli exit ${code}: ${stderr.slice(0, 200)}`)) : resolve({ stdout })));
  });
}
async function startMcp(env) {
  if (new URL(env.env.BROWSER_RELAY_URL).port !== String(env.port)) throw new Error("refusing to start MCP against a relay this bench does not own");
  const p = spawn(process.execPath, [join(env.buildDir, "server/mcp-server.js")], { env: { ...env.env, BROWSER_RELAY_SESSION: "ops" }, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map(); let id = 0;
  createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const rpc = (method, params) => new Promise((r) => { waiting.set(++id, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bench", version: "1" } });
  return { call: async ([name, a]) => { const m = await rpc("tools/call", { name, arguments: a }); if (m.error || m.result.isError) throw new Error(JSON.stringify(m.error || m.result.content).slice(0, 200)); return m.result; }, stop: () => p.kill() };
}

async function runOp(env, st, op, rep, base) {
  const { page, tabId } = op.bg ? st.tabs.background : st.tabs.foreground;
  const nonce = `n-${rep}-${Math.random().toString(36).slice(2, 8)}`;
  const ink = [20 + ((rep * 53) % 120), 20 + ((rep * 31) % 120), 20 + ((rep * 17) % 120)];
  const file = `${base}/${op.page || "ops.html"}`;
  const c = { request: env.request, page, tabId, base, rep, nonce, ink, sessionId: "ops", file: join(env.logDir, `shot-${op.id}.png`) };
  try {
    if (!page.url().startsWith(file)) await page.goto(file, { waitUntil: "load" });
    await page.evaluate(([n, rgb]) => window.reset(n, rgb), [nonce, `rgb(${ink.join(",")})`]);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    await op.prep?.(c);
    const t0 = absNow();
    const r = op.cli ? await cli(env, op.cli(c)) : op.mcp ? await st.mcp.call(op.mcp(c)) : await op.run(c);
    const returned = absNow();
    const v = await op.check(c, r);
    const start = op.overshoot ? v.at : t0;
    return { ok: !!v.ok, ms: round(Math.max(returned, v.at || 0) - start, 2), ...(v.at > returned + 1 ? { late: true } : {}), ...(v.ok ? {} : { error: "effect check failed" }) };
  } catch (e) { return { ok: false, error: `${e.code || ""} ${e.message}`.trim().slice(0, 180) }; }
}

const out = { kind: "ops", node: process.version, runs, rttMs, pauseMs, startedAt: new Date().toISOString(), builds: [], ops: {}, load: [] };
const fixtures = await startFixtures(join(HERE, "fixtures"));
const envs = [];
try {
  envs.push(...(await Promise.all(builds.map((b) => launchBuild({ ...b, rttMs })))));
  out.chrome = envs[0].chromeVersion;
  out.builds = envs.map((e) => ({ name: e.name, ref: e.ref, sha: e.sha }));
  const st = new Map();
  for (const e of envs) st.set(e.name, { tabs: await openTabs(e, fixtures.base, "ops.html"), mcp: ops.some((o) => o.mcp) ? await startMcp(e) : null });
  for (const op of ops) {
    const n = (op.heavy ? Math.max(3, Math.round(runs / 3)) : runs) + 1;
    const samples = Object.fromEntries(envs.map((e) => [e.name, []]));
    if (check || pauseMs >= 1000) {
      // Pass/fail, or paced runs: a paced op is mostly idle, so the builds share
      // the wait. In paced mode calls themselves are still serialised.
      let gate = Promise.resolve();
      await Promise.all(envs.map(async (e) => { for (let rep = 0; rep < n; rep++) { if (check) samples[e.name].push(await runOp(e, st.get(e.name), op, rep, fixtures.base)); } }));
      if (!check) for (let rep = 0; rep < n; rep++) for (let k = 0; k < envs.length; k++) { const e = envs[(k + rep) % envs.length]; samples[e.name].push(await (gate = runOp(e, st.get(e.name), op, rep, fixtures.base))); }
    } else for (let rep = 0; rep < n; rep++) for (let k = 0; k < envs.length; k++) { const e = envs[(k + rep) % envs.length]; samples[e.name].push(await runOp(e, st.get(e.name), op, rep, fixtures.base)); }
    const row = (out.ops[op.id] = {});
    out.load.push(round(loadavg()[0], 1));
    for (const e of envs) {
      const warm = samples[e.name].slice(1), ok = warm.filter((s) => s.ok);
      row[e.name] = { pass: `${ok.length}/${warm.length}`, ...summary(ok.map((s) => s.ms)), samples: warm.map((s) => (s.ok ? s.ms : null)), late: ok.filter((s) => s.late).length, errors: [...new Set(warm.map((s) => s.error).filter(Boolean))].slice(0, 3) };
    }
    for (const e of envs) if (row.mine && e.name !== "mine") row[e.name].mineIsFasterBy = speedup(row[e.name].samples.filter(Number.isFinite), row.mine.samples.filter(Number.isFinite));
    console.log(`${op.id.padEnd(22)} ` + envs.map((e) => `${e.name} ${row[e.name].pass} ${row[e.name].p50 ?? "-"}/${row[e.name].p95 ?? "-"}`).join("  |  ") + envs.flatMap((e) => row[e.name].errors.map((x) => `  !! ${e.name}: ${x}`)).join(""));
  }
  for (const s of st.values()) s.mcp?.stop();
} finally { for (const e of envs) await e.close(); await fixtures.close(); }
if (opt("out")) await writeFile(join(HERE, "results", opt("out")), JSON.stringify(out));
