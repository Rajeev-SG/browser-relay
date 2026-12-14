#!/usr/bin/env node
// Benchmark Opt 4: /api/batch multi-tab parallel execution (0ms, 20ms, 80ms RTT),
// persistent /ws client RPC, observation cacheMs/ETag, and tab-isolation verification.

import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer } from "./lib/env.mjs";
import { DEV_TASKS } from "./lib/tasks.mjs";
import { summarize, throughputTasksPerSec, round } from "./lib/stats.mjs";

// These are off by default; this benchmark measures the opt-in features, so
// the daemon it spawns (which inherits process.env) must enable them.
process.env.BROWSER_RELAY_EXPERIMENTAL ??= "all";
const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = resolve(__dirname, "results");

async function setupWorkers(env, fastUrl, concurrency) {
  await env.page.goto(fastUrl, { waitUntil: "load" });
  const firstTab = await env.waitForTab((t) => t.url.startsWith(fastUrl.split("/invoice")[0]));
  const tabIds = [firstTab.id];
  // Create extra tabs in parallel!
  const created = await Promise.all(
    Array.from({ length: concurrency - 1 }, () =>
      env.request("POST", "/api/tabs/create", { url: fastUrl }),
    ),
  );
  for (const c of created) tabIds.push(c.tabId);

  const originPrefix = fastUrl.split("/invoice")[0];
  const until = Date.now() + 15000;
  let pages = [];
  while (Date.now() < until) {
    pages = env.context.pages().filter((p) => p.url().startsWith(originPrefix));
    if (pages.length >= concurrency) {
      const ok = await Promise.all(
        pages.map((p) => p.evaluate(() => document.readyState === "complete").catch(() => false)),
      );
      if (ok.every(Boolean)) break;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  for (let i = 0; i < pages.length; i++) {
    await pages[i].evaluate((m) => (window.__wid = m), `w-${concurrency}-${i}`);
  }
  const workers = [];
  for (const tabId of tabIds) {
    const r = await env.request("POST", "/api/evaluate", { tabId, expression: "window.__wid" });
    const idx = pages.findIndex((_, i) => `w-${concurrency}-${i}` === r.value);
    if (idx >= 0) workers.push({ tabId, page: pages[idx], sessionId: `opt4-s-${concurrency}-${idx}` });
  }
  return workers;
}

async function benchBatchParallel(fixtureBaseUrl, rttMs, concurrencyList, waves = 6) {
  const invoiceTask = DEV_TASKS[0];
  const fastUrl = `${fixtureBaseUrl}${invoiceTask.fastUrlPath}`;
  const env = await setupBenchEnv({ gitRef: "WORKTREE", rttMs, startUrl: fastUrl });
  const wsReq = env.sdkModule.createWsTransport({ url: `http://127.0.0.1:${env.clientPort}` });

  try {
    const byConcurrency = {};
    const owners = ["alice", "bob", "carol"];

    for (const c of concurrencyList) {
      const workers = await setupWorkers(env, fastUrl, c);
      // Warmup 1 wave so sessions are claimed & WS is open
      await wsReq("POST", "/api/batch", {
        parallel: true,
        requests: workers.map((w, i) => ({
          id: `warm-${i}`,
          method: "POST",
          path: "/api/actions",
          body: {
            tabId: w.tabId,
            sessionId: w.sessionId,
            fastPath: true,
            observe: "none",
            actions: [
              { type: "fill", target: { selector: "#query" }, text: `WARM-${i}` },
              { type: "select", target: { selector: "#owner" }, value: "alice" },
              { type: "check", target: { selector: "#active" }, checked: true },
              { type: "click", target: { selector: "#submit-btn" } },
              { type: "wait", target: { selector: "#status[data-ready]" } },
            ],
          },
        })),
      });

      // Security/isolation check on c >= 2: verify another session is rejected even inside /api/batch
      let isolationBlocked = null;
      if (c >= 2) {
        const probe = await wsReq("POST", "/api/batch", {
          parallel: true,
          requests: [
            {
              id: "intruder",
              method: "POST",
              path: "/api/observe",
              body: { tabId: workers[0].tabId, sessionId: "wrong-session" },
            },
          ],
        }).catch((e) => e.payload || { ok: false, code: e.code });
        isolationBlocked = probe?.ok === false && (probe?.results?.[0]?.code === "tab_claimed" || probe?.code === "tab_claimed");
      }

      const waveLatenciesMs = [];
      let totalTasks = 0;
      let totalPassed = 0;
      const memBefore = env.sampleMemory();

      for (let wIdx = 0; wIdx < waves; wIdx++) {
        const jobs = workers.map((w, i) => ({
          worker: w,
          params: {
            query: `BATCH-${rttMs}-${c}-${wIdx}-${i}`,
            owner: owners[(wIdx + i) % owners.length],
            active: (wIdx + i) % 2 === 0,
          },
        }));

        const t0 = performance.now();
        const batchRes = await wsReq("POST", "/api/batch", {
          parallel: true,
          requests: jobs.map((j, i) => ({
            id: `w${wIdx}-t${i}`,
            method: "POST",
            path: "/api/actions",
            body: {
              tabId: j.worker.tabId,
              sessionId: j.worker.sessionId,
              fastPath: true,
              observe: "none",
              actions: [
                { type: "fill", target: { selector: "#query" }, text: j.params.query },
                { type: "select", target: { selector: "#owner" }, value: j.params.owner },
                { type: "check", target: { selector: "#active" }, checked: j.params.active },
                { type: "click", target: { selector: "#submit-btn" } },
                { type: "wait", target: { selector: "#status[data-ready]" } },
                {
                  type: "assert",
                  target: { selector: "#status" },
                  textEquals: `Found: ${j.params.query} / ${j.params.owner} / ${j.params.active ? "active" : "all"}`,
                },
              ],
            },
          })),
        });
        const waveMs = performance.now() - t0;
        waveLatenciesMs.push(waveMs);

        // Independent Playwright verification on EVERY tab (no cross-tab bleed)
        const verdicts = await Promise.all(
          jobs.map((j) => invoiceTask.verify(j.worker.page, j.params, { tabIsolated: true })),
        );
        totalTasks += jobs.length;
        totalPassed += verdicts.filter((v, i) => v.pass && batchRes.results?.[i]?.ok).length;
      }

      const memAfter = env.sampleMemory();
      const totalWallMs = waveLatenciesMs.reduce((a, b) => a + b, 0);

      for (const w of workers) {
        await wsReq("POST", "/api/sessions", { sessionId: w.sessionId, action: "stop" }).catch(() => {});
        if (w.page !== env.page) await wsReq("POST", "/api/tabs/close", { tabId: w.tabId }).catch(() => {});
      }

      byConcurrency[`c${c}`] = {
        concurrency: c,
        waves,
        taskCount: totalTasks,
        passed: totalPassed,
        passRate: round(totalPassed / totalTasks, 4),
        isolationBlocked,
        waveLatencyMs: summarize(waveLatenciesMs),
        effectivePerTaskMs: round(totalWallMs / Math.max(1, totalPassed), 2),
        throughputTasksPerSec: throughputTasksPerSec(totalPassed, totalWallMs),
        memoryBefore: memBefore,
        memoryAfter: memAfter,
      };
    }

    // Also measure observation caching + WS vs HTTP single-command latency on rtt=0
    let cacheBench = null;
    if (rttMs === 0) {
      const tab = await env.waitForTab((t) => t.url.startsWith(fixtureBaseUrl));
      const sid = "cache-bench";
      const uncachedMs = [], cachedMs = [], etagMs = [], wsPingMs = [], httpPingMs = [];
      let fullBytes = 0, etagBytes = 0;

      for (let i = 0; i < 15; i++) {
        const th0 = performance.now();
        await env.request("GET", "/api/capabilities");
        httpPingMs.push(performance.now() - th0);

        const tw0 = performance.now();
        await wsReq("GET", "/api/capabilities");
        wsPingMs.push(performance.now() - tw0);
      }

      const first = await wsReq("POST", "/api/observe", { tabId: tab.id, sessionId: sid, diff: false });
      fullBytes = Buffer.byteLength(first.snapshot || "");
      for (let i = 0; i < 11; i++) {
        const t0 = performance.now();
        const r0 = await wsReq("POST", "/api/observe", { tabId: tab.id, sessionId: sid, diff: false });
        uncachedMs.push(performance.now() - t0);

        const t1 = performance.now();
        const r1 = await wsReq("POST", "/api/observe", { tabId: tab.id, sessionId: sid, diff: false, cacheMs: 5000 });
        cachedMs.push(performance.now() - t1);
        if (!r1.cached) throw new Error("Expected cacheMs hit");

        const t2 = performance.now();
        const r2 = await wsReq("POST", "/api/observe", {
          tabId: tab.id,
          sessionId: sid,
          diff: false,
          ifNoneMatch: r0.etag,
        });
        etagMs.push(performance.now() - t2);
        etagBytes = Buffer.byteLength(r2.snapshot || "");
        if (!r2.notModified) throw new Error("Expected notModified on matching etag");
      }
      await wsReq("POST", "/api/sessions", { sessionId: sid, action: "stop" }).catch(() => {});
      cacheBench = {
        httpCapabilitiesMs: summarize(httpPingMs),
        wsCapabilitiesMs: summarize(wsPingMs),
        observeUncachedMs: summarize(uncachedMs),
        observeCacheHitMs: summarize(cachedMs),
        observeEtagNotModifiedMs: summarize(etagMs),
        fullSnapshotBytes: fullBytes,
        etagNotModifiedSnapshotBytes: etagBytes,
      };
    }

    return { rttMs, chromeVersion: env.chromeVersion, byConcurrency, cacheBench };
  } finally {
    wsReq.close();
    await env.close();
  }
}

async function main() {
  const fixtures = await startFixtureServer();
  try {
    const out = {
      measuredAt: new Date().toISOString(),
      nodeVersion: process.version,
      rtts: {},
    };
    for (const rttMs of [0, 20, 80]) {
      console.error(`[bench-opt4] rtt=${rttMs}ms`);
      out.rtts[`rtt_${rttMs}ms`] = await benchBatchParallel(fixtures.baseUrl, rttMs, [1, 4, 8, 12, 16], 6);
    }
    await mkdir(RESULTS_DIR, { recursive: true });
    const outPath = resolve(RESULTS_DIR, "opt4-transport-batch.json");
    await writeFile(outPath, JSON.stringify(out, null, 2) + "\n", "utf8");
    for (const [k, v] of Object.entries(out.rtts)) {
      console.log(`\n=== ${k} ===`);
      for (const [ck, cv] of Object.entries(v.byConcurrency)) {
        console.log(`${ck}: ${cv.passed}/${cv.taskCount} wave_p50=${cv.waveLatencyMs.p50}ms per_task=${cv.effectivePerTaskMs}ms tput=${cv.throughputTasksPerSec} t/s iso=${cv.isolationBlocked} rss=${cv.memoryAfter.totalRssMb}MB`);
      }
      if (v.cacheBench) console.log("cacheBench:", JSON.stringify(v.cacheBench, null, 2));
    }
  } finally {
    await fixtures.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
