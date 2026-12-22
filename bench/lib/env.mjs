// Isolated benchmark environment: materializes any git ref (A, B, HEAD) on ephemeral ports
// with an isolated Chromium profile and copied extension. Never touches live relays (18795-18798).

import { chromium } from "playwright";
import { createServer } from "node:http";
import net from "node:net";
import { mkdtemp, cp, readFile, writeFile, rm, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, "../..");
const FIXTURES_DIR = resolve(__dirname, "../fixtures");

async function waitFor(fn, timeout = 15000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try {
      const r = await fn();
      if (r) return r;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw last || new Error("waitFor condition timed out");
}

function getProcessTreeRssMb(rootPid) {
  if (!rootPid) return null;
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" });
    const rows = out
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((r) => r.length === 3 && r.every(Number.isFinite));
    const children = new Map();
    const rssByPid = new Map();
    for (const [pid, ppid, rss] of rows) {
      rssByPid.set(pid, rss);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
    const queue = [rootPid];
    const seen = new Set();
    let totalKb = 0;
    while (queue.length) {
      const p = queue.shift();
      if (seen.has(p)) continue;
      seen.add(p);
      totalKb += rssByPid.get(p) || 0;
      for (const c of children.get(p) || []) queue.push(c);
    }
    return Math.round((totalKb / 1024) * 10) / 10;
  } catch {
    return null;
  }
}

export async function startFixtureServer() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/heldout-frame") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>Audit Frame</title><button id="frame-approve" onclick="this.textContent='Frame Approved';window.parent.postMessage('frame-approved','*')">Approve Frame</button>`);
      return;
    }
    const cleanPath = url.pathname === "/" ? "/invoice-form.html" : url.pathname;
    const safeName = cleanPath.replace(/^\/+/, "");
    if (safeName.includes("..") || safeName.includes("/")) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    try {
      const html = await readFile(join(FIXTURES_DIR, safeName), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    close: () => new Promise((r) => server.close(r)),
  };
}

export async function materializeBuild(gitRef) {
  if (gitRef === "WORKTREE" || gitRef === "HEAD_WT") {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
    return { buildDir: REPO_ROOT, sha, ephemeral: false };
  }
  const sha = execFileSync("git", ["rev-parse", "--short", gitRef], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const buildDir = await mkdtemp(join(tmpdir(), `relay-moonshot-build-${sha}-`));
  // Extract exact git tree cleanly without touching working tree
  const tarBuf = execFileSync("git", ["archive", "--format=tar", gitRef], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 });
  await new Promise((resolveTar, rejectTar) => {
    const tar = spawn("tar", ["-xf", "-", "-C", buildDir], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    tar.stderr.on("data", (d) => (err += d));
    tar.on("exit", (code) => (code === 0 ? resolveTar() : rejectTar(new Error(`tar failed: ${err}`))));
    tar.stdin.end(tarBuf);
  });
  await symlink(join(REPO_ROOT, "node_modules"), join(buildDir, "node_modules"));
  return { buildDir, sha, ephemeral: true };
}

function createDelayProxy(targetPort, rttMs) {
  const sockets = new Set();
  const server = net.createServer((downstream) => {
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort });
    sockets.add(downstream);
    sockets.add(upstream);
    const half = rttMs / 2;
    for (const [from, to] of [[downstream, upstream], [upstream, downstream]]) {
      // True delay line: each packet experiences `rttMs / 2` one-way propagation delay
      // without artificially serializing concurrent frames, while preserving FIFO order.
      let lastDeliverAt = 0;
      from.on("data", (chunk) => {
        const copy = Buffer.from(chunk);
        const now = performance.now();
        const deliverAt = Math.max(lastDeliverAt, now + half);
        lastDeliverAt = deliverAt;
        const delay = Math.max(0, deliverAt - now);
        setTimeout(() => {
          if (!to.destroyed) to.write(copy);
        }, delay);
      });
      from.on("error", () => to.destroy());
      from.on("close", () => {
        to.destroy();
        sockets.delete(from);
      });
    }
  });
  return {
    listen: () =>
      new Promise((resolveListen) => {
        server.listen(0, "127.0.0.1", () => resolveListen(server.address().port));
      }),
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

export async function setupBenchEnv({
  gitRef = "WORKTREE",
  rttMs = 0,
  clientRttMs = 0,
  headed = false,
  viewport = { width: 1280, height: 960 },
  startUrl = "about:blank",
  serviceWorkers,
  patchExtension, // bench-only hook: async (extDir) => void, runs on the copied extension
} = {}) {
  const { buildDir, sha, ephemeral } = await materializeBuild(gitRef);
  const runDir = await mkdtemp(join(tmpdir(), "relay-moonshot-run-"));
  const extDir = join(runDir, "extension");
  await cp(join(buildDir, "extension"), extDir, { recursive: true });
  if (patchExtension) await patchExtension(extDir);

  // Reserve an ephemeral port (never 18795-18798)
  const reservation = createServer();
  await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
  const relayPort = reservation.address().port;
  await new Promise((r) => reservation.close(r));

  let extProxy = null;
  let extensionConnectPort = relayPort;
  if (rttMs > 0) {
    extProxy = createDelayProxy(relayPort, rttMs);
    extensionConnectPort = await extProxy.listen();
  }

  let clientProxy = null;
  let clientPort = relayPort;
  if (clientRttMs > 0) {
    clientProxy = createDelayProxy(relayPort, clientRttMs);
    clientPort = await clientProxy.listen();
  }

  const bgPath = join(extDir, "background.js");
  const bgSource = await readFile(bgPath, "utf8");
  const patchedBg = bgSource.replace("const DEFAULT_PORT = 18795", `const DEFAULT_PORT = ${extensionConnectPort}`);
  if (patchedBg === bgSource) throw new Error("Failed to patch DEFAULT_PORT in copied extension");
  await writeFile(bgPath, patchedBg, "utf8");

  const relay = spawn(process.execPath, [join(buildDir, "server/relay-server.js")], {
    cwd: buildDir,
    env: {
      ...process.env,
      BROWSER_RELAY_PORT: String(relayPort),
      BROWSER_RELAY_HOST: "127.0.0.1",
      // Without this the bench daemon appends to the user's live relay log.
      BROWSER_RELAY_LOG_DIR: join(runDir, "logs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let relayLog = "";
  relay.stdout.on("data", (d) => {
    if (relayLog.length < 32000) relayLog += d.toString();
  });
  relay.stderr.on("data", (d) => {
    if (relayLog.length < 32000) relayLog += d.toString();
  });

  let context = null;
  const close = async () => {
    try { await context?.close(); } catch {}
    try { relay.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 80));
    try { if (relay.exitCode === null) relay.kill("SIGKILL"); } catch {}
    if (extProxy) await extProxy.close().catch(() => {});
    if (clientProxy) await clientProxy.close().catch(() => {});
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
    if (ephemeral) await rm(buildDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    await waitFor(async () => (await fetch(`http://127.0.0.1:${relayPort}/`)).ok, 10000);

    const profileDir = join(runDir, "profile");
    await mkdir(profileDir, { recursive: true });
    context = await chromium.launchPersistentContext(profileDir, {
      channel: "chromium",
      headless: !headed,
      viewport,
      serviceWorkers,
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });

    const page = context.pages()[0] || (await context.newPage());
    if (startUrl && startUrl !== "about:blank") {
      await page.goto(startUrl, { waitUntil: "domcontentloaded" });
    }

    // Wait for extension service worker and connection to relay
    if (!context.serviceWorkers().length) {
      await context.waitForEvent("serviceworker", { timeout: 10000 }).catch(() => {});
    }

    const sdkModule = await import(`file://${join(buildDir, "server/sdk.js")}?v=${Date.now()}`);
    const request = sdkModule.createTransport({
      url: `http://127.0.0.1:${clientPort}`,
      remoteDeviceId: "",
    });
    const browser = sdkModule.createBrowser({ request, sessionId: `bench-${sha}` });

    await waitFor(async () => {
      const dbg = await request("GET", "/api/debug");
      return dbg.connected && dbg.executor;
    }, 15000);

    const chromeVersion = context.browser()?.version() || "unknown";
    const pkg = JSON.parse(await readFile(join(buildDir, "package.json"), "utf8"));

    // Locate Chromium root PID via ps matching our unique profileDir
    const getBrowserRssMb = () => {
      try {
        const out = execFileSync("ps", ["-axo", "pid=,rss=,command="], { encoding: "utf8" });
        let totalKb = 0;
        let procs = 0;
        for (const line of out.split("\n")) {
          if (!line.includes(profileDir)) continue;
          const m = line.trim().match(/^(\d+)\s+(\d+)\s+/);
          if (m) {
            totalKb += Number(m[2]);
            procs++;
          }
        }
        return { rssMb: Math.round((totalKb / 1024) * 10) / 10, processCount: procs };
      } catch {
        return { rssMb: null, processCount: 0 };
      }
    };

    const sampleMemory = () => {
      const relayRssMb = getProcessTreeRssMb(relay.pid);
      const browserMem = getBrowserRssMb();
      return {
        relayRssMb,
        browserAndExtensionRssMb: browserMem.rssMb,
        browserProcessCount: browserMem.processCount,
        totalRssMb:
          relayRssMb != null && browserMem.rssMb != null
            ? Math.round((relayRssMb + browserMem.rssMb) * 10) / 10
            : null,
      };
    };

    return {
      buildDir,
      sha,
      packageVersion: pkg.version,
      chromeVersion,
      nodeVersion: process.version,
      relayPort,
      clientPort,
      extensionConnectPort,
      rttMs,
      clientRttMs,
      context,
      page,
      browser,
      request,
      sdkModule,
      sampleMemory,
      waitForTab: async (urlMatch) =>
        waitFor(async () => {
          const tabs = await browser.tabs();
          return tabs.find((t) => (typeof urlMatch === "function" ? urlMatch(t) : t.url.includes(urlMatch)));
        }, 10000),
      close,
      relayLog: () => relayLog,
    };
  } catch (err) {
    await close();
    throw new Error(`setupBenchEnv(${gitRef}) failed: ${err.message}\n${relayLog.slice(-2000)}`);
  }
}
