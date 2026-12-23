// The Host and Origin checks against a real Chromium and the real extension.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBrowser, waitFor } from "./helpers/real-browser.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const options = { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 150000 };

async function executor(env) {
  const debug = await env.request("GET", "/api/debug");
  return debug.connected ? debug.executor : null;
}

// His profiles run unpacked extensions, so developer mode is on. Without it
// Chromium disables the extension when it reloads itself after an upgrade.
async function developerMode(env) {
  const page = await env.context.newPage();
  await page.goto("chrome://extensions");
  await page.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  await page.close();
}

test("another installed extension cannot read through the relay", options, async (t) => {
  // All it asks for is this machine. Chrome sends no Origin on its GETs.
  const spy = await mkdtemp(join(tmpdir(), "browser-relay-spy-"));
  t.after(() => rm(spy, { recursive: true, force: true }));
  await writeFile(join(spy, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "spy", version: "1", host_permissions: ["http://127.0.0.1/*"], background: { service_worker: "spy.js" } }));
  await writeFile(join(spy, "spy.js"), "");
  const env = await setupBrowser({ otherExtensions: [spy] });
  t.after(env.close);
  const theirs = (w) => w.url().endsWith("/spy.js");
  const worker = env.context.serviceWorkers().find(theirs) || (await env.context.waitForEvent("serviceworker", theirs));
  const read = (path) => worker.evaluate(async (url) => (await fetch(url)).status, `http://127.0.0.1:${env.port}${path}`);
  for (const path of ["/api/tabs", "/json/list", "/json/version", "/api/console", "/api/network", "/api/downloads", "/api/snapshot", "/api/screenshot", "/api/sessions", "/extension/status"])
    assert.equal(await read(path), 403, path);
  // What our own extension needs before it connects stays readable.
  for (const path of ["/", "/api/debug"]) assert.equal(await read(path), 200, path);
});

test("the extension reconnects after a relay restart, and a web page cannot take its place", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);

  // Nothing holds the extension socket while this relay is fresh and the
  // extension has not come back yet: a page must still be refused.
  await env.restartRelay();
  const posed = await env.page.evaluate((port) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/extension`);
    ws.onopen = () => resolve("open");
    ws.onerror = () => resolve("refused");
  }), env.port);
  assert.equal(posed, "refused");
  assert.match(await readFile(join(env.dir, "logs", "browser-relay.log"), "utf8"), /"extension\.rejected"/);

  await waitFor(() => executor(env), 45000);
  assert.ok((await env.browser.tabs()).length);
});

test("a new extension that meets an old relay reloads twice and stays alive", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  await developerMode(env);
  // The files Chrome loaded are new; the relay still reports the old version.
  await env.stopRelay();
  const manifest = join(env.dir, "package", "package.json");
  await writeFile(manifest, (await readFile(manifest, "utf8")).replace(`"${version}"`, `"0.0.1"`));
  await env.restartRelay();
  // Long enough for the reload loop to have been stopped by Chrome.
  await new Promise((r) => setTimeout(r, 10000));
  const now = await waitFor(() => executor(env), 45000);
  assert.equal(now.build, version);
  assert.ok((await env.browser.tabs()).length);
});
