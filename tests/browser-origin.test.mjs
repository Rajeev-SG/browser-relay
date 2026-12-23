// The Host and Origin checks against a real Chromium and the real extension.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupBrowser, waitFor } from "./helpers/real-browser.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const options = { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 150000 };
// The last release without these checks: what Chrome still runs right after an upgrade.
const OLD = "48d49eb";

async function executor(env) {
  const debug = await env.request("GET", "/api/debug");
  return debug.connected ? debug.executor : null;
}

async function oldPackage(t) {
  const dir = await mkdtemp(join(tmpdir(), "browser-relay-old-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tar = execFileSync("git", ["archive", OLD, "package.json", "server", "extension"], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  return dir;
}
// His profiles run unpacked extensions, so developer mode is on. Without it
// Chromium disables the extension when it reloads itself after an upgrade.
async function developerMode(env) {
  const page = await env.context.newPage();
  await page.goto("chrome://extensions");
  await page.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  await page.close();
}

const haveOld = () => {
  try { execFileSync("git", ["cat-file", "-e", `${OLD}^{commit}`], { cwd: root, stdio: "ignore" }); return true; }
  catch { return false; }
};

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

test("an old extension still connects to the new relay", { ...options, skip: options.skip || !haveOld() }, async (t) => {
  const env = await setupBrowser({ source: await oldPackage(t) });
  t.after(env.close);
  // Only the server code is upgraded. package.json keeps the old version number
  // so the extension does not try to reload itself and stays old.
  await env.stopRelay();
  await rm(join(env.dir, "package", "server"), { recursive: true });
  await cp(join(root, "server"), join(env.dir, "package", "server"), { recursive: true });
  await env.restartRelay();
  const now = await waitFor(() => executor(env), 60000);
  assert.match(now.build, /-rg\.6$/);
  assert.ok((await env.browser.tabs()).length);
  // Prove it is the new code answering.
  const refused = await fetch(`http://127.0.0.1:${env.port}/api/debug`, { headers: { origin: `chrome-extension://${"a".repeat(32)}` } });
  assert.equal(refused.status, 403);
});

test("an upgrade in place brings the running extension to the new version", { ...options, skip: options.skip || !haveOld() }, async (t) => {
  const env = await setupBrowser({ source: await oldPackage(t) });
  t.after(env.close);
  await developerMode(env);
  assert.match((await executor(env)).build, /-rg\.6$/);
  await env.stopRelay();
  await env.install(root);
  await env.restartRelay();
  await waitFor(async () => {
    const now = await executor(env);
    return now?.build === version && now;
  }, 90000);
  assert.ok((await env.browser.tabs()).length);
});
