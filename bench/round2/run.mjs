// node run.mjs           — the scored, interleaved schedule (resumes where it left off)
// node run.mjs practice <arm> <task>   — other sites only, to debug the harness
// Stops, rather than waits, when the load is above 15: start it again later.
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { startEnv, assertIsolated } from "../pilot/env.mjs";
import { runAgent } from "../pilot/agent.mjs";
import { startLead } from "./lead.mjs";
import { runPilot } from "./pilot.mjs";
import { PILOTS, spent } from "./or.mjs";
import { TASKS } from "./tasks.mjs";
import { PRACTICE } from "./practice.mjs";

const RESULTS = fileURLToPath(new URL("results/", import.meta.url));
mkdirSync(RESULTS, { recursive: true });
const [mode, armArg, taskArg] = process.argv.slice(2);
const practice = mode === "practice";
// "after-fix <task>": pilots only, one task, kept apart from the scored runs.
const afterFix = mode === "after-fix";
const file = `${RESULTS}${practice ? "practice" : afterFix ? "after-fix" : "runs"}.jsonl`;
const rows = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
const done = new Set(rows.map((r) => `${r.arm}|${r.task}|${r.run}`));

// Every round runs each task with each side in turn, starting with a different
// side each time, so a change at a site hits all of them.
const schedule = [];
if (practice) schedule.push({ arm: armArg, task: PRACTICE.find((t) => t.id === taskArg), run: rows.length + 1 });
else for (let run = 1; run <= 5; run++) for (const [t, task] of TASKS.entries()) {
  if (afterFix && task.id !== armArg) continue;
  const arms = [...(run <= 3 && !afterFix ? ["A"] : []), "G1", "G2", "G3"];
  for (let i = 0; i < arms.length; i++) schedule.push({ arm: arms[(i + run + t) % arms.length], task, run });
}

// A fresh browser context state per run: new tab, no cookies, no storage.
async function openTab(env, url) {
  await env.relay.context.clearCookies();
  const page = await env.relay.context.newPage();
  for (const old of env.relay.context.pages()) if (old !== page && !old.url().startsWith("chrome-extension")) await old.close();
  await page.goto(url, { waitUntil: "load", timeout: 60000 });
  await page.waitForTimeout(1500);
  const tab = await env.relay.tabFor(page.url());
  return { page, tabId: tab.tabId || tab.id };
}

const env = await startEnv();
try {
  for (const { arm, task, run } of schedule) {
    if (!practice && done.has(`${arm}|${task.id}|${run}`)) continue;
    const load = loadavg()[0];
    if (load > 15) { console.log(`PAUSED: load ${load.toFixed(1)} is above 15`); process.exitCode = 3; break; }
    assertIsolated(env.relay.env);
    const expected = await task.expected();
    let r, lead;
    try {
      const { page, tabId } = await openTab(env, task.url);
      if (arm === "A") {
        r = await runAgent({ relayEnv: env.relay.env, goal: `${task.request}\n\nRead only: stay on this site; do not sign in, subscribe, send feedback or submit anything that creates a record. End with the answer on the last line.`, title: await page.title(), url: page.url() });
      } else {
        lead = await startLead();
        r = await runPilot({ request: env.relay.request, tabId, sessionId: `${arm}_${task.id}_${run}_${Date.now()}`, origin: new URL(page.url()).origin, lead, task, model: PILOTS[arm] });
        r.leadTokens = lead.tokens;
      }
    } catch (error) {
      r = { outcome: "error", answer: error.message, wallMs: null, setupError: true };
    } finally { lead?.close(); }
    const right = task.matches(r.answer, expected);
    const correct = r.outcome === "done" && right;
    const falseDone = arm !== "A" && (r.pilotDone || []).some((a) => !task.matches(a, expected));
    appendFileSync(file, JSON.stringify({ arm, task: task.id, run, load, at: new Date().toISOString(), expected, correct, falseSuccess: r.outcome === "done" && !right, falseDone, ...r }) + "\n");
    console.log(`${arm} ${task.id} #${run} ${correct ? "OK " : "BAD"} ${r.outcome} ${((r.wallMs || 0) / 1000).toFixed(1)}s ${r.steps ? `steps=${r.steps.length} lead=${(r.leadMs / 1000).toFixed(1)}s asks=${r.asks}` : `turns=${r.turns}`} load=${load.toFixed(1)} $${spent().toFixed(4)}${correct ? "" : ` | ${String(r.answer).slice(0, 200)}`}`);
    if (r.setupError && !practice) { console.log("STOPPED: setup error, look before going on"); process.exitCode = 4; break; }
  }
} finally { await env.close(); }
