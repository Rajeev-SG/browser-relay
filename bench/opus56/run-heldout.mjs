#!/usr/bin/env node
// Runs a task set against several builds, one run at a time, rotating the build
// order every repetition so machine drift hits all builds equally.
// Usage: node bench/opus56/run-heldout.mjs [--builds before,neon,live,mine] [--rtts 0,20,80]
//          [--runs 15] [--tasks id,id] [--set heldout|dev] [--out file.json] [--check]
import { writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { HERE, launchBuild, pickBuilds, startFixtures, waitFor } from "./env.mjs";
import { summary, speedup, round } from "./stats.mjs";
import { HELDOUT_V2 } from "./heldout.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const builds = pickBuilds(opt("builds"));
const rtts = opt("rtts", "0,20,80").split(",").map(Number);
const runs = Number(opt("runs", 15));
const check = args.includes("--check");
const only = opt("tasks")?.split(",");
const tasks = HELDOUT_V2.filter((t) => !only || only.includes(t.id));
const dir = join(HERE, "heldout");

export async function runTask(env, tabs, task, rep, base) {
  const { page, tabId } = task.background ? tabs.background : tabs.foreground;
  const params = task.params?.(rep) || {};
  const sessionId = `ho-${task.id}-${rep}`.slice(0, 100);
  await page.goto(base + task.path(params), { waitUntil: task.ready || "load" });
  await task.reset?.(page);
  const { request } = env;
  const act = (actions) => request("POST", "/api/actions", { tabId, sessionId, actions });
  const ctx = {
    request, tabId, sessionId, base, params, act,
    observe: () => request("POST", "/api/observe", { tabId, sessionId }),
    scroll: (action) => act([action]),
  };
  let error = null, result;
  const t0 = performance.now();
  try { result = await task.run(ctx); } catch (e) { error = `${e.code || ""} ${e.message}`.trim().slice(0, 200); }
  const ms = performance.now() - t0;
  let pass = false;
  if (!error) { try { pass = (await task.verify({ page, result, params })) === true; } catch (e) { error = `verify: ${e.message}`.slice(0, 200); } }
  await request("POST", "/api/sessions", { sessionId, action: "stop" }).catch(() => {});
  return { rep, ms: round(ms), pass, ...(error ? { error } : {}) };
}

// One foreground tab, one tab that stays hidden behind it. Tabs are created
// through the relay so ids are known without matching URLs.
export async function openTabs(env, base, file) {
  const open = async (tag) => {
    const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/${file}?tab=${tag}` });
    const page = await waitFor(() => env.context.pages().find((p) => p.url().includes(`tab=${tag}`)), 10000, `page ${tag}`);
    return { page, tabId };
  };
  const background = await open("bg"), foreground = await open("fg");
  await foreground.page.bringToFront();
  await waitFor(() => foreground.page.evaluate(() => document.visibilityState === "visible"), 5000, "foreground visible");
  if ((await background.page.evaluate(() => document.visibilityState)) !== "hidden") throw new Error("background tab is not hidden");
  return { background, foreground };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = { kind: "heldout-v2", node: process.version, runs, startedAt: new Date().toISOString(), builds: [], rtts: {}, load: [] };
  const fixtures = await startFixtures(dir);
  try {
    for (const rttMs of rtts) {
      const envs = [];
      try {
        envs.push(...(await Promise.all(builds.map((b) => launchBuild({ ...b, rttMs })))));
        out.chrome = envs[0].chromeVersion;
        out.builds = envs.map((e) => ({ name: e.name, ref: e.ref, sha: e.sha }));
        const tabs = new Map();
        for (const e of envs) tabs.set(e.name, await openTabs(e, fixtures.base, "ho-chart.html"));
        const table = (out.rtts[rttMs] = {});
        for (const task of tasks) {
          const samples = Object.fromEntries(envs.map((e) => [e.name, []]));
          // --check: pass/fail only, builds side by side. Never used for timings.
          if (check) await Promise.all(envs.map(async (e) => { for (let rep = 0; rep < runs + 1; rep++) samples[e.name].push(await runTask(e, tabs.get(e.name), task, rep, fixtures.base)); }));
          else for (let rep = 0; rep < runs + 1; rep++) {
            for (let k = 0; k < envs.length; k++) {
              const e = envs[(k + rep) % envs.length];
              samples[e.name].push(await runTask(e, tabs.get(e.name), task, rep, fixtures.base));
            }
          }
          out.load.push(round(loadavg()[0], 1));
          const row = (table[task.id] = {});
          for (const e of envs) {
            const warm = samples[e.name].slice(1), ok = warm.filter((s) => s.pass);
            row[e.name] = { pass: `${ok.length}/${warm.length}`, ...summary(ok.map((s) => s.ms)), samples: warm.map((s) => (s.pass ? s.ms : null)), errors: [...new Set(warm.map((s) => s.error).filter(Boolean))].slice(0, 3) };
          }
          const mine = row.mine?.samples;
          for (const e of envs) if (mine && e.name !== "mine") row[e.name].mineIsFasterBy = speedup(row[e.name].samples.filter(Boolean), mine.filter(Boolean));
          console.log(`rtt ${String(rttMs).padStart(2)} ${task.id.padEnd(22)} ` + envs.map((e) => `${e.name} ${row[e.name].pass} ${row[e.name].p50 ?? "-"}/${row[e.name].p95 ?? "-"}`).join("  |  ") + (envs.some((e) => row[e.name].errors.length) ? "  !! " + envs.flatMap((e) => row[e.name].errors.map((x) => `${e.name}: ${x}`)).join("; ") : ""));
        }
      } finally { for (const e of envs) await e.close(); }
    }
  } finally { await fixtures.close(); }
  if (opt("out")) await writeFile(join(HERE, "results", opt("out")), JSON.stringify(out));
}
