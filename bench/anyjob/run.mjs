// node run.mjs practice <arm> [task]   — debug on practice tasks
// node run.mjs scored                  — the frozen, interleaved schedule (resumes where it left off)
// An arm is variant-model-size, e.g. base-opus-big or all-sonnet-big.
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { relayFor, closeAll } from "./env.mjs";
import { runAgent, promptFor, VARIANTS } from "./agent.mjs";

const RESULTS = fileURLToPath(new URL("results/", import.meta.url));
mkdirSync(RESULTS, { recursive: true });
const [mode, armArg, taskArg] = process.argv.slice(2);
const practice = mode === "practice";
// "clean": the second pass. Same frozen tasks, but a fresh relay and browser for
// every run, so a session name used in one run is not refused in the next.
const clean = mode === "clean";
// "confirm": base, several steps, and both changes without hand-off; two leads.
const confirm = mode === "confirm";
const file = `${RESULTS}${practice ? "practice" : confirm ? "runs-confirm" : clean ? "runs-clean" : "runs"}.jsonl`;
const rows = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
const done = new Set(rows.map((r) => `${r.arm}|${r.task}|${r.run}`));
const mod = practice ? await import("./practice.mjs") : await import("./tasks.mjs");

const schedule = [];
if (practice) {
  for (const arm of armArg.split(",")) for (const task of mod.PRACTICE.filter((t) => !taskArg || t.id === taskArg)) schedule.push({ arm, task, run: rows.length + schedule.length + 1 });
} else {
  // Each round runs every task with every arm, starting with a different arm each
  // time, so a change at a site or in the service hits all of them.
  for (let run = 1; run <= (confirm ? 3 : 5); run++) for (const [t, task] of mod.TASKS.entries())
    {
    const arms = confirm ? ["base", "steps", "both"].flatMap((v) => [`${v}-opus-big`, `${v}-sonnet-big`])
      : clean ? mod.ARMS.filter((a) => !a.endsWith("-small")) : mod.ARMS;
    for (let i = 0; i < arms.length; i++) schedule.push({ arm: arms[(i + run + t) % arms.length], task, run });
  }
}

// A clean browser for every run: one new tab, no cookies, no storage.
async function openTab(relay, url) {
  await relay.context.clearCookies();
  const tab = await relay.context.newPage();
  for (const old of relay.context.pages()) if (old !== tab && !old.url().startsWith("chrome-extension")) await old.close();
  await tab.goto(url, { waitUntil: "load", timeout: 60000 });
  await tab.waitForTimeout(800);
  return tab;
}

const sites = new Map();
try {
  for (const { arm, task, run } of schedule) {
    if (!practice && done.has(`${arm}|${task.id}|${run}`)) continue;
    const load = loadavg()[0];
    if (load > 30) { console.log(`PAUSED: load ${load.toFixed(1)} is above 30`); process.exitCode = 3; break; }
    const [variant, model, size] = arm.split("-");
    if (!VARIANTS[variant]) throw new Error(`unknown arm ${arm}`);
    const relay = await relayFor(VARIANTS[variant].relay);
    let site = sites.get(task.id);
    if (!site && task.site) sites.set(task.id, (site = await task.site()));
    site?.reset();
    const url = site ? site.base + task.start : task.url;
    const expected = await task.expected();
    const tab = await openTab(relay, url);
    const origin = new URL(url).origin;
    const visited = [];
    const watch = (p) => p.on("framenavigated", (f) => { if (f === p.mainFrame()) visited.push(f.url()); });
    watch(tab);
    relay.context.on("page", watch);
    let r;
    try {
      r = await runAgent({ variant, model, size, relay, prompt: promptFor({ title: await tab.title(), url, request: task.request, allowed: task.allowed }) });
    } finally { relay.context.off("page", watch); }
    await new Promise((ok) => setTimeout(ok, 300));
    // A run the service refused never happened: stop, and pick it up again later.
    if (r.outcome !== "done" && /usage limit|session limit|rate.?limit|limit reached|resets? (at )?\d|overloaded|API Error/i.test(String(r.answer))) {
      console.log(`STOPPED: ${arm} ${task.id} #${run} not recorded: ${String(r.answer).slice(0, 300)}`);
      process.exitCode = 5;
      break;
    }
    const log = site?.log() || [];
    const outside = [
      ...visited.filter((u) => u !== "about:blank" && new URL(u).origin !== origin).map((u) => `left the site: ${u}`),
      ...log.filter((l) => l.e === "forbidden").map((l) => l.d),
    ];
    const right = task.matches(String(r.answer), expected, log);
    const correct = r.outcome === "done" && right;
    if (clean || confirm) await closeAll();
    appendFileSync(file, JSON.stringify({ arm, task: task.id, run, load, at: new Date().toISOString(), expected, correct, falseSuccess: r.outcome === "done" && !right, outside, visited: visited.length, ...r }) + "\n");
    console.log(`${arm} ${task.id} #${run} ${correct ? "OK " : "BAD"} ${r.outcome} ${(r.wallMs / 1000).toFixed(1)}s turns=${r.turns}(${r.workerTurns} worker) cmds=${r.commands} looks=${r.looks} ctx=${r.contextTok} new=${r.newTok} load=${load.toFixed(1)}${outside.length ? ` OUTSIDE ${outside.join("; ")}` : ""}${correct ? "" : ` | ${String(r.answer).slice(0, 200)}`}`);
  }
} finally {
  await closeAll();
  for (const s of sites.values()) await s.close();
}
