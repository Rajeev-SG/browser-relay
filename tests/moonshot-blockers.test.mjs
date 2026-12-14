import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startRelay(t, extraEnv = {}) {
  const port = await getFreePort();
  const child = spawn(process.execPath, ["server/relay-server.js"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      BROWSER_RELAY_HOST: "127.0.0.1",
      BROWSER_RELAY_PORT: String(port),
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (c) => (output += c.toString()));
  child.stderr.on("data", (c) => (output += c.toString()));
  t.after(() => {
    if (!child.killed) child.kill("SIGTERM");
  });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`);
      if (r.ok) return { port, child, output: () => output };
    } catch {}
    await delay(25);
  }
  throw new Error(`Relay failed to start on ${port}\n${output}`);
}

async function connectFakeExtension(t, port, handler = () => ({ ok: true })) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/extension`);
  await once(ws, "open");
  t.after(() => ws.close());
  ws.send(
    JSON.stringify({
      method: "BrowserRelay.hello",
      params: {
        protocolVersion: 2,
        extensionVersion: "1.5.4-rg.2",
        build: "1.5.4-rg.2",
        runtimeId: "rt-test",
        features: ["batch", "actions", "observe"],
      },
    }),
  );
  const commands = [];
  ws.on("message", async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.method === "ping") return ws.send(JSON.stringify({ method: "pong" }));
    if (typeof msg.id === "number" && msg.method === "forwardCDPCommand") {
      commands.push(msg.params);
      try {
        const result = await handler(msg.params);
        ws.send(JSON.stringify({ id: msg.id, result }));
      } catch (err) {
        ws.send(JSON.stringify({ id: msg.id, error: { message: err.message, code: err.code || "err", status: err.status || 500 } }));
      }
    }
  });
  // Wait until hello is processed
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    const r = await fetch(`http://127.0.0.1:${port}/api/debug`).then((x) => x.json());
    if (r.executor?.protocolVersion === 2) break;
    await delay(15);
  }
  return { ws, commands };
}

test("Blocker 1: rejects untrusted browser Origin and non-JSON Content-Type on /api/batch and automation writes before dispatch", async (t) => {
  const relay = await startRelay(t);
  const ext = await connectFakeExtension(t, relay.port);

  const batchPayload = JSON.stringify({
    requests: [{ method: "POST", path: "/api/observe", body: { tabId: "t_AAAAAAAAAA" } }],
  });
  const actionsPayload = JSON.stringify({
    tabId: "t_AAAAAAAAAA",
    actions: [{ type: "click", target: { selector: "#go" } }],
  });

  // 1. Untrusted web Origin on /api/batch -> 403, zero dispatch
  const rEvilBatch = await fetch(`http://127.0.0.1:${relay.port}/api/batch`, {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: batchPayload,
  });
  assert.equal(rEvilBatch.status, 403);
  assert.equal((await rEvilBatch.json()).code, "untrusted_origin");

  // 2. Null Origin (sandboxed iframe / file:) on /api/actions -> 403, zero dispatch
  const rNullActions = await fetch(`http://127.0.0.1:${relay.port}/api/actions`, {
    method: "POST",
    headers: { Origin: "null", "Content-Type": "application/json" },
    body: actionsPayload,
  });
  assert.equal(rNullActions.status, 403);
  assert.equal((await rNullActions.json()).code, "untrusted_origin");

  // 3. Cross-site Sec-Fetch-Site without trusted extension Origin -> 403
  const rCrossSite = await fetch(`http://127.0.0.1:${relay.port}/api/batch`, {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
    body: batchPayload,
  });
  assert.equal(rCrossSite.status, 403);
  assert.equal((await rCrossSite.json()).code, "untrusted_origin");

  // 4. CORS simple-request text/plain media type on /api/batch -> 415, zero dispatch
  const rTextBatch = await fetch(`http://127.0.0.1:${relay.port}/api/batch`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: batchPayload,
  });
  assert.equal(rTextBatch.status, 415);
  assert.equal((await rTextBatch.json()).code, "unsupported_media_type");

  // 5. Missing Content-Type on automation write /api/actions -> 415, zero dispatch
  const rNoCt = await fetch(`http://127.0.0.1:${relay.port}/api/actions`, {
    method: "POST",
    body: actionsPayload,
  });
  assert.equal(rNoCt.status, 415);
  assert.equal((await rNoCt.json()).code, "unsupported_media_type");

  // Crucial: none of the rejected requests reached the extension
  assert.equal(ext.commands.length, 0);

  // 6. Trusted local client (no Origin + application/json) and chrome-extension Origin still succeed
  const rTrusted = await fetch(`http://127.0.0.1:${relay.port}/api/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: batchPayload,
  });
  assert.equal(rTrusted.status, 200);
  const rExt = await fetch(`http://127.0.0.1:${relay.port}/api/actions`, {
    method: "POST",
    headers: { Origin: "chrome-extension://abcdefghijklmnop", "Content-Type": "application/json" },
    body: actionsPayload,
  });
  assert.equal(rExt.status, 200);
  assert.equal(ext.commands.length, 2);
});
