#!/usr/bin/env node
// Repro 4: BrowserRelay.sequence (idle lease wake bypass, mid-sequence close/nav, mixed-version
// old-ext/new-server & new-ext/old-server) + confirm/refute the 4 live-build bug claims.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { launchBuild, waitFor } from "../../../bench/opus56/env.mjs";
import { materializeBuild } from "../../../bench/lib/env.mjs";

const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url.startsWith("/page2")) return res.end("<title>Page Two</title><h1>Second</h1>");
  if (req.url.startsWith("/form")) {
    return res.end(`<title>Form Page</title>
      <form id="f" action="/page2" method="GET">
        <input id="q" name="q" value="initial">
        <button type="submit">Go</button>
      </form>
      <button id="dbl" type="button">Dbl</button>
      <script>
        window.submitted = 0; window.dbls = 0; window.clicks = 0;
        f.addEventListener('submit', e => { e.preventDefault(); window.submitted++; });
        dbl.addEventListener('click', () => window.clicks++);
        dbl.addEventListener('dblclick', () => window.dbls++);
      </script>`);
  }
  res.end("<title>Page One</title><h1>First</h1>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function testLiveAndMine() {
  for (const [label, ref] of [["live", "31569c3"], ["mine", "WORKTREE"]]) {
    const env = await launchBuild({
      name: `seq-${label}`,
      ref,
      patchExtension: async (extDir) => {
        // Trigger real idle soft-detach quickly so we can test an intruder hitting an idle leased tab.
        const p = join(extDir, "background.js");
        const s = await readFile(p, "utf8");
        const out = s
          .replace("const DEFAULT_IDLE_DETACH_SECONDS = 600", "const DEFAULT_IDLE_DETACH_SECONDS = 1")
          .replace("async function wakeTab(tabId) {", "globalThis.__wakes = 0; async function wakeTab(tabId) { globalThis.__wakes++;")
          + "\nsetInterval(() => { void softDetachIdleTabs(); }, 250); globalThis.__tabIdle = (id) => !!tabs.get(id)?.idle;\n";
        await writeFile(p, out);
      },
    });
    try {
      console.log(`\n=== ${label} (${env.sha}) ===`);
      const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/form` });
      const page = await waitFor(() => env.context.pages().find((p) => p.url().includes("/form")), 10000);
      await page.bringToFront();

      // 1. Live bug claims: clear on macOS, submit on form, key Enter on form, direct doubleClick
      await env.request("POST", "/api/type", { tabId, selector: "#q", text: "replaced", clear: true });
      const afterClear = await page.inputValue("#q");

      await env.request("POST", "/api/type", { tabId, selector: "#q", text: "x", submit: true });
      const subAfterType = await page.evaluate(() => window.submitted);

      await page.focus("#q");
      await env.request("POST", "/api/key", { tabId, key: "Enter" });
      const subAfterKey = await page.evaluate(() => window.submitted);

      await env.request("POST", "/api/click", { tabId, selector: "#dbl", doubleClick: true });
      const dblStats = await page.evaluate(() => ({ clicks: window.clicks, dbls: window.dbls }));

      // 2. /api/tabs stale title and URL after navigation
      const tabsBefore = (await env.request("GET", "/api/tabs")).tabs.find((t) => t.id === tabId);
      await env.request("POST", "/api/navigate", { tabId, url: `${base}/page2` });
      const tabsAfter = (await env.request("GET", "/api/tabs")).tabs.find((t) => t.id === tabId);

      console.log("macOS type+clear (initial -> expected 'replaced'):", JSON.stringify(afterClear));
      console.log("form submit (type submit / key Enter):", { subAfterType, subAfterKey });
      console.log("direct click doubleClick=true:", dblStats);
      console.log("/api/tabs before/after navigate:", {
        before: { title: tabsBefore?.title, url: tabsBefore?.url },
        after: { title: tabsAfter?.title, url: tabsAfter?.url },
      });

      // 3. Idle leased tab + intruder sequence call (checks if wakeTab runs BEFORE lease check!)
      await env.request("POST", "/api/tabs/claim", { tabId, sessionId: "owner" });
      const sw = env.worker();
      const chromeTabId = await sw.evaluate(async () => {
        const list = await chrome.tabs.query({});
        return list.find((t) => t.url?.includes("/page2"))?.id;
      });
      // Wait for real idle soft-detach to mark the tab idle.
      await waitFor(() => sw.evaluate((id) => globalThis.__tabIdle(id), chromeTabId), 5000, "tab idle soft-detach");
      const wakesBefore = await sw.evaluate(() => globalThis.__wakes);
      // Intruder calls /api/type (which uses BrowserRelay.sequence on candidate) on the leased idle tab.
      const intrude = await env.request("POST", "/api/type", { tabId, sessionId: "intruder", text: "pwn" })
        .then(() => "ALLOWED", (e) => e.code);
      const wakesAfter = await sw.evaluate(() => globalThis.__wakes);
      const idleAfter = await sw.evaluate((id) => globalThis.__tabIdle(id), chromeTabId);
      console.log("idle leased tab intruder /api/type:", { wakesBefore, intrude, wakesAfter, idleAfter, wokeLeasedIdleTab: wakesAfter > wakesBefore });
      await env.request("POST", "/api/sessions", { sessionId: "owner", action: "stop" });

      // 4. Tab closed mid-sequence
      const { tabId: closeTabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/form?close=1` });
      const closePage = await waitFor(() => env.context.pages().find((p) => p.url().includes("close=1")), 10000);
      const typePromise = env.request("POST", "/api/type", { tabId: closeTabId, selector: "#q", text: "abc", clear: true, submit: true })
        .then((r) => ({ ok: true, r }), (e) => ({ ok: false, code: e.code, msg: e.message.slice(0, 80) }));
      await closePage.close();
      const closeRes = await typePromise;
      console.log("tab closed mid-sequence:", closeRes);

      // 5. Tab navigated mid-sequence (focus triggers location.replace('/page2') before typing)
      const { tabId: navTabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/form?nav=1` });
      const navPage = await waitFor(() => env.context.pages().find((p) => p.url().includes("nav=1")), 10000);
      await navPage.waitForLoadState("load");
      await navPage.evaluate((dest) => { document.getElementById("q").addEventListener("focus", () => { location.replace(dest); }); }, `${base}/page2`);
      const navSeqRes = await env.request("POST", "/api/type", { tabId: navTabId, selector: "#q", text: "after-nav", submit: true })
        .then((r) => ({ ok: true }), (e) => ({ ok: false, code: e.code, msg: e.message.slice(0, 80) }));
      console.log("tab navigated mid-sequence:", navSeqRes, "finalUrl:", navPage.url());
    } finally {
      await env.close();
    }
  }
}

// 4. Mixed-version tests: old extension (31569c3) + new server (WORKTREE), and new extension (WORKTREE) + old server (31569c3)
async function testMixedVersion(label, serverRef, extRef) {
  const srvBuild = await materializeBuild(serverRef);
  const extBuild = await materializeBuild(extRef);
  const runDir = await mkdtemp(join(tmpdir(), `relay-mix-${label}-`));
  const extDir = join(runDir, "extension");
  await cp(join(extBuild.buildDir, "extension"), extDir, { recursive: true });
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const bg = join(extDir, "background.js");
  await writeFile(bg, (await readFile(bg, "utf8")).replace("const DEFAULT_PORT = 18795", `const DEFAULT_PORT = ${port}`));
  const envVars = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BROWSER_RELAY_")));
  Object.assign(envVars, {
    BROWSER_RELAY_PORT: String(port),
    BROWSER_RELAY_HOST: "127.0.0.1",
    BROWSER_RELAY_URL: `http://127.0.0.1:${port}`,
    BROWSER_RELAY_LOG_DIR: join(runDir, "logs"),
  });
  const relay = spawn(process.execPath, [join(srvBuild.buildDir, "server/relay-server.js")], { cwd: srvBuild.buildDir, env: envVars, stdio: "ignore" });
  let chrome, pw;
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 10000);
    const profile = join(runDir, "profile");
    chrome = spawn(chromium.executablePath(), [
      `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
      "--headless=new", `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "about:blank",
    ], { stdio: "ignore" });
    const cdpPort = await waitFor(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0], 15000);
    pw = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { noDefaults: true });
    const sdk = await import(`file://${join(srvBuild.buildDir, "server/sdk.js")}?m=${label}-${port}`);
    const request = sdk.createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "" });
    const dbg = await waitFor(async () => { const d = await request("GET", "/api/debug"); return d.connected && d.executor ? d : null; }, 15000);
    const { tabId } = await request("POST", "/api/tabs/create", { url: `${base}/form` });
    const click = await request("POST", "/api/click", { tabId, selector: "#dbl" });
    const type = await request("POST", "/api/type", { tabId, selector: "#q", text: "mix" });
    const key = await request("POST", "/api/key", { tabId, key: "a" });
    const nav = await request("POST", "/api/navigate", { tabId, url: `${base}/page2` });
    const shot = await request("GET", `/api/screenshot?tabId=${tabId}`);
    console.log(`mixed ${label}:`, {
      hasSequenceFeature: dbg.executor.features.includes("cdp-sequence"),
      clickOk: click.ok, typeOk: type.ok, keyOk: key.ok, navTitle: nav.title, shotBytes: shot.bytes,
    });
  } finally {
    try { await pw?.close(); } catch {}
    try { chrome?.kill("SIGTERM"); } catch {}
    try { relay.kill("SIGTERM"); } catch {}
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
    if (srvBuild.ephemeral) await rm(srvBuild.buildDir, { recursive: true, force: true }).catch(() => {});
    if (extBuild.ephemeral) await rm(extBuild.buildDir, { recursive: true, force: true }).catch(() => {});
  }
}

try {
  await testLiveAndMine();
  console.log("\n=== Mixed-version compatibility ===");
  await testMixedVersion("oldExt-newServer", "WORKTREE", "31569c3");
  await testMixedVersion("newExt-oldServer", "31569c3", "WORKTREE");
} finally {
  server.closeAllConnections?.();
  server.close();
}
