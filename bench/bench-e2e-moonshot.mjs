#!/usr/bin/env node
// End-to-end Moonshot Benchmark (Opt 5 + Opt 6):
// 1. Cold unseen LLM batched planning vs Baseline B single-step LLM (dev + held-out).
// 2. Real LLM compile-once -> verified parameterized workflow replay (sequential + parallel 4-tab wave).
// 3. Self-healing DOM drift fallback proof (corrupted selector -> Tier 0 reject -> Tier 1 LLM heal -> Tier 0 v2).

import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer } from "./lib/env.mjs";
import { DEV_TASKS, HELDOUT_TASKS } from "./lib/tasks.mjs";
import { summarize, throughputTasksPerSec, round } from "./lib/stats.mjs";
import { callOpenRouter, PINNED_MODEL, PRICE_PER_MTOK } from "./lib/llm.mjs";
import { createWorkflowEngine } from "../server/workflow.js";
import { runAdaptiveTask } from "../server/adaptive-agent.js";

// These are off by default; this benchmark measures the opt-in features, so
// the daemon it spawns (which inherits process.env) must enable them.
process.env.BROWSER_RELAY_EXPERIMENTAL ??= "all";
const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = resolve(__dirname, "results");

async function main() {
  const fixtures = await startFixtureServer();
  const targetTasks = [
    DEV_TASKS.find((t) => t.id === "dev_todomvc_local"),
    DEV_TASKS.find((t) => t.id === "dev_invoice_form"),
    HELDOUT_TASKS.find((t) => t.id === "heldout_checkout"),
  ];

  const env = await setupBenchEnv({
    gitRef: "WORKTREE",
    rttMs: 0,
    startUrl: `${fixtures.baseUrl}${targetTasks[0].urlPath}`,
  });
  const wsReq = env.sdkModule.createWsTransport({ url: `http://127.0.0.1:${env.clientPort}` });

  const report = {
    measuredAt: new Date().toISOString(),
    sha: env.sha,
    chromeVersion: env.chromeVersion,
    nodeVersion: env.nodeVersion,
    model: PINNED_MODEL,
    pricingPerMTok: PRICE_PER_MTOK,
    coldBatchedLlm: {},
    compiledWorkflowReplay: {},
    parallelWorkflowWave: null,
    driftSelfHealing: null,
  };

  try {
    const tabInfo = await env.waitForTab((t) => t.url.startsWith(fixtures.baseUrl));
    const tabId = tabInfo.id;

    // -----------------------------------------------------------------------
    // 1. Cold Unseen Batched LLM Planning (3 reps each, compileOnSuccess=false)
    // -----------------------------------------------------------------------
    for (const task of targetTasks) {
      const url = `${fixtures.baseUrl}${task.urlPath}`;
      const samples = [];
      for (let rep = 0; rep < 3; rep++) {
        await task.reset(env.page, url);
        const sid = `cold-batch-${task.id}-${rep}`;
        const res = await runAdaptiveTask({ experimental: true,
          request: wsReq,
          workflowEngine: null,
          callLlm: callOpenRouter,
          tabId,
          sessionId: sid,
          workflowId: task.id,
          instruction: task.instruction,
          params: task.params,
          compileOnSuccess: false,
          fastPath: true,
        });
        const verdict = await task.verify(env.page, task.params);
        await wsReq("POST", "/api/sessions", { sessionId: sid, action: "stop" }).catch(() => {});
        samples.push({
          rep,
          pass: res.ok && verdict.pass,
          tier: res.tier,
          totalWallMs: round(res.totalWallMs, 1),
          llmTimeMs: round(res.llmTimeMs, 1),
          browserTimeMs: round(res.browserTimeMs, 1),
          modelCalls: res.modelCalls,
          tokens: res.tokens,
          costUsd: round(res.costUsd, 7),
          error: res.error,
          ...(verdict.pass ? {} : { observed: verdict.observed }),
        });
      }
      const passed = samples.filter((s) => s.pass);
      const totalWallMs = samples.reduce((a, s) => a + s.totalWallMs, 0);
      const totalCost = samples.reduce((a, s) => a + s.costUsd, 0);
      report.coldBatchedLlm[task.id] = {
        id: task.id,
        split: task.split,
        runs: samples.length,
        passed: passed.length,
        passRate: round(passed.length / samples.length, 4),
        wallMs: summarize(passed.map((s) => s.totalWallMs), 1),
        llmTimeMs: summarize(passed.map((s) => s.llmTimeMs), 1),
        browserTimeMs: summarize(passed.map((s) => s.browserTimeMs), 1),
        modelCallsP50: summarize(passed.map((s) => s.modelCalls), 1).p50,
        tokensInP50: summarize(passed.map((s) => s.tokens.input), 0).p50,
        tokensOutP50: summarize(passed.map((s) => s.tokens.output), 0).p50,
        costPerSuccessfulTaskUsd: passed.length ? round(totalCost / passed.length, 7) : null,
        throughputTasksPerSec: throughputTasksPerSec(passed.length, totalWallMs),
        samples,
      };
    }

    // -----------------------------------------------------------------------
    // 2. Compile-Once (Real LLM) -> Verified Parameterized Replay (N=20 each)
    // -----------------------------------------------------------------------
    const engine = createWorkflowEngine({ experimental: true, request: wsReq });
    const replayParamSets = {
      dev_todomvc_local: (i) => ({ first: `Call vendor #${i}`, second: `Ship report #${i}` }),
      dev_invoice_form: (i) => ({
        query: `INV-${2000 + i}`,
        owner: ["alice", "bob", "carol"][i % 3],
        active: true,
      }),
      heldout_checkout: (i) => ({
        name: `User ${i}`,
        email: `user${i}@example.com`,
        shipping: ["standard", "express", "overnight"][i % 3],
        coupon: "SAVE20",
      }),
    };

    for (const task of targetTasks) {
      const url = `${fixtures.baseUrl}${task.urlPath}`;
      await task.reset(env.page, url);
      const compileSid = `compile-${task.id}`;
      const compileRun = await runAdaptiveTask({ experimental: true,
        request: wsReq,
        workflowEngine: engine,
        callLlm: callOpenRouter,
        tabId,
        sessionId: compileSid,
        workflowId: task.id,
        instruction: task.instruction,
        params: task.params,
        compileOnSuccess: true,
        fastPath: true,
      });
      const compileVerdict = await task.verify(env.page, task.params);
      await wsReq("POST", "/api/sessions", { sessionId: compileSid, action: "stop" }).catch(() => {});

      const replays = [];
      const N = 15;
      const compiledOk = compileRun.ok && compileVerdict.pass && !!engine.get(task.id);
      if (compiledOk) {
        for (let i = 0; i < N; i++) {
          const p = replayParamSets[task.id](i);
          await task.reset(env.page, url);
          const rsid = `replay-${task.id}-${i}`;
          const r = await runAdaptiveTask({ experimental: true,
            request: wsReq,
            workflowEngine: engine,
            callLlm: callOpenRouter,
            tabId,
            sessionId: rsid,
            workflowId: task.id,
            instruction: task.instruction,
            params: p,
            fastPath: true,
          });
          const v = await task.verify(env.page, p);
          await wsReq("POST", "/api/sessions", { sessionId: rsid, action: "stop" }).catch(() => {});
          replays.push({
            i,
            pass: r.ok && v.pass,
            tier: r.tier,
            modelCalls: r.modelCalls,
            costUsd: r.costUsd,
            totalWallMs: round(r.totalWallMs, 2),
          });
        }
      }

      const passedReplays = replays.filter((r) => r.pass);
      const replayWallMs = replays.reduce((a, r) => a + r.totalWallMs, 0);
      const totalAmortizedCost = compileRun.costUsd + replays.reduce((a, r) => a + r.costUsd, 0);
      const totalPassed = (compileVerdict.pass ? 1 : 0) + passedReplays.length;

      report.compiledWorkflowReplay[task.id] = {
        id: task.id,
        split: task.split,
        compile: {
          pass: compileRun.ok && compileVerdict.pass,
          compiled: !!engine.get(task.id),
          wallMs: round(compileRun.totalWallMs, 1),
          modelCalls: compileRun.modelCalls,
          costUsd: round(compileRun.costUsd, 7),
        },
        replays: {
          runs: replays.length,
          passed: passedReplays.length,
          zeroLlmHits: passedReplays.filter((r) => r.tier === "workflow_replay" && r.modelCalls === 0).length,
          wallMs: summarize(passedReplays.map((r) => r.totalWallMs)),
          throughputTasksPerSec: throughputTasksPerSec(passedReplays.length, replayWallMs),
          amortizedCostPerTaskOver1PlusNUsd: totalPassed ? round(totalAmortizedCost / totalPassed, 8) : null,
          amortizedCostPerTaskOver1000Usd: compileVerdict.pass ? round(compileRun.costUsd / 1000, 9) : null,
        },
      };
    }

    // -----------------------------------------------------------------------
    // 3. Drift Self-Healing Proof on dev_invoice_form
    // -----------------------------------------------------------------------
    const invoiceTask = targetTasks[1];
    const invUrl = `${fixtures.baseUrl}${invoiceTask.urlPath}`;
    const originalTpl = engine.get("dev_invoice_form");
    if (originalTpl) {
      // Corrupt click selector to simulate site DOM drift
      const brokenTpl = {
        ...originalTpl,
        actions: originalTpl.actions.map((a) =>
          a.type === "click" ? { ...a, target: { selector: "#broken-submit-btn-v1" } } : a,
        ),
      };
      engine.register(brokenTpl);
      await invoiceTask.reset(env.page, invUrl);

      const healSid = "drift-heal";
      const healRes = await runAdaptiveTask({ experimental: true,
        request: wsReq,
        workflowEngine: engine,
        callLlm: callOpenRouter,
        tabId,
        sessionId: healSid,
        workflowId: "dev_invoice_form",
        instruction: invoiceTask.instruction,
        params: invoiceTask.params,
        compileOnSuccess: true,
        fastPath: true,
      });
      const healVerdict = await invoiceTask.verify(env.page, invoiceTask.params);
      await wsReq("POST", "/api/sessions", { sessionId: healSid, action: "stop" }).catch(() => {});

      // Verify next run hits the self-healed workflow at 0 LLM calls!
      const nextParams = { query: "HEALED-99", owner: "carol", active: true };
      await invoiceTask.reset(env.page, invUrl);
      const afterSid = "drift-after";
      const afterRes = await runAdaptiveTask({ experimental: true,
        request: wsReq,
        workflowEngine: engine,
        callLlm: callOpenRouter,
        tabId,
        sessionId: afterSid,
        workflowId: "dev_invoice_form",
        instruction: invoiceTask.instruction,
        params: nextParams,
        fastPath: true,
      });
      const afterVerdict = await invoiceTask.verify(env.page, nextParams);
      await wsReq("POST", "/api/sessions", { sessionId: afterSid, action: "stop" }).catch(() => {});

      report.driftSelfHealing = {
        healedTier: healRes.tier,
        fallbackReason: healRes.fallbackReason,
        healedPass: healRes.ok && healVerdict.pass,
        healedVersion: healRes.compiledWorkflowVersion,
        healedWallMs: round(healRes.totalWallMs, 1),
        postHealTier: afterRes.tier,
        postHealPass: afterRes.ok && afterVerdict.pass,
        postHealModelCalls: afterRes.modelCalls,
        postHealCostUsd: afterRes.costUsd,
        postHealWallMs: round(afterRes.totalWallMs, 2),
      };
    }

    // -----------------------------------------------------------------------
    // 4. Parallel 4-Tab Compiled Workflow Wave (100 parameterized invoices, 0ms delay)
    // -----------------------------------------------------------------------
    const fastInvUrl = `${fixtures.baseUrl}${invoiceTask.fastUrlPath}`;
    if (engine.get("dev_invoice_form")) {
      await env.page.goto(fastInvUrl, { waitUntil: "load" });
      const created = await Promise.all([1, 2, 3].map(() => wsReq("POST", "/api/tabs/create", { url: fastInvUrl })));
      const tabIds = [tabId, ...created.map((c) => c.tabId)];
      let pages = [];
      const until = Date.now() + 10000;
      while (Date.now() < until) {
        pages = env.context.pages().filter((p) => p.url().startsWith(fixtures.baseUrl));
        if (pages.length >= 4) {
          const ready = await Promise.all(pages.map((p) => p.evaluate(() => document.readyState === "complete").catch(() => false)));
          if (ready.every(Boolean)) break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      for (let i = 0; i < pages.length; i++) await pages[i].evaluate((m) => (window.__w = m), `pw-${i}`);
      const workers = [];
      for (const tid of tabIds) {
        const ev = await wsReq("POST", "/api/evaluate", { tabId: tid, expression: "window.__w" });
        const idx = pages.findIndex((_, i) => `pw-${i}` === ev.value);
        if (idx >= 0) workers.push({ tabId: tid, page: pages[idx], sessionId: `wf-par-${idx}` });
      }

      const items = Array.from({ length: 100 }, (_, i) => ({
        params: { query: `WAVE-${3000 + i}`, owner: ["alice", "bob", "carol"][i % 3], active: true },
      }));

      // Run in waves of 4 and independently verify EVERY wave via Playwright!
      let verifiedPassed = 0;
      const waveLatencies = [];
      for (let off = 0; off < items.length; off += 4) {
        const slice = items.slice(off, off + 4);
        const t0 = performance.now();
        const res = await engine.replayBatch("dev_invoice_form", slice, { workers, fastPath: true, observe: "none" });
        waveLatencies.push(performance.now() - t0);
        const verdicts = await Promise.all(
          slice.map((item, j) => invoiceTask.verify(workers[j].page, item.params, { tabIsolated: true })),
        );
        verifiedPassed += verdicts.filter((v, j) => v.pass && res.results[j]?.ok).length;
      }
      const totalWaveWallMs = waveLatencies.reduce((a, b) => a + b, 0);
      const compileCost = report.compiledWorkflowReplay.dev_invoice_form?.compile?.costUsd || 0;

      for (const w of workers) {
        await wsReq("POST", "/api/sessions", { sessionId: w.sessionId, action: "stop" }).catch(() => {});
        if (w.page !== env.page) await wsReq("POST", "/api/tabs/close", { tabId: w.tabId }).catch(() => {});
      }

      report.parallelWorkflowWave = {
        workflowId: "dev_invoice_form",
        concurrency: 4,
        totalItems: items.length,
        verifiedPassed,
        passRate: round(verifiedPassed / items.length, 4),
        totalWallMs: round(totalWaveWallMs, 2),
        waveLatencyMs: summarize(waveLatencies),
        throughputTasksPerSec: throughputTasksPerSec(verifiedPassed, totalWaveWallMs),
        amortizedCostPerTaskOver101Usd: verifiedPassed ? round(compileCost / (1 + verifiedPassed), 8) : null,
        amortizedCostPerTaskOver1000Usd: round(compileCost / 1000, 9),
      };
    }

    await mkdir(RESULTS_DIR, { recursive: true });
    const outPath = resolve(RESULTS_DIR, "opt5-6-e2e-moonshot.json");
    await writeFile(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    wsReq.close();
    await env.close();
    await fixtures.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
