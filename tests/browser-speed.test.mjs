// Real-extension guards for the default-path speed work: each faster path must
// keep the exact result or readiness promise of the slower one it replaced.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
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

// Small site whose pages finish at different, known moments.
async function site(t) {
  const pages = {
    "/plain": "<title>Plain</title><h1>Plain</h1>",
    "/fetches": "<title>Loading</title><p id=o></p><script>fetch('/slow?ms=220').then(r=>r.text()).then(x=>{o.textContent=x;document.title='Fetched'})</script>",
    "/chain": "<title>Loading</title><p id=o></p><script>addEventListener('load',()=>setTimeout(()=>fetch('/slow?ms=90').then(r=>r.text()).then(x=>setTimeout(()=>{o.textContent=x;document.title='Chained'},50)),60))</script>",
    "/redirect": "<title>Old</title><script>addEventListener('load',()=>setTimeout(()=>location.replace('/plain'),40))</script>",
    "/busy": "<title>Busy</title><p id=o></p><script>let n=0;setInterval(()=>{o.textContent=++n},25)</script>",
    "/router": "<title>Home</title><script>onhashchange=()=>setTimeout(()=>{document.title='View '+location.hash},50)</script>",
  };
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/slow") return setTimeout(() => res.end("late data"), Number(u.searchParams.get("ms")));
    res.setHeader("Content-Type", "text/html");
    if (u.pathname === "/drip") { res.write("<title>Half</title><p>first half</p>"); return setTimeout(() => res.end("<p id=end>second half</p><script>document.title='Whole'</script>"), 200); }
    res.end(pages[u.pathname] || "<title>None</title>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test("navigate returns once the page has settled, and never before", options, async (t) => {
  const base = await site(t);
  // Real hidden tabs: relay-created tabs stay in the background.
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/plain` });
  await env.page.bringToFront();
  for (const target of [env.tab.id, tabId]) {
    const hidden = target === tabId;
    const go = async (path) => { const at = Date.now(); const r = await env.request("POST", "/api/navigate", { tabId: target, url: path.startsWith("http") ? path : base + path }); return { ...r, ms: Date.now() - at }; };
    const read = async (expression) => (await env.request("POST", "/api/eval", { tabId: target, expression })).result.value;
    const plain = await go("/plain");
    assert.equal(plain.title, "Plain"); assert.equal(plain.url, `${base}/plain`); assert(plain.loaderId);
    assert(plain.ms < 450, `plain page took ${plain.ms} ms`);
    assert.equal(await read("document.visibilityState"), hidden ? "hidden" : "visible");
    // Chromium delays timers in hidden tabs by up to a second, so pages that
    // finish on a timer were never ready within the old 500 ms there either.
    for (const [path, title] of [["/fetches", "Fetched"], ["/drip", "Whole"], ...(hidden ? [] : [["/chain", "Chained"]])]) {
      const r = await go(path);
      assert.equal(r.title, title, `${path} returned before it finished`);
      assert.equal(await read("document.title"), title);
    }
    const busy = hidden ? null : await go("/busy");
    if (busy) { assert.equal(busy.title, "Busy"); assert(busy.ms >= 480, `a page that never goes quiet returned after ${busy.ms} ms`); }
    const dead = await go("http://127.0.0.1:9/");
    assert.match(dead.errorText, /ERR_/); assert(dead.ms >= 480);
    if (hidden) continue;
    const moved = await go("/redirect");
    assert.equal(moved.url, `${base}/plain`); assert.equal(moved.title, "Plain");
    await go("/router");
    const view = await go("/router#two");
    assert.equal(view.title, "View #two");
  }
});
