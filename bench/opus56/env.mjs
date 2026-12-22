// Isolated multi-build bench environment.
//
// Every build gets its own relay daemon (ephemeral port, temp log dir), its own
// copy of its own extension, and its own Chromium process with a throwaway
// profile. Chromium is started natively and Playwright only connects to it with
// `noDefaults`, because Playwright's normal launch forces focus emulation:
// every tab then claims to be visible and background tabs cannot be measured.
// Never touches ports 18795-18798, the live logs, or an installed extension.
import { chromium } from "playwright";
import { createServer } from "node:http";
import net from "node:net";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { materializeBuild } from "../lib/env.mjs";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../..");

export async function waitFor(fn, timeout = 15000, what = "condition") {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try {
      const r = await fn();
      if (r) return r;
    } catch (err) { last = err; }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw last || new Error(`timed out: ${what}`);
}

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  if (port >= 18795 && port <= 18798) return freePort();
  return port;
};

// Ordered delay line: each chunk arrives rtt/2 later in each direction,
// concurrent frames are not serialised.
function delayProxy(targetPort, rttMs) {
  const sockets = new Set();
  const server = net.createServer((down) => {
    const up = net.connect({ host: "127.0.0.1", port: targetPort });
    down.setNoDelay(true);
    up.setNoDelay(true);
    sockets.add(down); sockets.add(up);
    for (const [from, to] of [[down, up], [up, down]]) {
      let last = 0;
      from.on("data", (chunk) => {
        const now = performance.now();
        last = Math.max(last, now + rttMs / 2);
        setTimeout(() => { if (!to.destroyed) to.write(chunk); }, last - now);
      });
      from.on("error", () => to.destroy());
      from.on("close", () => { to.destroy(); sockets.delete(from); });
    }
  });
  return {
    listen: () => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port))),
    close: () => { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(r)); },
  };
}

// Fixture pages are served on both loopback families so http://127.0.0.1 and
// http://localhost are two different sites (real out-of-process iframes).
export async function startFixtures(dir) {
  const handler = async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const name = url.pathname.replace(/^\/+/, "") || "ops.html";
    if (name === "favicon.ico") { res.writeHead(204); return res.end(); }
    if (!/^[\w-]+\.html$/.test(name)) { res.writeHead(404); return res.end(); }
    let html;
    try { html = await readFile(join(dir, name), "utf8"); }
    catch { res.writeHead(404); return res.end(); }
    const other = String(req.headers.host || "").startsWith("localhost") ? "127.0.0.1" : "localhost";
    html = html.replaceAll("{{OTHER}}", `http://${other}:${port}`).replaceAll("{{SELF}}", `http://${req.headers.host}`);
    const delay = Math.min(Number(url.searchParams.get("server") || 0), 1000);
    const send = () => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
    };
    if (delay) setTimeout(send, delay); else send();
  };
  const v4 = createServer(handler), v6 = createServer(handler);
  await new Promise((r) => v4.listen(0, "127.0.0.1", r));
  const { port } = v4.address();
  await new Promise((r) => { v6.once("error", r); v6.listen(port, "::1", r); });
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      v4.closeAllConnections?.(); v6.closeAllConnections?.();
      await new Promise((r) => v4.close(r));
      await new Promise((r) => v6.close(() => r()));
    },
  };
}

export async function launchBuild({
  name, ref, rttMs = 0, width = 1440, height = 900, dpr = 2, patchExtension, patchServer, nodeFlags = [],
}) {
  const { buildDir, sha, ephemeral } = await materializeBuild(ref);
  const runDir = await mkdtemp(join(tmpdir(), `relay-opus56-${name}-`));
  const ext = join(runDir, "extension");
  await cp(join(buildDir, "extension"), ext, { recursive: true });
  if (patchExtension) await patchExtension(ext);
  let serverDir = buildDir;
  if (patchServer) {
    // Instrumented copy: never edits the build itself.
    serverDir = join(runDir, "build");
    await mkdir(serverDir);
    for (const d of ["server", "extension"]) await cp(join(buildDir, d), join(serverDir, d), { recursive: true });
    await cp(join(buildDir, "package.json"), join(serverDir, "package.json"));
    await cp(join(ROOT, "node_modules/ws"), join(serverDir, "node_modules/ws"), { recursive: true });
    await patchServer(serverDir);
  }
  const port = await freePort();
  const proxy = rttMs ? delayProxy(port, rttMs) : null;
  const extPort = proxy ? await proxy.listen() : port;
  const bg = join(ext, "background.js");
  const src = await readFile(bg, "utf8");
  const patched = src.replace("const DEFAULT_PORT = 18795", `const DEFAULT_PORT = ${extPort}`);
  if (patched === src) throw new Error("could not patch DEFAULT_PORT in the copied extension");
  await writeFile(bg, patched);

  // Only the default path: no experimental switches leak in from the shell.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BROWSER_RELAY_")));
  Object.assign(env, {
    BROWSER_RELAY_PORT: String(port),
    BROWSER_RELAY_HOST: "127.0.0.1",
    // The MCP server and SDK read only this one and otherwise default to 18795,
    // which is somebody's real browser. Never spawn a client without it.
    BROWSER_RELAY_URL: `http://127.0.0.1:${port}`,
    BROWSER_RELAY_LOG_DIR: join(runDir, "logs"),
  });
  const relay = spawn(process.execPath, [...nodeFlags, join(serverDir, "server/relay-server.js")], { cwd: serverDir, env, stdio: ["ignore", "ignore", "pipe"] });
  let relayErr = "";
  relay.stderr.on("data", (d) => { if (relayErr.length < 8000) relayErr += d; });

  let chrome, pw;
  const close = async () => {
    try { await pw?.close(); } catch {}
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      const gone = new Promise((r) => chrome.once("exit", r));
      chrome.kill("SIGTERM");
      await gone;
    }
    if (relay.exitCode === null) { const gone = new Promise((r) => relay.once("exit", r)); relay.kill("SIGTERM"); await gone; }
    await proxy?.close();
    await rm(runDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    if (ephemeral) await rm(buildDir, { recursive: true, force: true }).catch(() => {});
  };
  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 10000, "relay up");
    const profile = join(runDir, "profile");
    chrome = spawn(chromium.executablePath(), [
      `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
      "--headless=new", `--window-size=${width},${height}`, `--force-device-scale-factor=${dpr}`,
      "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio",
      `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "about:blank",
    ], { stdio: "ignore" });
    const cdpPort = await waitFor(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0], 15000, "chromium up");
    pw = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { noDefaults: true });
    const context = pw.contexts()[0];
    const sdk = await import(`file://${join(buildDir, "server/sdk.js")}?b=${name}-${port}`);
    const request = sdk.createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "" });
    await waitFor(async () => { const d = await request("GET", "/api/debug"); return d.connected && d.executor; }, 20000, "extension connected");
    // Chromium ships component extensions; ours is the one that can debug tabs.
    let worker;
    for (const w of context.serviceWorkers()) if (await w.evaluate(() => typeof chrome?.debugger?.attach === "function").catch(() => false)) worker = w;
    const page = context.pages().find((p) => !p.url().startsWith("chrome-extension")) || (await context.newPage());
    await mkdir(join(runDir, "logs"), { recursive: true });
    return {
      name, ref, sha, buildDir, serverDir, port, rttMs, context, page, request, sdk, relay, env,
      chromeVersion: pw.version(),
      worker: () => worker,
      logDir: join(runDir, "logs"),
      tabFor: (match) => waitFor(async () => (await request("GET", "/api/tabs")).tabs.find((t) => t.url.includes(match)), 10000, `tab ${match}`),
      close,
    };
  } catch (error) {
    await close();
    throw new Error(`${name} (${ref}): ${error.message}\n${relayErr.slice(-1500)}`);
  }
}

// The scoreboard's four builds. `mine` is whatever the working tree holds.
export const BUILDS = [
  { name: "before", ref: "74d0e512", label: "1.5.4-rg.2, before Gemini" },
  { name: "neon", ref: "da22563", label: "Gemini Neon's own final" },
  { name: "live", ref: "31569c3", label: "1.5.4-rg.5, today's live build source" },
  { name: "mine", ref: "WORKTREE", label: "this branch" },
];
export const pickBuilds = (names) => (names ? names.split(",").map((n) => BUILDS.find((b) => b.name === n) || { name: n.replace(/\W/g, "-"), ref: n, label: n }) : BUILDS);
