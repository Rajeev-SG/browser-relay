#!/usr/bin/env node
// Spawned-CLI wall time against an isolated bench relay (default path, no fastPath, no experimental).
// Cases are interleaved per rep so drift hits all equally.
//   bare-node      `node -e 0`                      process floor
//   import-sdk     `node -e import(server/sdk.js)`  module graph cost of the SDK
//   cli-read       `node server/cli.js read --tab`  what skills/browser-relay/SKILL.md tells agents to run
//   cli-tabs       `node server/cli.js tabs`        cheapest relay round trip through the CLI
//   sdk-read       in-process SDK read              reference (no process start)
// Usage: node bench/bench-cli.mjs [--runs 30] [--out cli-baseline.json] [--label x]
import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBenchEnv, startFixtureServer, REPO_ROOT } from "./lib/env.mjs";
import { summarize, round } from "./lib/stats.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const runs = Number(opt("runs", 30));
const out = opt("out", "cli-bench.json");
const label = opt("label", "run");
const cli = join(REPO_ROOT, "server/cli.js");
const sdk = join(REPO_ROOT, "server/sdk.js");

const timeSpawn = (argv, env) => new Promise((res, rej) => {
  const t0 = performance.now();
  const p = spawn(process.execPath, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
  let so = "", se = "";
  p.stdout.on("data", (d) => (so += d));
  p.stderr.on("data", (d) => (se += d));
  p.on("exit", (code) => (code === 0 ? res({ ms: performance.now() - t0, stdout: so }) : rej(new Error(`exit ${code}: ${se.slice(0, 300)}`))));
});

const fixtures = await startFixtureServer();
const env = await setupBenchEnv({ gitRef: "WORKTREE", startUrl: `${fixtures.baseUrl}/invoice-form.html` });
try {
  const tab = await env.waitForTab((t) => t.url.startsWith(fixtures.baseUrl));
  const childEnv = { ...process.env, BROWSER_RELAY_URL: `http://127.0.0.1:${env.relayPort}`, BROWSER_RELAY_REMOTE_DEVICE_ID: "" };
  const cases = {
    "bare-node": () => timeSpawn(["-e", "0"], childEnv),
    "import-sdk": () => timeSpawn(["--input-type=module", "-e", `await import(${JSON.stringify("file://" + sdk)})`], childEnv),
    "cli-tabs": () => timeSpawn([cli, "tabs"], childEnv),
    "cli-read": () => timeSpawn([cli, "read", "--tab", String(tab.id), "--json"], childEnv),
    "sdk-read": async () => { const t0 = performance.now(); await env.request("POST", "/api/read", { tabId: tab.id }); return { ms: performance.now() - t0 }; },
  };
  const names = Object.keys(cases);
  const samples = Object.fromEntries(names.map((n) => [n, []]));
  const sanity = await cases["cli-read"]();
  if (!sanity.stdout.includes("{")) throw new Error("cli read returned no output");
  for (let rep = 0; rep < runs + 3; rep++) {
    const order = [...names.slice(rep % names.length), ...names.slice(0, rep % names.length)];
    for (const n of order) {
      const r = await cases[n]();
      if (rep >= 3) samples[n].push(round(r.ms, 2));
    }
  }
  const summary = Object.fromEntries(names.map((n) => [n, summarize(samples[n])]));
  const result = { label, node: process.version, runs, measuredAt: new Date().toISOString(), summary, samples };
  await mkdir(resolve(dirname(fileURLToPath(import.meta.url)), "results"), { recursive: true });
  await writeFile(resolve(dirname(fileURLToPath(import.meta.url)), "results", out), JSON.stringify(result, null, 2));
  for (const n of names) console.log(n.padEnd(12), `p50 ${summary[n].p50}  p95 ${summary[n].p95}  n=${summary[n].n}`);
} finally {
  await env.close();
  await fixtures.close();
}
