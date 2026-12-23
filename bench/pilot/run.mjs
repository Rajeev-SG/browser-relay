// node run.mjs <arm> <runs per task> [task id]   — one run at a time, every run recorded.
import { appendFileSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { startEnv, freshTab, assertIsolated } from "./env.mjs";
import { runPilot } from "./pilot.mjs";
import { runAgent } from "./agent.mjs";
import { armOf } from "./arms.mjs";
import { TASKS, PRACTICE } from "./tasks.mjs";

export const RESULTS = fileURLToPath(new URL("results/", import.meta.url));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };

const [arm, count = "1", only] = process.argv.slice(2);
const tasks = only === "practice" ? [PRACTICE] : TASKS.filter((t) => !only || t.id === only);
mkdirSync(RESULTS, { recursive: true });
const e = await startEnv();
try {
  // Extra arms stop altogether if the first five runs on a task are all wrong.
  let halted = false;
  for (const task of tasks) {
    let right = 0;
    for (let i = 1; i <= Number(count) && !halted; i++) {
      const run = only === "practice" ? "practice" : String(i);
      assertIsolated(e.relay.env);
      const url = e.fixtures.base + task.path(run);
      const { page, tabId } = await freshTab(e, url);
      const r = arm === "A"
        ? await runAgent({ relayEnv: e.relay.env, goal: task.goal, title: await page.title(), url })
        : await runPilot({ request: e.relay.request, tabId, sessionId: `${arm}_${task.id}_${run}_${Date.now()}`, origin: e.fixtures.base, goal: task.goal, ...armOf(arm) });
      const check = await task.verify({ page, answer: r.answer, run }).catch((error) => ({ ok: false, shown: error.message }));
      const correct = r.outcome === "done" && check.ok;
      appendFileSync(`${RESULTS}${only === "practice" ? "practice-" : ""}${arm}.jsonl`, JSON.stringify({ arm, task: task.id, run, load: loadavg()[0], at: new Date().toISOString(), correct, ...check, ...r }) + "\n");
      const steps = r.steps ? `steps=${r.steps.length} medStep=${median(r.steps.map((s) => s.ms)).toFixed(0)}ms medModel=${median(r.steps.map((s) => s.modelMs)).toFixed(0)}ms refused=${r.refused}` : `turns=${r.turns} denials=${r.denials.length} blocked=${r.blocked}`;
      right += correct;
      if (!["A", "B"].includes(arm) && i === 5 && !right) halted = true;
      console.log(`${arm} ${task.id} #${i} ${correct ? "OK " : "BAD"} ${r.outcome} ${(r.wallMs / 1000).toFixed(1)}s ${steps} ${correct ? "" : JSON.stringify({ ...check, answer: r.answer }).slice(0, 400)}`);
    }
  }
  if (halted) console.log(`${arm} STOPPED: five wrong out of five on one task`);
} finally { await e.close(); }
