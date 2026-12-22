// The direct commands on a real page: what they say they did
// must be what the page got.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { deriveRouteId } from "../server/remote-protocol.js";
import { createTransport } from "../server/sdk.js";
import { setupBrowser, waitFor } from "./helpers/real-browser.mjs";

const options = { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 60000 };

// A form that really posts to a local server, which counts what arrives.
async function formSite(t) {
  const posts = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    if (req.method === "POST") posts.push(new URLSearchParams(body).get("q"));
    res.setHeader("Content-Type", "text/html");
    res.end(`<title>${req.method === "POST" ? "Sent" : "Form"}</title><form method="post" action="/sent"><input id="q" name="q" value="old words"><textarea id="note">first line</textarea></form><p id="rich" contenteditable>old text</p><p id="rest">rest of the page</p>
      <script>window.keys=[];for(const type of ["keydown","keypress","keyup"])addEventListener(type,(e)=>keys.push([type,e.key,e.isTrusted]),true)</script>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { posts, url: `http://127.0.0.1:${server.address().port}/` };
}

// Remote control runs these commands in the extension instead of the relay.
async function remoteRequest(t, env) {
  const free = createServer();
  await new Promise((r) => free.listen(0, "127.0.0.1", r));
  const port = free.address().port, remoteHost = `http://127.0.0.1:${port}`;
  await new Promise((r) => free.close(r));
  const hub = spawn(process.execPath, ["server/hub-server.js"], { cwd: new URL("..", import.meta.url), env: { ...process.env, BROWSER_RELAY_HUB_PORT: String(port) }, stdio: "ignore" });
  t.after(() => hub.kill("SIGTERM"));
  await waitFor(async () => (await fetch(`${remoteHost}/v1/health`)).ok);
  const secret = randomBytes(24).toString("base64url"), remoteDeviceId = `br-${secret}`;
  await env.worker.evaluate((config) => chrome.storage.local.set(config), { remoteControlEnabled: true, remoteHost, remoteRouteId: deriveRouteId(secret), remoteSecret: secret, remoteDeviceId });
  const popup = await env.context.newPage();
  await popup.goto(env.worker.url().replace("/background.js", "/popup.html"));
  assert.equal((await popup.evaluate(() => chrome.runtime.sendMessage({ type: "enableRemoteControl" }))).connected, true);
  await popup.close();
  await env.page.bringToFront();
  return createTransport({ remoteDeviceId, remoteHost });
}

for (const executor of ["relay", "remote"]) {
  test(`type with clear replaces what a field holds (${executor})`, options, async (t) => {
    const env = await setupBrowser(), site = await formSite(t);
    t.after(env.close);
    const { page, tab: { id: tabId } } = env;
    const request = executor === "remote" ? await remoteRequest(t, env) : env.request;
    await page.goto(site.url);
    const value = (selector) => page.locator(selector).evaluate((el) => el.value ?? el.textContent);
    for (const selector of ["#q", "#note", "#rich"]) {
      await request("POST", "/api/type", { tabId, selector, text: "new", clear: true });
      assert.equal(await value(selector), "new", selector);
    }
    await request("POST", "/api/type", { tabId, selector: "#q", text: "", clear: true });
    assert.equal(await value("#q"), "");
    // Without clear the text is added, and clear takes nothing outside its field.
    await request("POST", "/api/type", { tabId, selector: "#note", text: "er" });
    assert.match(await value("#note"), /^(newer|ernew)$/);
    assert.equal(await value("#rest"), "rest of the page");
    assert.deepEqual(site.posts, []);
  });

  test(`Enter submits a real form once, by type and by key (${executor})`, options, async (t) => {
    const env = await setupBrowser(), site = await formSite(t);
    t.after(env.close);
    const { page, tab: { id: tabId } } = env;
    const request = executor === "remote" ? await remoteRequest(t, env) : env.request;
    const sent = async () => { await waitFor(async () => (await page.title()) === "Sent"); return site.posts.splice(0); };
    await page.goto(site.url);
    await request("POST", "/api/type", { tabId, selector: "#q", text: "typed", clear: true, submit: true });
    assert.deepEqual(await sent(), ["typed"]);
    await page.goto(site.url);
    await page.fill("#q", "pressed");
    await request("POST", "/api/key", { tabId, key: "Enter" });
    assert.deepEqual(await sent(), ["pressed"]);
    // In a text area Enter is a new line, and the page sees a normal key press.
    await page.goto(site.url);
    await page.fill("#note", "one");
    await page.evaluate(() => { keys.length = 0; });
    await request("POST", "/api/key", { tabId, key: "Enter" });
    assert.equal(await page.inputValue("#note"), "one\n");
    assert.deepEqual(await page.evaluate(() => keys), [["keydown", "Enter", true], ["keypress", "Enter", true], ["keyup", "Enter", true]]);
    // A page that handles Enter itself still decides.
    await page.evaluate(() => { document.querySelector("#q").onkeydown = (e) => e.preventDefault(); });
    await page.focus("#q");
    await request("POST", "/api/type", { tabId, selector: "#q", text: "x", submit: true });
    await request("POST", "/api/key", { tabId, key: "Enter" });
    assert.equal(await page.title(), "Form");
    assert.deepEqual(site.posts, []);
  });
}
