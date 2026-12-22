#!/usr/bin/env node
// Repro 1: CLI loopback HTTP client edge cases + Node 26 exec failure on live vs candidate.
import http from "node:http";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { materializeBuild } from "../../../bench/lib/env.mjs";
import { createTransport } from "../../../server/sdk.js";

async function testHttpClient() {
  console.log("=== 1. CLI HTTP client (oneShot=true vs oneShot=false) ===");
  const results = [];
  const check = async (name, fn) => {
    const row = { name };
    for (const oneShot of [false, true]) {
      try {
        row[oneShot ? "loopback" : "nodeHttp"] = await fn(oneShot);
      } catch (e) {
        row[oneShot ? "loopback" : "nodeHttp"] = `ERR(${e.code || e.name}: ${e.message})`;
      }
    }
    results.push(row);
    console.log(JSON.stringify(row));
  };

  // Truncated response where Content-Length is NOT the last header (standard Node ordering)
  {
    const srv = net.createServer((s) => {
      s.once("data", () => {
        s.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 50\r\nDate: Tue, 22 Dec 2026 20:00:00 GMT\r\nConnection: close\r\n\r\n{\"ok\":true}");
        s.end();
      });
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();
    await check("truncated-CL-not-last", async (oneShot) => {
      const t = createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot });
      return await t("GET", "/api/tabs", undefined, { timeoutMs: 2000 });
    });
    srv.close();
  }

  // Chunked response (e.g., local reverse proxy or non-CL HTTP/1.1 server)
  {
    const srv = net.createServer((s) => {
      s.once("data", () => {
        s.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n{\"ok\":true}\r\n0\r\n\r\n");
        s.end();
      });
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();
    await check("chunked-reply", async (oneShot) => {
      const t = createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot });
      return await t("GET", "/api/tabs", undefined, { timeoutMs: 2000 });
    });
    srv.close();
  }

  // Large 12 MB reply (oversized screenshot JSON)
  {
    const payload = JSON.stringify({ ok: true, data: "A".repeat(12 * 1024 * 1024) });
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();
    await check("large-12MB", async (oneShot) => {
      const t = createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot });
      const r = await t("GET", "/api/screenshot", undefined, { timeoutMs: 10000 });
      return { ok: r.ok, len: r.data.length };
    });
    srv.close();
  }

  // Error replies (403, 500) + timeout + pre-aborted signal
  {
    const srv = http.createServer((req, res) => {
      if (req.url === "/err403") {
        const b = JSON.stringify({ ok: false, code: "origin_denied", message: "denied" });
        res.writeHead(403, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(b) });
        return res.end(b);
      }
      if (req.url === "/err500") {
        const b = JSON.stringify({ ok: false, code: "internal_error", message: "boom" });
        res.writeHead(500, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(b) });
        return res.end(b);
      }
      // /hang never replies
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();
    await check("error-403", (oneShot) => createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot })("GET", "/err403"));
    await check("error-500", (oneShot) => createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot })("GET", "/err500"));
    await check("timeout-150ms", (oneShot) => createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot })("GET", "/hang", undefined, { timeoutMs: 150 }));
    await check("pre-aborted", (oneShot) => {
      const ac = new AbortController();
      ac.abort(new Error("already aborted"));
      return createTransport({ url: `http://127.0.0.1:${port}`, remoteDeviceId: "", oneShot })("GET", "/err403", undefined, { signal: ac.signal });
    });
    srv.closeAllConnections?.();
    srv.close();
  }

  // IPv6 [::1] and localhost against IPv6-only and IPv4-only servers
  {
    const srv6 = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 11 });
      res.end("{\"ok\":true}");
    });
    await new Promise((r) => srv6.listen(0, "::1", r));
    const p6 = srv6.address().port;
    await check("ipv6-bracket", (oneShot) => createTransport({ url: `http://[::1]:${p6}`, remoteDeviceId: "", oneShot })("GET", "/api/tabs", undefined, { timeoutMs: 2000 }));
    await check("ipv6-localhost", (oneShot) => createTransport({ url: `http://localhost:${p6}`, remoteDeviceId: "", oneShot })("GET", "/api/tabs", undefined, { timeoutMs: 2000 }));
    srv6.close();

    const srv4 = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 11 });
      res.end("{\"ok\":true}");
    });
    await new Promise((r) => srv4.listen(0, "127.0.0.1", r));
    const p4 = srv4.address().port;
    await check("ipv4-localhost", (oneShot) => createTransport({ url: `http://localhost:${p4}`, remoteDeviceId: "", oneShot })("GET", "/api/tabs", undefined, { timeoutMs: 2000 }));
    srv4.close();
  }

  // Auth header forwarding on loopback remoteHost
  {
    let seenAuth = null;
    const srv = http.createServer((req, res) => {
      seenAuth = req.headers.authorization || null;
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 11 });
      res.end("{\"ok\":true}");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();
    await check("auth-header-loopback-remote", async (oneShot) => {
      seenAuth = null;
      await createTransport({ url: `http://127.0.0.1:${port}`, remoteHost: `http://127.0.0.1:${port}`, remoteDeviceId: "br-abcdefghijklmnopqrstuvwx", oneShot })("GET", "/api/tabs");
      return { authorization: seenAuth };
    });
    srv.close();
  }
}

async function testNode26Exec() {
  console.log("\n=== 2. exec / runtime-worker.js on Node 24 vs Node 26 (live 31569c3 vs mine) ===");
  for (const [label, ref] of [["live", "31569c3"], ["mine", "WORKTREE"]]) {
    const { buildDir, sha, ephemeral } = await materializeBuild(ref);
    try {
      for (const [nodeLabel, nodeBin] of [["node24", "/usr/local/bin/node"], ["node26", "/opt/homebrew/bin/node"]]) {
        const res = spawnSync(nodeBin, ["--test", join(buildDir, "tests/runtime.test.mjs")], { cwd: buildDir, encoding: "utf8", timeout: 20000 });
        const summary = res.stdout.split("\n").filter((l) => /^ℹ (tests|pass|fail)|TypeError|Cannot read|runtime\._domain/.test(l) || /TypeError/.test(l)).slice(0, 6);
        const errLine = (res.stderr + "\n" + res.stdout).split("\n").find((l) => /TypeError.*_domain|Cannot read properties of undefined/.test(l)) || "";
        console.log(`${label}(${sha}) ${nodeLabel}: exit=${res.status} ${summary.join(" | ")} ${errLine.trim()}`);
      }
    } finally {
      if (ephemeral) await rm(buildDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

await testHttpClient();
await testNode26Exec();
