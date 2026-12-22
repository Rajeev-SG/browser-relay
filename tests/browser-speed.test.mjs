// Real-extension guards for the default-path speed work: each faster path must
// keep the exact result or readiness promise of the slower one it replaced.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { setupBrowser, waitFor } from "./helpers/real-browser.mjs";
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

test("a big screenshot stays under a limit that Chromium's slow encoder fits, on every local route", options, async (t) => {
  const env = await setupBrowser({ viewport: { width: 2560, height: 1600 } });
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id, cdp = await env.context.newCDPSession(page);
  const words = Array.from({ length: 13000 }, (_, i) => `word${(i * 7919) % 9973}`).join(" ");
  const pages = {
    photo: () => {
      document.body.style.margin = 0;
      document.body.innerHTML = '<canvas id="c" width="2560" height="1600" style="display:block"></canvas>';
      const x = document.getElementById("c").getContext("2d"), im = x.createImageData(2560, 1600), d = im.data;
      let s = 1; const grain = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 16) % 7;
      for (let y = 0, i = 0; y < 1600; y++) for (let X = 0; X < 2560; X++, i += 4) { const n = grain(); d[i] = 128 + 90 * Math.sin(X / 170 + y / 310) + n; d[i + 1] = 120 + 80 * Math.sin(X / 230 - y / 190) + n; d[i + 2] = 110 + 70 * Math.cos(X / 140 + y / 260) + n; d[i + 3] = 255; }
      x.putImageData(im, 0, 0);
    },
    "text on a gradient": (text) => {
      document.body.style = "margin:0;height:1600px;overflow:hidden;font:11px/1.3 sans-serif;background:linear-gradient(120deg,#036,#fc6 60%,#a3c)";
      document.body.textContent = text;
    },
  };
  const take = async (params) => (await cdp.send("Page.captureScreenshot", { format: "png", ...params })).data, bytes = (data) => Buffer.byteLength(data, "base64");
  for (const [name, counted] of [["photo", 1], ["text on a gradient", 4 / 3]]) {
    await page.evaluate(pages[name], words);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // The case that matters: a 5 MB limit, on the file or on its base64, that
    // only the slow encoder's image fits.
    const [slow, fast] = [bytes(await take()) * counted, bytes(await take({ optimizeForSpeed: true })) * counted];
    assert(slow < 5e6 && fast > 5e6, `${name}: slow ${slow}, fast ${fast}`);
    const references = {};
    for (const [route, call] of [
      ["direct", () => request("GET", `/api/screenshot?tabId=${tabId}`)],
      ["direct full page", () => request("POST", "/api/screenshot", { tabId, fullPage: true })],
      ["observe", () => request("POST", "/api/observe", { tabId, mode: "screenshot" })],
      ["actions", async () => (await request("POST", "/api/actions", { tabId, observe: "screenshot", actions: [{ type: "move", x: 5, y: 5 }] })).task.observation],
    ].slice(name === "photo" ? 0 : 2)) {
      const shot = await call(), size = bytes(shot.data), got = readPng(shot.data), { width, height } = got;
      const wanted = (references[height] ||= await take(shot.fullPage ? { captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } } : {}).then((data) => ({ ...readPng(data), size: bytes(data) })));
      assert(size < wanted.size * 1.1 && (size * counted < 5e6 || wanted.size * counted >= 5e6), `${name}, ${route}: ${size} bytes, slow encoder ${wanted.size}`);
      if (shot.bytes !== undefined) assert.equal(shot.bytes, size);
      let off = 0; // away from the edges, which our activity glow tints
      for (let y = 200; y < 1200; y += 7) for (let x = 200; x < 2360; x += 11) if (got.at(x, y).join() !== wanted.at(x, y).join()) off++;
      assert.equal(off, 0, `${name}, ${route}: pixels differ`);
    }
  }
});

test("a screenshot after an action shows a render that lands two or four animation frames later", options, async (t) => {
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { page, request, tab } = env;
  await page.bringToFront();
  await page.evaluate(() => {
    document.body.innerHTML = '<button id="go">Go</button><div id="box" style="margin:100px;width:500px;height:500px"></div>';
    document.getElementById("go").onclick = () => { let left = window.late; const step = () => (left-- ? requestAnimationFrame(step) : (document.getElementById("box").style.background = window.ink)); step(); };
  });
  for (let i = 0; i < 24; i++) {
    const ink = [20 + (i * 41) % 200, 20 + (i * 67) % 200, 20 + (i * 97) % 200], late = i % 2 ? 4 : 2;
    await page.evaluate(([c, n]) => { window.ink = `rgb(${c})`; window.late = n; }, [ink, late]);
    const r = await request("POST", "/api/actions", { tabId: tab.id, observe: "screenshot", actions: [{ type: "click", target: { selector: "#go" } }] });
    const png = readPng(r.task.observation.data), dpr = r.task.observation.viewport.dpr;
    const px = png.at(350 * dpr, 300 * dpr).slice(0, 3);
    assert(px.every((v, k) => Math.abs(v - ink[k]) < 12), `run ${i}, ${late} frames late: got ${px}, wanted ${ink}`);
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

test("navigate gives the page its full settle time by default: late renders, fetches and redirects are done", options, async (t) => {
  const hydrate = (ms) => `<title>Shell</title><button id=act onclick="hit='wrong'">Go</button><script>addEventListener('load',()=>setTimeout(()=>{document.title='Ready';act.outerHTML='<button id=act onclick="hit=\\'right\\'">Go</button>'},${ms}))</script>`;
  const pages = {
    "/render?150": hydrate(150), "/render?250": hydrate(250), "/done": "<title>Done</title>", "/data": "late data",
    "/redirect": "<title>Start</title><script>addEventListener('load',()=>setTimeout(()=>location.replace('/done'),150))</script>",
    "/fetch": "<title>Shell</title><script>addEventListener('load',()=>setTimeout(()=>fetch('/data').then(r=>r.text()).then(x=>{document.title=x}),150))</script>",
  };
  const server = createServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(pages[req.url] || "<title>None</title>"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab: { id: tabId } } = env;
  for (const [path, title, end = path] of [["/render?150", "Ready"], ["/render?250", "Ready"], ["/redirect", "Done", "/done"], ["/fetch", "late data"]]) {
    const at = Date.now(), r = await request("POST", "/api/navigate", { tabId, url: base + path });
    assert.deepEqual([r.title, r.url], [title, base + end], path);
    assert(Date.now() - at >= 490);
    if (!path.startsWith("/render")) continue;
    await request("POST", "/api/click", { tabId, selector: "#act" });
    assert.equal(await page.evaluate(() => window.hit), "right", path);
  }
});

test("navigate with returnWhenQuiet returns once the page is loaded and silent, and never before", options, async (t) => {
  const base = await site(t);
  // Real hidden tabs: relay-created tabs stay in the background.
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/plain` });
  await env.page.bringToFront();
  for (const target of [env.tab.id, tabId]) {
    const hidden = target === tabId;
    const go = async (path) => { const at = Date.now(); const r = await env.request("POST", "/api/navigate", { tabId: target, returnWhenQuiet: true, url: path.startsWith("http") ? path : base + path }); return { ...r, ms: Date.now() - at }; };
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

test("direct wait reports a DOM change at once and still catches everything polling caught", options, async (t) => {
  const base = await site(t);
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/plain` });
  await env.page.bringToFront();
  for (const target of [env.tab.id, tabId]) {
    const run = (expression) => env.request("POST", "/api/eval", { tabId: target, expression, returnByValue: true });
    const wait = (body) => env.request("POST", "/api/wait", { tabId: target, timeoutMs: 3000, ...body });
    await env.request("POST", "/api/navigate", { tabId: target, url: `${base}/plain` });
    // Appears on our own request, not on a page timer, so hidden tabs are fair.
    let appeared;
    const late = wait({ selector: "#late", pollMs: 1000 }).then((r) => ({ ...r, after: Date.now() - appeared }));
    await new Promise((r) => setTimeout(r, 150));
    appeared = Date.now();
    await run("document.body.insertAdjacentHTML('beforeend','<p id=late>here</p>')");
    const r = await late;
    assert.equal(r.matched, true); assert.equal(r.matchCount, 1); assert.equal(r.visibleCount, 1);
    assert(r.after < 200, `noticed ${r.after} ms after the change, with polling every 1000 ms`);
    // Hidden by a stylesheet; revealed without any DOM change: only polling sees it.
    await run("document.body.insertAdjacentHTML('beforeend','<style id=s>#css{display:none}</style><p id=css>css</p>')");
    const css = wait({ selector: "#css" });
    await new Promise((r) => setTimeout(r, 120));
    await run("document.getElementById('s').sheet.deleteRule(0)");
    assert.equal((await css).visibleCount, 1);
    // The watcher dies with its document; the wait carries on in the next one.
    const across = wait({ selector: "h1", state: "attached" }), gone = wait({ selector: "#o", state: "attached" });
    await across;
    await env.request("POST", "/api/navigate", { tabId: target, url: `${base}/busy` });
    assert.equal((await gone).matched, true);
    await assert.rejects(wait({ selector: "#never", timeoutMs: 300 }), (e) => e.code === "wait_timeout");
    await assert.rejects(wait({ selector: "[[" }), (e) => e.code === "invalid_selector");
  }
});

test("role wait reports a page change at once and still catches what the page cannot report", options, async (t) => {
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  const wait = (target, state = "visible", timeoutMs = 3000) => request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "wait", target, state, timeoutMs }] })
    .then((r) => ({ code: r.code || "matched", at: Date.now() }), (e) => ({ code: e.code, at: Date.now() }));
  // Start waiting, let at least one look fail, change the page, time the answer.
  const after = async (waiting, change, delay = 90) => {
    await new Promise((r) => setTimeout(r, delay));
    const at = Date.now();
    await page.evaluate(change);
    const r = await waiting;
    return { code: r.code, ms: r.at - at };
  };
  for (const hidden of [false, true]) {
    if (hidden) { const other = await env.context.newPage(); await other.bringToFront(); } else await page.bringToFront();
    await page.evaluate(() => { document.body.innerHTML = "<main id=m></main><iframe id=f srcdoc='<p>frame</p>'></iframe><div id=host></div>"; host.attachShadow({ mode: "open" }).innerHTML = "<p>shadow</p>"; });
    await waitFor(() => page.evaluate(() => !!f.contentDocument?.querySelector("p")));
    assert.equal(await page.evaluate(() => document.visibilityState), hidden ? "hidden" : "visible");
    const delays = [];
    for (let i = 0; i < 9; i++) {
      const r = await after(wait({ role: "button", name: `B${i}` }), `m.innerHTML="<button>B${i}</button>"`, 90 + i * 7);
      assert.equal(r.code, "matched"); delays.push(r.ms);
    }
    delays.sort((a, b) => a - b);
    assert(delays[4] < 22, `median ${delays[4]} ms; polling alone needs about 30`);
    assert.equal((await after(wait({ role: "button", name: "B8" }, "enabled"), "0")).code, "matched");
    assert.equal((await after(wait({ role: "button", name: "Renamed" }), "m.firstChild.firstChild.data='Renamed'")).code, "matched");
    assert.equal((await after(wait({ role: "button", name: "Renamed" }, "detached"), "m.innerHTML=''")).code, "matched");
    // Changes only polling can see.
    assert.equal((await after(wait({ role: "button", name: "In frame" }), "f.contentDocument.body.innerHTML='<button>In frame</button>'")).code, "matched");
    assert.equal((await after(wait({ role: "button", name: "In shadow" }), "host.shadowRoot.innerHTML='<button>In shadow</button>'")).code, "matched");
    // A page that never stops changing still times out, on time.
    await page.evaluate(() => { window.n = 0; window.busy = setInterval(() => { m.textContent = String(n++); }, 1); });
    const started = Date.now(), never = await wait({ role: "button", name: "Never" }, "visible", 400);
    assert.equal(never.code, "wait_timeout");
    assert(never.at - started >= 395 && never.at - started < 900, `${never.at - started} ms`);
    await page.evaluate(() => clearInterval(busy));
  }
});

test("direct commands in one trip keep event order, trust, leases and not-found answers", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  assert((await request("GET", "/api/capabilities")).features.includes("cdp-sequence"));
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "smooth";
    document.body.innerHTML = '<input id="a" value="old"><div style="height:3000px"></div><button id="b">Far button</button><div style="height:3000px"></div>';
    window.log = [];
    for (const type of ["mousemove", "mousedown", "mouseup", "click", "keydown", "keyup", "input"])
      addEventListener(type, (e) => log.push([type, e.isTrusted, e.key || e.target.id]), true);
  });
  const events = () => page.evaluate(() => log.splice(0));
  // The page scrolls smoothly, so clicking where the button was heading, or
  // before it arrived, would miss it.
  const click = await request("POST", "/api/click", { tabId, selector: "#b" });
  assert.deepEqual([click.strategy, click.elementText], ["mouse", "Far button"]);
  const seen = await events();
  assert.deepEqual(seen.map(([type]) => type), ["mousemove", "mousedown", "mouseup", "click"]);
  assert(seen.every(([, trusted, id]) => trusted && id === "b"));
  await request("POST", "/api/type", { tabId, selector: "#a", text: "hi", submit: true });
  assert.deepEqual((await events()).map(([type, , key]) => (type === "input" ? type : `${type} ${key}`)), ["input", "keydown Enter", "keyup Enter"]);
  assert.match(await page.inputValue("#a"), /hi/);
  // A missing field must stop the list before any key reaches the page.
  const missing = await request("POST", "/api/type", { tabId, selector: "#nope", text: "leak", submit: true }).catch((e) => e.payload);
  assert.equal(missing.code, "element_not_found");
  assert.equal((await request("POST", "/api/click", { tabId, selector: "#nope" }).catch((e) => e.payload)).code, "element_not_found");
  assert.deepEqual(await events(), []);
  // Another session's lease blocks every step; the owner still gets through.
  await request("POST", "/api/tabs/claim", { tabId, sessionId: "owner" });
  for (const [path, body] of [["/api/click", { selector: "#b" }], ["/api/type", { selector: "#a", text: "x" }], ["/api/type", { text: "x" }], ["/api/key", { key: "x" }]])
    await assert.rejects(request("POST", path, { tabId, sessionId: "intruder", ...body }), (e) => e.code === "tab_claimed", path);
  assert.deepEqual(await events(), []);
  await request("POST", "/api/key", { tabId, sessionId: "owner", key: "x" });
  assert.deepEqual((await events()).filter(([type]) => type.startsWith("key")).map(([type, , key]) => [type, key]), [["keydown", "x"], ["keyup", "x"]]);
  await request("POST", "/api/sessions", { sessionId: "owner", action: "stop" });
  const text = await request("GET", `/api/snapshot?tabId=${tabId}`), html = await request("GET", `/api/snapshot?tabId=${tabId}&format=html&maxLength=40`);
  assert.match(text.snapshot, /Far button/); assert.equal(text.url, page.url()); assert.equal(typeof text.title, "string"); assert.equal(text.truncated, false);
  assert.deepEqual([html.html.length, html.truncated, html.url], [40, true, page.url()]);
});

test("direct commands in one trip leave an idle leased tab asleep, and need a tab of their own", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab, worker } = env, tabId = tab.id;
  await page.evaluate(() => { document.body.innerHTML = '<button id="b">Go</button><input id="a">'; });
  await request("POST", "/api/tabs/claim", { tabId, sessionId: "owner" });
  // Let the extension put the tab to sleep itself: a one-second idle limit, and
  // its own housekeeping alarm run now instead of in up to thirty seconds.
  // Asleep shows as a grey badge; a working tab has the same dot in green.
  const asleep = async () => String(await worker.evaluate(async (url) => chrome.action.getBadgeBackgroundColor({ tabId: (await chrome.tabs.query({})).find((x) => x.url === url).id }), page.url())) === "107,114,128,255";
  await worker.evaluate(() => chrome.storage.local.set({ idleDetachSeconds: 1 }));
  await waitFor(async () => (await asleep()) || (await worker.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: "relay-keepalive" })), false));
  await worker.evaluate(() => chrome.storage.local.set({ idleDetachSeconds: 0 }));
  for (const [path, body] of [["/api/click", { selector: "#b" }], ["/api/type", { selector: "#a", text: "x" }], ["/api/type", { text: "x" }], ["/api/key", { key: "x" }]]) {
    await assert.rejects(request("POST", path, { tabId, sessionId: "intruder", ...body }), (e) => e.code === "tab_claimed", path);
    assert(await asleep(), `${path} woke a tab leased to someone else`);
  }
  await request("POST", "/api/type", { tabId, sessionId: "owner", selector: "#a", text: "mine" });
  assert.equal(await page.inputValue("#a"), "mine");
  assert(!(await asleep()));
  await request("POST", "/api/sessions", { sessionId: "owner", action: "stop" });
});

test("a command list runs only for the tab session it names, never for none or an unknown one", options, async (t) => {
  const env = await setupBrowser();
  t.after(env.close);
  // Stand in for the relay, which always names a session it knows, and talk to
  // the real extension directly.
  const server = createServer((req, res) => res.end("{}")), sockets = new WebSocketServer({ server });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of sockets.clients) s.terminate(); server.closeAllConnections(); server.close(); });
  const replies = new Map(), sessions = [];
  const connected = new Promise((resolve) => sockets.on("connection", (socket) => {
    socket.on("message", (data) => {
      const m = JSON.parse(data);
      if (m.id) replies.set(m.id, m);
      if (m.params?.method === "Target.attachedToTarget") sessions.push(m.params.params.sessionId);
    });
    resolve(socket);
  }));
  await env.worker.evaluate((relayPort) => chrome.storage.local.set({ relayPort }), server.address().port);
  env.relay.kill("SIGTERM"); // so the extension looks for a relay again
  const socket = await connected;
  let last = 0;
  const run = (steps, sessionId) => {
    const id = ++last;
    socket.send(JSON.stringify({ id, method: "forwardCDPCommand", params: { method: "BrowserRelay.sequence", params: { steps }, sessionId } }));
    return waitFor(() => replies.get(id));
  };
  await waitFor(() => sessions.length);
  const touch = [{ method: "Runtime.evaluate", params: { expression: "document.title='touched'", returnByValue: true } }], version = [{ method: "Browser.getVersion" }];
  assert.match((await run(touch)).error?.message ?? "it ran", /needs a session/);
  for (const steps of [touch, version, []]) assert.match((await run(steps, "br-tab-999")).error?.message ?? "it ran", /No attached tab for session/);
  assert.notEqual(await env.page.title(), "touched");
  assert.equal((await run(touch, sessions[0])).result.results[0].result.value, "touched");
});

test("scroll has moved the page by the time it returns, also in a hidden tab with smooth scrolling", options, async (t) => {
  const base = await site(t);
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/plain` });
  await env.page.bringToFront();
  for (const target of [tabId, env.tab.id]) {
    const read = async (expression) => (await env.request("POST", "/api/eval", { tabId: target, expression })).result.value;
    await read("document.documentElement.style.scrollBehavior='smooth';document.body.innerHTML='<div style=\"height:5000px\"></div>';0");
    const scroll = async (body) => { await env.request("POST", "/api/scroll", { tabId: target, ...body }); return read("scrollY"); };
    assert.equal(await scroll({ direction: "down", amount: 700 }), 700);
    assert.equal(await scroll({ direction: "up", amount: 200 }), 500);
    assert.equal(await scroll({ direction: "bottom" }), await read("document.scrollingElement.scrollHeight-innerHeight"));
    assert.equal(await scroll({ direction: "top" }), 0);
  }
});

test("iframe clicks reach the frame however it just appeared, scrolled or moved", options, async (t) => {
  const body = "<body style='margin:0'><button id=b style='margin:8px'>In frame</button><script>window.hits=0;b.onclick=e=>{if(e.isTrusted)hits++}</script>";
  const server = createServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(req.url.startsWith("/frame") ? body : "<body style='margin:0;height:6000px'><div id=slot></div><script>window.strays=0;addEventListener('click',()=>strays++)</script>"); });
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  await page.bringToFront();
  await page.goto(`http://127.0.0.1:${port}/`);
  for (const host of ["127.0.0.1", "localhost"]) {
    for (let i = 0; i < 12; i++) {
      const src = `http://${host}:${port}/frame?${host}${i}`;
      // Read first, then add the frame: the relay's frame list is now stale.
      const before = await request("POST", "/api/observe", { tabId });
      await page.evaluate((url) => new Promise((done) => { slot.innerHTML = ""; const f = document.createElement("iframe"); f.width = 300; f.height = 80; f.src = url; f.onload = done; slot.append(f); }), src);
      const frame = page.frames().find((f) => f.url() === src);
      const known = new Set(before.frames.map((f) => f.id));
      let frameId;
      if (host === "127.0.0.1" && i % 2) frameId = (await (await env.context.newCDPSession(page)).send("Page.getFrameTree")).frameTree.childFrames.find((c) => !known.has(c.frame.id)).frame.id;
      else frameId = (await request("POST", "/api/observe", { tabId })).frames.find((f) => f.url === src).id;
      // Move it, or push it off screen, right before the click.
      await page.evaluate((n) => { slot.style.marginTop = `${[0, 40, 2500][n % 3]}px`; scrollTo(0, 0); }, i);
      await request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { selector: "#b", frameId } }] });
      assert.equal(await frame.evaluate(() => hits), 1, `${host} run ${i}`);
    }
  }
  assert.equal(await page.evaluate(() => strays), 0, "no click may land on the main page");
  // A page that hides pointer events from us still gets exactly one click.
  const src = `http://127.0.0.1:${port}/frame?quiet`;
  await page.evaluate((url) => new Promise((done) => { slot.style.marginTop = 0; slot.innerHTML = ""; const f = document.createElement("iframe"); f.width = 300; f.height = 80; f.src = url; f.onload = done; slot.append(f); }), src);
  const frame = page.frames().find((f) => f.url() === src);
  await frame.evaluate(() => { for (const type of ["pointermove", "mousemove", "pointerover", "mouseover"]) addEventListener(type, (e) => e.stopImmediatePropagation(), true); });
  const frameId = (await request("POST", "/api/observe", { tabId })).frames.find((f) => f.url === src).id;
  await request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { selector: "#b", frameId } }] });
  assert.equal(await frame.evaluate(() => hits), 1);
  // A frame that has gone is an error, never a click somewhere else.
  await page.evaluate(() => { slot.innerHTML = ""; });
  await assert.rejects(request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { selector: "#b", frameId } }] }));
  assert.equal(await page.evaluate(() => strays), 0);
});

test("the page read after an iframe click shows what the click did one frame later", options, async (t) => {
  const server = createServer((req, res) => {
    const host = req.url === "/other" ? `http://localhost:${server.address().port}` : "";
    res.setHeader("Content-Type", "text/html");
    res.end(req.url === "/frame"
      ? "<button id=b>Save</button><p id=st>Idle</p><script>b.onclick=()=>requestAnimationFrame(()=>{st.textContent='Saved'})</script>"
      : `<iframe width=300 height=120 src="${host}/frame"></iframe>`);
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  await page.bringToFront();
  for (const path of ["/same", "/other"]) for (const type of ["click", "double_click"]) for (let i = 0; i < 6; i++) {
    await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
    const ref = (await request("POST", "/api/observe", { tabId })).snapshot.match(/\[([^\]]+)\] button "Save"/)[1];
    const { task } = await request("POST", "/api/actions", { tabId, actions: [{ type, target: { ref } }] });
    assert.match(task.observation.snapshot, /Saved/, `${path} ${type} run ${i}`);
  }
});

test("role targets find exactly what a full read lists, in the page, its iframes and shadow roots", options, async (t) => {
  const inner = "<button>Save</button><button>Only in frame</button><input aria-label=Memo>";
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    const { port } = server.address();
    res.end(req.url.startsWith("/frame") ? inner : `<title>Roles</title><main><h1>Two\n  words</h1><button>Save</button><button>Save</button><button> Spaced\n  name </button>
      <button aria-hidden=true>Ghost</button><button style="visibility:hidden">Invisible</button><button disabled>Off</button><div role=button tabindex=0>Div button</div><div role=tab aria-label=Tab>x</div>
      <p>Some text with <em>stress</em> and <a href=/x>a link</a></p><ul><li>one<li>two</ul><img alt=Pic src=data:,><img alt="" src=data:,><label>Name <input></label><input type=checkbox aria-label=Agree>
      <select aria-label=Pick><option>A<option>B</select><table><tr><th>Head<td>Cell</table><fieldset><legend>Group</legend><input type=radio aria-label=R></fieldset><details><summary>More</summary>x</details>
      <x-box></x-box><iframe title=same src=/frame></iframe><iframe title=cross src="http://localhost:${port}/frame?x"></iframe></main>
      <script>customElements.define('x-box',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<button>In shadow</button>'}})</script>`);
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = await setupBrowser();
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const probe = (target) => request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "wait", state: "attached", timeoutMs: 1, target }] })
    .then(() => 1, (e) => ({ ambiguous_target: Number(/matches (\d+)/.exec(e.message)?.[1]), wait_timeout: 0 })[e.code] ?? e.code);
  // First without any earlier read of this document, then compared in bulk.
  assert.equal(await probe({ role: "button", name: "In shadow" }), 1);
  // Small pages are read whole, big ones ask Chromium for one role: check both.
  for (const filler of [0, 600]) {
  await page.evaluate((n) => { document.querySelector("main").insertAdjacentHTML("beforeend", "<i></i>".repeat(n)); }, filler);
  const { nodes, frames } = await request("POST", "/api/observe", { tabId, includeNodes: true });
  assert.equal(frames.length, 3);
  // The document itself cannot be waited for, only elements.
  const listed = nodes.filter((n) => n.ref && n.role !== "RootWebArea");
  assert(new Set(listed.map((n) => n.role)).size > 20);
  const count = (f) => listed.filter(f).length;
  for (const { role, name, frameId } of listed) {
    assert.equal(await probe({ role, name }), count((n) => n.role === role && n.name === name), `${role} ${JSON.stringify(name)}`);
    assert.equal(await probe({ role, name, frameId }), count((n) => n.role === role && n.name === name && n.frameId === frameId), `${role} ${JSON.stringify(name)} in ${frameId}`);
  }
  assert.equal(await probe({ role: "button" }), count((n) => n.role === "button"));
  assert.equal(await probe({ role: "button", name: "name", exact: false }), 1);
  for (const target of [{ role: "button", name: "Ghost" }, { role: "button", name: "Invisible" }, { role: "generic" }, { role: "InlineTextBox" }, { role: "nonsense" }])
    assert.equal(await probe(target), count((n) => n.role === target.role && (target.name === undefined || n.name === target.name)), JSON.stringify(target));
  const memo = page.frames().find((f) => f.url().includes("localhost"));
  await memo.evaluate(() => { document.querySelector("input").value = ""; });
  await request("POST", "/api/actions", { tabId, actions: [{ type: "fill", target: { role: "textbox", name: "Memo", frameId: frames.find((f) => f.url.includes("localhost")).id }, text: "ok" }] });
  assert.equal(await memo.inputValue("input"), "ok");
  }
});

test("role targets work on a big page in a hidden tab, and when the tab is hidden mid-call", options, async (t) => {
  const env = await setupBrowser({ nativeVisibility: true });
  t.after(env.close);
  const { page, request, tab } = env, tabId = tab.id;
  await page.bringToFront();
  await page.evaluate(() => { document.body.innerHTML = "<i></i>".repeat(3000) + '<button onclick="this.dataset.hit=1">Pay</button>'; });
  const other = await env.context.newPage();
  const click = (label) => { const at = Date.now(); return request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { role: "button", name: "Pay" } }] }).then(() => { assert(Date.now() - at < 3000, `${label} took ${Date.now() - at} ms`); }); };
  await other.bringToFront();
  assert.equal(await page.evaluate(() => document.visibilityState), "hidden");
  await click("hidden");
  assert.equal(await page.evaluate(() => { const b = document.querySelector("button"), hit = b.dataset.hit; delete b.dataset.hit; return hit; }), "1");
  for (let i = 0; i < 6; i++) {
    await page.bringToFront();
    // Whether it lands before or after the switch, the call must finish.
    await Promise.all([request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "wait", state: "attached", timeoutMs: 2500, target: { role: "button", name: "Pay" } }] }), other.bringToFront()]);
  }
});
