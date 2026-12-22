// Real-extension guards for the default-path speed work: each faster path must
// keep the exact result or readiness promise of the slower one it replaced.
import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./helpers/real-browser.mjs";
import { readPng } from "../bench/opus56/png.mjs";

const options = { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 60000 };
const differing = (a, b) => { let n = 0; for (let y = 0; y < a.height; y += 3) for (let x = 0; x < a.width; x += 3) if (a.at(x, y).join() !== b.at(x, y).join()) n++; return n; };

test("screenshots: fast encoding is lossless on every default route", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  await page.evaluate(() => {
    document.body.innerHTML = '<canvas id="c" width="900" height="700" style="display:block"></canvas><div style="height:900px;background:linear-gradient(#036,#fc6)"></div>';
    const x = document.getElementById("c").getContext("2d"), im = x.createImageData(900, 700);
    for (let i = 0; i < 900 * 700; i++) im.data.set([(i * 31) & 255, (i * 17) & 255, (i >> 5) & 255, 255], i * 4);
    x.putImageData(im, 0, 0);
  });
  // Reference: Chromium's default encoder, straight from the browser.
  const cdp = await env.context.newCDPSession(page);
  // The activity glow tints the window edges while a command runs, so compare
  // only the part of the canvas well inside them.
  const reference = async (params = {}) => readPng((await cdp.send("Page.captureScreenshot", { format: "png", ...params })).data);
  const full = { captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: 1616, scale: 1 } };
  const inner = (p) => ({ width: 700, height: 500, at: (x, y) => p.at(x + 120, y + 120) });
  const base = inner(await reference());
  for (const [name, take] of [
    ["direct GET", async () => (await request("GET", `/api/screenshot?tabId=${tabId}`)).data],
    ["direct POST", async () => (await request("POST", "/api/screenshot", { tabId })).data],
    ["observe", async () => (await request("POST", "/api/observe", { tabId, mode: "screenshot" })).data],
  ]) {
    const shot = readPng(await take());
    assert.equal(differing(inner(shot), base), 0, `${name}: pixels differ`);
  }
  const wholePage = await request("GET", `/api/screenshot?tabId=${tabId}&fullPage=true`);
  assert.equal(wholePage.strategy, "fullPageClip");
  assert.equal(readPng(wholePage.data).height, wholePage.height);
  assert.equal(differing(inner(readPng(wholePage.data)), inner(await reference({ ...full, clip: { ...full.clip, height: wholePage.height } }))), 0);
});

test("a screenshot after an action shows a render that lands two animation frames later", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab } = env;
  await page.evaluate(() => {
    document.body.innerHTML = '<button id="go">Go</button><div id="box" style="margin:100px;width:500px;height:500px"></div>';
    document.getElementById("go").onclick = () => { const ink = window.ink; requestAnimationFrame(() => requestAnimationFrame(() => { document.getElementById("box").style.background = ink; })); };
  });
  for (let i = 0; i < 15; i++) {
    const ink = [20 + (i * 41) % 200, 20 + (i * 67) % 200, 20 + (i * 97) % 200];
    await page.evaluate((c) => { window.ink = `rgb(${c})`; }, ink);
    const r = await request("POST", "/api/actions", { tabId: tab.id, observe: "screenshot", actions: [{ type: "click", target: { selector: "#go" } }] });
    const px = readPng(r.task.observation.data).at(350, 400).slice(0, 3);
    assert(px.every((v, k) => Math.abs(v - ink[k]) < 12), `run ${i}: got ${px}, wanted ${ink}`);
  }
});
