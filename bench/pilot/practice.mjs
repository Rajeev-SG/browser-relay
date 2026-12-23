// Tuning happens here only: the practice page and the first pages of run "practice".
import { startEnv, freshTab, assertIsolated } from "./env.mjs";
import { runPilot } from "./pilot.mjs";
import { PRACTICE, TASKS } from "./tasks.mjs";

const e = await startEnv();
try {
  assertIsolated(e.relay.env);
  const which = process.argv[2] === "wizard" ? { ...TASKS[0], id: "wizard-practice" } : PRACTICE;
  const run = "practice";
  const { page, tabId } = await freshTab(e, e.fixtures.base + which.path(run));
  const r = await runPilot({ request: e.relay.request, tabId, sessionId: `p_${Date.now()}`, origin: e.fixtures.base, goal: which.goal, cap: Number(process.argv[3] || 25) });
  for (const s of r.steps) console.log(`${s.modelMs.toFixed(0).padStart(5)} + ${s.relayMs?.toFixed(0)}ms in=${s.inTok} out=${s.outTok} think=${s.thought} ${s.reply.replace(/\n/g, " ").slice(0, 100)}${s.error ? " ERR " + s.error : ""}`);
  console.log(r.outcome, r.answer, `${(r.wallMs / 1000).toFixed(1)}s`, await which.verify({ page, answer: r.answer, run }));
} finally { await e.close(); }
