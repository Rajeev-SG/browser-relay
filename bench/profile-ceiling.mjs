#!/usr/bin/env node
// Stage-by-stage latency profiler & physical/theoretical ceiling model for Browser Relay.

import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer } from "./lib/env.mjs";
import { summarize, round } from "./lib/stats.mjs";
import { DEV_TASKS } from "./lib/tasks.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = resolve(__dirname, "results");

async function main() {
  const gitRef = process.argv[2] || "74d0e512";
  const runs = Number(process.argv[3] || 7);
  const fixtures = await startFixtureServer();
  const sota = JSON.parse(await readFile(resolve(__dirname, "sota-microbench.json"), "utf8"));

  const env = await setupBenchEnv({
    gitRef,
    rttMs: 0,
    startUrl: `${fixtures.baseUrl}/invoice-form.html?delay=120`,
  });

  try {
    const tab = await env.waitForTab((t) => t.url.includes("invoice-form.html"));
    const tabId = tab.id;
    const sessionId = "ceiling-profile";

    const stages = {
      httpPingDebugMs: [],
      extensionCapabilitiesHopMs: [],
      singleEvalNoopMs: [],
      observeFullMs: [],
      observeDiffMs: [],
      observeBackgroundTabMs: [],
      actionClickOnlyNoObserveMs: [],
      actionBatch5With120msWaitAndObserveMs: [],
      actionBatch5ZeroDelayNoObserveMs: [],
      actionBatch5ZeroDelayWithObserveMs: [],
      playwrightDirectZeroDelayMs: [],
      playwrightDirect120msMs: [],
      pageLoadLocalMs: [],
    };

    // 1. Pure HTTP relay loopback (no extension hop)
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("GET", "/api/debug");
      stages.httpPingDebugMs.push(performance.now() - t0);
    }

    // 2. HTTP -> Relay WS -> Extension -> WS -> HTTP (no CDP, pure extension hop)
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("GET", "/api/capabilities");
      stages.extensionCapabilitiesHopMs.push(performance.now() - t0);
    }

    // 3. Single trivial CDP Runtime.evaluate("1") via /api/evaluate
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("POST", "/api/evaluate", { tabId, sessionId, expression: "1" });
      stages.singleEvalNoopMs.push(performance.now() - t0);
    }

    // 4. Page load time (local fixture)
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=120`, { waitUntil: "domcontentloaded" });
      stages.pageLoadLocalMs.push(performance.now() - t0);
    }

    // 5. Observe full & diff (foreground)
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("POST", "/api/observe", { tabId, sessionId, diff: false });
      stages.observeFullMs.push(performance.now() - t0);
      const t1 = performance.now();
      await env.request("POST", "/api/observe", { tabId, sessionId, diff: true });
      stages.observeDiffMs.push(performance.now() - t1);
    }

    // 6. Action click only (observe: none)
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [{ type: "click", target: { selector: "#add" } }],
        observe: "none",
      });
      stages.actionClickOnlyNoObserveMs.push(performance.now() - t0);
    }

    // 7. 5-action invoice batch (120ms page delay vs 0ms page delay, with & without observe)
    for (let i = 0; i < runs; i++) {
      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=120`, { waitUntil: "domcontentloaded" });
      const t0 = performance.now();
      await env.request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: { selector: "#query" }, text: "invoice" },
          { type: "select", target: { selector: "#owner" }, value: "alice" },
          { type: "check", target: { selector: "#active" }, checked: true },
          { type: "click", target: { selector: "#submit-btn" } },
          { type: "wait", target: { selector: "#status[data-ready]" } },
        ],
        observe: "snapshot",
      });
      stages.actionBatch5With120msWaitAndObserveMs.push(performance.now() - t0);

      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=0`, { waitUntil: "domcontentloaded" });
      const t1 = performance.now();
      await env.request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: { selector: "#query" }, text: "invoice" },
          { type: "select", target: { selector: "#owner" }, value: "alice" },
          { type: "check", target: { selector: "#active" }, checked: true },
          { type: "click", target: { selector: "#submit-btn" } },
          { type: "wait", target: { selector: "#status[data-ready]" } },
        ],
        observe: "none",
      });
      stages.actionBatch5ZeroDelayNoObserveMs.push(performance.now() - t1);

      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=0`, { waitUntil: "domcontentloaded" });
      const t2 = performance.now();
      await env.request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: { selector: "#query" }, text: "invoice" },
          { type: "select", target: { selector: "#owner" }, value: "alice" },
          { type: "check", target: { selector: "#active" }, checked: true },
          { type: "click", target: { selector: "#submit-btn" } },
          { type: "wait", target: { selector: "#status[data-ready]" } },
        ],
        observe: "snapshot",
      });
      stages.actionBatch5ZeroDelayWithObserveMs.push(performance.now() - t2);

      // Direct Playwright reference (0ms and 120ms)
      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=0`, { waitUntil: "domcontentloaded" });
      const tp0 = performance.now();
      await DEV_TASKS[0].playwrightDirectRun(env.page);
      stages.playwrightDirectZeroDelayMs.push(performance.now() - tp0);

      await env.page.goto(`${fixtures.baseUrl}/invoice-form.html?delay=120`, { waitUntil: "domcontentloaded" });
      const tp1 = performance.now();
      await DEV_TASKS[0].playwrightDirectRun(env.page);
      stages.playwrightDirect120msMs.push(performance.now() - tp1);
    }

    // 8. Background tab observe latency (measures the 100ms awaitPaint rAF throttle!)
    const fgPage = await env.context.newPage();
    await fgPage.goto("about:blank");
    await fgPage.bringToFront();
    await new Promise((r) => setTimeout(r, 150));
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await env.request("POST", "/api/observe", { tabId, sessionId, diff: true });
      stages.observeBackgroundTabMs.push(performance.now() - t0);
    }
    await fgPage.close();

    const summary = Object.fromEntries(
      Object.entries(stages).map(([k, vals]) => [k, summarize(vals)]),
    );

    // Physical & theoretical lower bounds per stage
    const theoreticalCeilings = {
      llmDecisionRoundTrip: {
        measuredBaselineMs: 3800, // 4-5 LLM turns x ~800-950ms on GLM 5.3 Flash
        theoreticalFloorColdSingleTurnMs: 450, // 1 fast LLM call (TTFT ~250ms + 50 out tokens)
        theoreticalFloorWarmWorkflowReuseMs: 0, // Deterministic compiled workflow replay: 0 LLM calls, $0
        recoverableFactor: "∞ (0 ms / $0 on repeated workflows; 4-8x on cold batched planning)",
      },
      transportHttpWsHops: {
        measuredLocalHopMs: summary.httpPingDebugMs.p50,
        measuredExtensionHopMs: summary.extensionCapabilitiesHopMs.p50,
        theoreticalLocalFloorMs: 0.3, // single persistent WS frame loopback
        theoreticalRemoteFloorFormula: "1 × RTT (single batched/workflow RPC instead of N×RTT)",
        rtt20msFloorMs: 20,
        rtt80msFloorMs: 80,
      },
      extensionMessagingAndCdp: {
        measuredSingleEvalMs: summary.singleEvalNoopMs.p50,
        measured5ActionBatchZeroDelayNoObsMs: summary.actionBatch5ZeroDelayNoObserveMs.p50,
        theoreticalFusedEvalFloorMs: round(summary.singleEvalNoopMs.p50 * 1.2, 2), // 1 fused in-page execution
        recoverableMsPer5ActionBatch: round(
          summary.actionBatch5ZeroDelayNoObserveMs.p50 - summary.singleEvalNoopMs.p50 * 1.2,
          2,
        ),
      },
      observationAndPaintStall: {
        measuredForegroundObserveMs: summary.observeFullMs.p50,
        measuredBackgroundObserveMs: summary.observeBackgroundTabMs.p50,
        theoreticalSkipOrFastObserveMs: 5, // skip awaitPaint when clean, cache setAutoAttach, avoid DOMSnapshot
        recoverableForegroundMs: round(summary.observeFullMs.p50 - 5, 2),
        recoverableBackgroundMs: round(summary.observeBackgroundTabMs.p50 - 5, 2),
      },
      waitPollingOvershoot: {
        measured120msBatchMs: summary.actionBatch5With120msWaitAndObserveMs.p50,
        measuredZeroDelayBatchMs: summary.actionBatch5ZeroDelayWithObserveMs.p50,
        observedOvershootOver120ms: round(
          summary.actionBatch5With120msWaitAndObserveMs.p50 -
            summary.actionBatch5ZeroDelayWithObserveMs.p50 -
            120,
          2,
        ),
        theoreticalMutationObserverOverheadMs: 1, // <1ms wakeup on DOM mutation
      },
      parallelThroughputFloor: {
        singleTabBaselineLlmTasksPerSec: 0.23, // 1 / 4.3s from microbench
        singleTabDeterministicTargetMs: 10, // zero-delay local fixture fused workflow
        parallel16TabTheoreticalTasksPerSec: 1600, // 16 tabs / 0.010s (bounded by Chrome renderer CPU)
      },
    };

    const result = {
      measuredAt: new Date().toISOString(),
      gitRef,
      sha: env.sha,
      chromeVersion: env.chromeVersion,
      nodeVersion: env.nodeVersion,
      runs,
      stageSummary: summary,
      theoreticalCeilings,
      sotaReference: sota,
    };

    await mkdir(RESULTS_DIR, { recursive: true });
    const outPath = resolve(RESULTS_DIR, `ceiling-profile-${env.sha}.json`);
    await writeFile(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
    console.log(JSON.stringify({ outPath, stageSummary: summary, theoreticalCeilings }, null, 2));
  } finally {
    await env.close();
    await fixtures.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
