#!/usr/bin/env node
// Reproducible benchmark runner for Browser Relay A vs B and optimization commits.
// Strictly isolated: ephemeral ports (never 18795-18798), temp Chromium profile, local fixtures.

import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer } from "./lib/env.mjs";
import { DEV_TASKS, HELDOUT_TASKS } from "./lib/tasks.mjs";
import { summarize, throughputTasksPerSec, round } from "./lib/stats.mjs";
import { callOpenRouter, PINNED_MODEL, PRICE_PER_MTOK, getOpenRouterKey } from "./lib/llm.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = resolve(__dirname, "results");

function parseArgs(argv) {
  const opts = {
    builds: ["A_v1.5.4:973434bc6b", "B_rajeev_main:74d0e512"],
    split: "all", // dev | heldout | all
    rtts: [0, 20, 80],
    runs: 7,
    modes: ["protocol", "parallel"], // protocol | parallel | llm | all
    llmRuns: 3,
    concurrency: [1, 4, 8, 12],
    parallelCount: 12,
    includeLive: false,
    out: "baseline.json",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--builds") opts.builds = argv[++i].split(",").filter(Boolean);
    else if (a === "--split") opts.split = argv[++i];
    else if (a === "--rtts") opts.rtts = argv[++i].split(",").map(Number);
    else if (a === "--runs") opts.runs = Number(argv[++i]);
    else if (a === "--modes") opts.modes = argv[++i].split(",").filter(Boolean);
    else if (a === "--llm-runs") opts.llmRuns = Number(argv[++i]);
    else if (a === "--concurrency") opts.concurrency = argv[++i].split(",").map(Number);
    else if (a === "--parallel-count") opts.parallelCount = Number(argv[++i]);
    else if (a === "--include-live") opts.includeLive = true;
    else if (a === "--out") opts.out = argv[++i];
  }
  if (opts.modes.includes("all")) opts.modes = ["protocol", "parallel", "llm"];
  return opts;
}

function selectTasks(split) {
  if (split === "dev") return DEV_TASKS;
  if (split === "heldout") return HELDOUT_TASKS;
  return [...DEV_TASKS, ...HELDOUT_TASKS];
}

function wrapTimedRequest(rawRequest) {
  const commandLatenciesMs = [];
  let httpCalls = 0;
  let responseBytes = 0;
  let snapshotBytes = 0;
  const request = async (method, path, body, options) => {
    httpCalls++;
    const t0 = performance.now();
    const res = await rawRequest(method, path, body, options);
    commandLatenciesMs.push(performance.now() - t0);
    responseBytes += Buffer.byteLength(JSON.stringify(res));
    snapshotBytes += Buffer.byteLength(res?.snapshot || res?.task?.observation?.snapshot || "");
    return res;
  };
  return {
    request,
    metrics: () => ({
      httpCalls,
      responseBytes,
      snapshotBytes,
      commandLatenciesMs,
    }),
  };
}

async function runProtocolSuite({ gitRef, label, tasks, rttMs, runs, fixtureBaseUrl }) {
  const env = await setupBenchEnv({
    gitRef,
    rttMs,
    startUrl: `${fixtureBaseUrl}${tasks[0].urlPath}`,
  });
  const memStart = env.sampleMemory();
  const taskResults = {};

  try {
    const tabInfo = await env.waitForTab((t) => t.url.startsWith(fixtureBaseUrl));
    const tabId = tabInfo.id;

    for (const task of tasks) {
      const url = `${fixtureBaseUrl}${task.urlPath}`;
      const variants = [
        ...(task.legacyRun ? ["legacy"] : []),
        "actions",
        ...(rttMs === 0 ? ["playwright-direct"] : []),
      ];
      const byVariant = Object.fromEntries(variants.map((v) => [v, []]));

      // Run 1 cold iteration (first fresh load on this task) + `runs` warm iterations
      const totalReps = runs + 1;
      for (let rep = 0; rep < totalReps; rep++) {
        const isCold = rep === 0;
        const offset = rep % variants.length;
        const order = [...variants.slice(offset), ...variants.slice(0, offset)];

        for (const variant of order) {
          await task.reset(env.page, url);
          // Ensure tab stays attached & clean session
          const sessionId = `proto-${task.id}-${variant}-${rep}`;
          const beforeDbg = await env.request("GET", "/api/debug");
          const timed = wrapTimedRequest(env.request);

          let errMsg = null;
          const t0 = performance.now();
          try {
            if (variant === "legacy") {
              await task.legacyRun({ request: timed.request, tabId, params: task.params });
            } else if (variant === "actions") {
              await task.actionsRun({ request: timed.request, tabId, sessionId, params: task.params });
            } else if (variant === "playwright-direct") {
              await task.playwrightDirectRun(env.page, task.params);
            }
          } catch (err) {
            errMsg = err?.message || String(err);
          }
          const elapsedMs = performance.now() - t0;
          const afterDbg = await env.request("GET", "/api/debug");
          // Independent verification via Playwright page state (NEVER agent/relay claim)
          const verdict = await task.verify(env.page, task.params);
          const pass = !errMsg && verdict.pass === true;
          const m = timed.metrics();

          // Release session claim so next variant can use tab cleanly
          if (variant === "actions") {
            await env.request("POST", "/api/sessions", { sessionId, action: "stop" }).catch(() => {});
          }

          byVariant[variant].push({
            rep,
            cold: isCold,
            pass,
            error: errMsg,
            ...(pass ? {} : { observed: verdict.observed }),
            elapsedMs: round(elapsedMs, 2),
            httpCalls: variant === "playwright-direct" ? 0 : m.httpCalls,
            extensionRoundTrips:
              variant === "playwright-direct" ? 0 : Math.max(0, afterDbg.commandsSent - beforeDbg.commandsSent - 1),
            responseBytes: variant === "playwright-direct" ? 0 : m.responseBytes,
            snapshotBytes: variant === "playwright-direct" ? 0 : m.snapshotBytes,
            commandLatenciesMs: m.commandLatenciesMs.map((v) => round(v, 2)),
          });
        }
      }

      taskResults[task.id] = {
        id: task.id,
        split: task.split,
        title: task.title,
        variants: Object.fromEntries(
          variants.map((variant) => {
            const all = byVariant[variant];
            const coldSample = all.find((s) => s.cold);
            const warmSamples = all.filter((s) => !s.cold);
            const warmPassed = warmSamples.filter((s) => s.pass);
            const totalWarmWallMs = warmSamples.reduce((a, s) => a + s.elapsedMs, 0);
            const allCmdLat = warmPassed.flatMap((s) => s.commandLatenciesMs);
            return [
              variant,
              {
                cold: coldSample
                  ? { pass: coldSample.pass, elapsedMs: coldSample.elapsedMs, error: coldSample.error }
                  : null,
                warmRuns: warmSamples.length,
                warmPassed: warmPassed.length,
                passRate: round(warmPassed.length / Math.max(1, warmSamples.length), 4),
                latencyMs: summarize(warmPassed.map((s) => s.elapsedMs)),
                perCommandMs: summarize(allCmdLat),
                httpCallsP50: summarize(warmPassed.map((s) => s.httpCalls)).p50,
                extensionRoundTripsP50: summarize(warmPassed.map((s) => s.extensionRoundTrips)).p50,
                responseBytesP50: summarize(warmPassed.map((s) => s.responseBytes)).p50,
                snapshotBytesP50: summarize(warmPassed.map((s) => s.snapshotBytes)).p50,
                throughputTasksPerSec: throughputTasksPerSec(warmPassed.length, totalWarmWallMs),
                samples: all,
              },
            ];
          }),
        ),
      };
    }

    const memEnd = env.sampleMemory();
    return {
      label,
      gitRef,
      sha: env.sha,
      packageVersion: env.packageVersion,
      chromeVersion: env.chromeVersion,
      nodeVersion: env.nodeVersion,
      rttMs,
      memory: { start: memStart, end: memEnd },
      tasks: taskResults,
    };
  } finally {
    await env.close();
  }
}

async function runParallelSuite({ gitRef, label, concurrencyList, taskCount, rttMs, fixtureBaseUrl }) {
  const invoiceTask = DEV_TASKS[0];
  const fastUrl = `${fixtureBaseUrl}${invoiceTask.fastUrlPath}`;
  const env = await setupBenchEnv({ gitRef, rttMs, startUrl: fastUrl });
  const results = {};

  try {
    for (const concurrency of concurrencyList) {
      // Open `concurrency` isolated tabs via Browser Relay's own tab-create API
      // (guarantees attachment on both v1.5.4 and rajeev/main without racing onUpdated).
      await env.page.goto(fastUrl, { waitUntil: "load" });
      const firstTab = await env.waitForTab((t) => t.url.startsWith(fixtureBaseUrl));
      const createdTabIds = [firstTab.id];
      for (let i = 1; i < concurrency; i++) {
        const created = await env.request("POST", "/api/tabs/create", { url: fastUrl });
        createdTabIds.push(created.tabId);
      }

      // Wait until all created pages finish loading in Playwright context
      const waitUntil = Date.now() + 15000;
      let fixturePages = [];
      while (Date.now() < waitUntil) {
        fixturePages = env.context.pages().filter((p) => p.url().startsWith(fixtureBaseUrl));
        if (fixturePages.length >= concurrency) {
          const ready = await Promise.all(
            fixturePages.map((p) => p.evaluate(() => document.readyState === "complete").catch(() => false)),
          );
          if (ready.every(Boolean)) break;
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      if (fixturePages.length < concurrency) {
        throw new Error(`Only ${fixturePages.length}/${concurrency} Playwright pages loaded`);
      }

      // Stamp a unique marker on each Playwright page and match each relay tabId to its exact page
      for (let i = 0; i < fixturePages.length; i++) {
        const marker = `worker-${concurrency}-${i}`;
        await fixturePages[i].evaluate((m) => {
          window.__workerId = m;
        }, marker);
      }

      const tabWorkers = [];
      for (const tabId of createdTabIds) {
        const res = await env.request("POST", "/api/evaluate", {
          tabId,
          expression: "window.__workerId",
        });
        const idx = fixturePages.findIndex((_, i) => `worker-${concurrency}-${i}` === res.value);
        if (idx >= 0) {
          tabWorkers.push({
            tabId,
            page: fixturePages[idx],
            sessionId: `par-s-${concurrency}-${idx}`,
          });
        }
      }
      if (tabWorkers.length < concurrency) {
        throw new Error(`Matched only ${tabWorkers.length}/${concurrency} worker tabs`);
      }

      // Build `taskCount` uniquely parameterized tasks to prove tab isolation (no cross-tab bleed)
      const owners = ["alice", "bob", "carol"];
      const jobs = Array.from({ length: taskCount }, (_, idx) => ({
        idx,
        params: {
          query: `INV-${1000 + idx}`,
          owner: owners[idx % owners.length],
          active: idx % 2 === 0,
        },
      }));

      let cursor = 0;
      const perTask = [];
      const memBefore = env.sampleMemory();
      const wallStart = performance.now();

      await Promise.all(
        tabWorkers.map(async (worker) => {
          while (true) {
            const myIdx = cursor++;
            if (myIdx >= jobs.length) break;
            const job = jobs[myIdx];
            const t0 = performance.now();
            let errMsg = null;
            try {
              await env.request("POST", "/api/actions", {
                tabId: worker.tabId,
                sessionId: worker.sessionId,
                actions: [
                  { type: "fill", target: { selector: "#query" }, text: job.params.query },
                  { type: "select", target: { selector: "#owner" }, value: job.params.owner },
                  { type: "check", target: { selector: "#active" }, checked: job.params.active },
                  { type: "click", target: { selector: "#submit-btn" } },
                  { type: "wait", target: { selector: "#status[data-ready]" } },
                ],
                observe: "snapshot",
              });
            } catch (err) {
              errMsg = err?.message || String(err);
            }
            const elapsedMs = performance.now() - t0;
            // Independent Playwright verification on the exact worker's page (tab-isolated sessionStorage + DOM)
            const verdict = await invoiceTask.verify(worker.page, job.params, { tabIsolated: true });
            perTask.push({
              idx: job.idx,
              tabId: worker.tabId,
              pass: !errMsg && verdict.pass,
              error: errMsg,
              elapsedMs: round(elapsedMs, 2),
            });
          }
        }),
      );

      const totalWallMs = performance.now() - wallStart;
      const memAfter = env.sampleMemory();
      const passed = perTask.filter((r) => r.pass);

      // Stop sessions and close extra tabs
      for (const w of tabWorkers) {
        await env.request("POST", "/api/sessions", { sessionId: w.sessionId, action: "stop" }).catch(() => {});
      }
      for (const w of tabWorkers) {
        if (w.page !== env.page) await env.request("POST", "/api/tabs/close", { tabId: w.tabId }).catch(() => {});
      }

      results[`c${concurrency}`] = {
        concurrency,
        taskCount,
        passed: passed.length,
        passRate: round(passed.length / taskCount, 4),
        totalWallMs: round(totalWallMs, 2),
        throughputTasksPerSec: throughputTasksPerSec(passed.length, totalWallMs),
        perTaskLatencyMs: summarize(passed.map((r) => r.elapsedMs)),
        memoryBefore: memBefore,
        memoryAfter: memAfter,
      };
    }

    return {
      label,
      gitRef,
      sha: env.sha,
      rttMs,
      fixture: invoiceTask.fastUrlPath,
      concurrencyResults: results,
    };
  } finally {
    await env.close();
  }
}

async function runLlmBaselineSuite({ gitRef, label, tasks, runs, rttMs, fixtureBaseUrl }) {
  if (!getOpenRouterKey()) {
    return { skipped: true, reason: "OPENROUTER_API_KEY not found" };
  }
  const env = await setupBenchEnv({
    gitRef,
    rttMs,
    startUrl: `${fixtureBaseUrl}${tasks[0].urlPath}`,
  });
  try {
    const tabInfo = await env.waitForTab((t) => t.url.startsWith(fixtureBaseUrl));
    const tabId = tabInfo.id;
    const out = {};

    const SYSTEM_PROMPT = [
      "You control a Chrome tab via Browser Relay JSON commands. One action per turn.",
      "Reply with STRICT JSON only:",
      '- {"action":{"type":"fill","selector":"#id","text":"...","submit":false}}',
      '- {"action":{"type":"select","selector":"#id","value":"..."}}',
      '- {"action":{"type":"check","selector":"#id","checked":true}}',
      '- {"action":{"type":"click","selector":"#id"}}',
      '- {"action":{"type":"click","ref":"e..."}}',
      '- {"action":{"type":"wait","selector":"#id[data-ready]"}}',
      '- {"done":true} once the observed page state satisfies EVERY requirement of the task.',
      "Do not invent selectors that are not in the observation. Observe before finishing.",
    ].join("\n");

    for (const task of tasks) {
      const url = `${fixtureBaseUrl}${task.urlPath}`;
      const samples = [];
      for (let rep = 0; rep < runs; rep++) {
        await task.reset(env.page, url);
        const sessionId = `llm-base-${task.id}-${rep}`;
        const obs0 = await env.request("POST", "/api/observe", { tabId, sessionId, diff: false });
        const messages = [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `Task: ${task.instruction}\n\nCurrent URL: ${obs0.url}\nAccessibility snapshot:\n${obs0.snapshot}`,
          },
        ];

        const tokens = { input: 0, output: 0, cached: 0 };
        let costUsd = 0;
        let modelCalls = 0;
        let llmTimeMs = 0;
        let browserTimeMs = 0;
        let errMsg = null;
        const tStart = performance.now();

        for (let step = 0; step < 12; step++) {
          let llmRes;
          try {
            llmRes = await callOpenRouter(messages);
          } catch (err) {
            errMsg = err.message;
            break;
          }
          modelCalls++;
          llmTimeMs += llmRes.latencyMs;
          tokens.input += llmRes.tokens.input;
          tokens.output += llmRes.tokens.output;
          tokens.cached += llmRes.tokens.cached;
          costUsd += llmRes.costUsd;

          let parsed;
          try {
            parsed = JSON.parse(llmRes.content);
          } catch {
            messages.push({ role: "assistant", content: llmRes.content });
            messages.push({ role: "user", content: "Invalid JSON. Reply with strict JSON only." });
            continue;
          }
          messages.push({ role: "assistant", content: llmRes.content });
          if (parsed.done) break;

          const act = parsed.action;
          if (!act || !act.type) {
            messages.push({ role: "user", content: 'Missing "action" object or "done":true.' });
            continue;
          }

          const relayAction = {
            type: act.type,
            ...(act.ref ? { target: { ref: act.ref } } : act.selector ? { target: { selector: act.selector } } : {}),
            ...(act.text !== undefined ? { text: act.text } : {}),
            ...(act.submit !== undefined ? { submit: !!act.submit } : {}),
            ...(act.value !== undefined ? { value: act.value } : {}),
            ...(act.checked !== undefined ? { checked: !!act.checked } : {}),
            ...(act.key !== undefined ? { key: act.key } : {}),
            ...(act.timeoutMs !== undefined ? { timeoutMs: act.timeoutMs } : {}),
          };

          const tb0 = performance.now();
          let stepResultText;
          try {
            const res = await env.request("POST", "/api/actions", {
              tabId,
              sessionId,
              actions: [relayAction],
              observe: "snapshot",
              diff: false,
            });
            const snap = res.task?.observation?.snapshot || "";
            stepResultText = `Action succeeded.\nURL: ${res.task?.observation?.url || ""}\nSnapshot:\n${snap}`;
          } catch (err) {
            stepResultText = `Action error (${err.code || "error"}): ${err.message}`;
          }
          browserTimeMs += performance.now() - tb0;
          messages.push({ role: "user", content: stepResultText });
        }

        const totalWallMs = performance.now() - tStart;
        const verdict = await task.verify(env.page, task.params);
        await env.request("POST", "/api/sessions", { sessionId, action: "stop" }).catch(() => {});

        samples.push({
          rep,
          pass: !errMsg && verdict.pass,
          error: errMsg,
          totalWallMs: round(totalWallMs, 1),
          llmTimeMs: round(llmTimeMs, 1),
          browserTimeMs: round(browserTimeMs, 1),
          modelCalls,
          tokens,
          costUsd: round(costUsd, 7),
        });
      }

      const passed = samples.filter((s) => s.pass);
      const totalWallMs = samples.reduce((a, s) => a + s.totalWallMs, 0);
      const totalCost = samples.reduce((a, s) => a + s.costUsd, 0);
      out[task.id] = {
        id: task.id,
        split: task.split,
        runs: samples.length,
        passed: passed.length,
        passRate: round(passed.length / Math.max(1, samples.length), 4),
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

    return {
      label,
      gitRef,
      sha: env.sha,
      model: PINNED_MODEL,
      pricingPerMTok: PRICE_PER_MTOK,
      rttMs,
      tasks: out,
    };
  } finally {
    await env.close();
  }
}

async function runLiveReadOnlyCheck(gitRef, label) {
  const url = "https://demo.playwright.dev/todomvc/";
  const env = await setupBenchEnv({ gitRef, rttMs: 0, startUrl: url });
  try {
    const tab = await env.waitForTab((t) => t.url.includes("demo.playwright.dev"));
    const t0 = performance.now();
    const obs = await env.request("POST", "/api/observe", {
      tabId: tab.id,
      sessionId: "live-readonly",
    });
    const elapsedMs = round(performance.now() - t0, 1);
    const pass = obs.ok === true && obs.url.includes("demo.playwright.dev") && obs.snapshot.includes("What needs to be done?");
    return { label, gitRef, sha: env.sha, url, readOnly: true, requests: 1, pass, elapsedMs, snapshotBytes: Buffer.byteLength(obs.snapshot || "") };
  } finally {
    await env.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tasks = selectTasks(opts.split);
  const fixtures = await startFixtureServer();
  const report = {
    measuredAt: new Date().toISOString(),
    command: `node bench/run-bench.mjs ${process.argv.slice(2).join(" ")}`.trim(),
    platform: `${process.platform}/${process.arch}`,
    nodeVersion: process.version,
    pinnedModel: PINNED_MODEL,
    options: opts,
    protocol: {},
    parallel: {},
    llm: {},
    liveReadOnly: [],
  };

  await mkdir(RESULTS_DIR, { recursive: true });
  const outPath = resolve(RESULTS_DIR, opts.out);
  const checkpoint = async () => {
    await writeFile(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  };

  try {
    for (const spec of opts.builds) {
      const [label, gitRef] = spec.includes(":") ? spec.split(":") : [spec, spec];
      if (opts.modes.includes("protocol")) {
        report.protocol[label] = {};
        for (const rttMs of opts.rtts) {
          console.error(`[bench] protocol build=${label} (${gitRef}) rtt=${rttMs}ms runs=${opts.runs} split=${opts.split}`);
          report.protocol[label][`rtt_${rttMs}ms`] = await runProtocolSuite({
            gitRef,
            label,
            tasks,
            rttMs,
            runs: opts.runs,
            fixtureBaseUrl: fixtures.baseUrl,
          });
          await checkpoint();
        }
      }
      if (opts.modes.includes("parallel")) {
        console.error(`[bench] parallel build=${label} (${gitRef}) concurrency=${opts.concurrency.join(",")} count=${opts.parallelCount}`);
        report.parallel[label] = await runParallelSuite({
          gitRef,
          label,
          concurrencyList: opts.concurrency,
          taskCount: opts.parallelCount,
          rttMs: 0,
          fixtureBaseUrl: fixtures.baseUrl,
        });
        await checkpoint();
      }
      if (opts.modes.includes("llm")) {
        console.error(`[bench] llm build=${label} (${gitRef}) runs=${opts.llmRuns}`);
        report.llm[label] = await runLlmBaselineSuite({
          gitRef,
          label,
          tasks: tasks.filter((t) => t.id === "dev_todomvc_local" || t.id === "dev_invoice_form" || t.id === "heldout_checkout"),
          runs: opts.llmRuns,
          rttMs: 0,
          fixtureBaseUrl: fixtures.baseUrl,
        });
        await checkpoint();
      }
      if (opts.includeLive) {
        console.error(`[bench] live-readonly build=${label} (${gitRef})`);
        report.liveReadOnly.push(await runLiveReadOnlyCheck(gitRef, label));
        await checkpoint();
      }
    }

    await checkpoint();
    console.log(JSON.stringify({ outPath, builds: opts.builds, modes: opts.modes }, null, 2));
  } finally {
    await fixtures.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
