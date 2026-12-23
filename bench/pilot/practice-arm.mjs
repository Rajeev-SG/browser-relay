// Practice only (practice page) for the extra arms. node practice-arm.mjs C|E|F [threshold]
import { startEnv, freshTab, assertIsolated } from "./env.mjs";
import { runPilot } from "./pilot.mjs";
import { PRACTICE } from "./tasks.mjs";
import { armOf } from "./arms.mjs";

const e = await startEnv();
try {
  assertIsolated(e.relay.env);
  const [arm, threshold] = process.argv.slice(2);
  const { page, tabId } = await freshTab(e, e.fixtures.base + PRACTICE.path());
  const r = await runPilot({ request: e.relay.request, tabId, sessionId: `p_${Date.now()}`, origin: e.fixtures.base, goal: PRACTICE.goal, cap: 25, ...armOf(arm, threshold === undefined ? undefined : Number(threshold)) });
  for (const s of r.steps) console.log(`${s.modelMs.toFixed(0).padStart(5)} + ${s.relayMs?.toFixed(0)}ms x${s.actions} ${s.provider ?? ""} ${s.reply?.replace(/\n/g, " ").slice(0, 160)}${s.error ? " ERR " + s.error : ""}`);
  console.log(r.outcome, r.answer, `${(r.wallMs / 1000).toFixed(1)}s`, (await PRACTICE.verify({ page, answer: r.answer })).ok);
} finally { await e.close(); }
