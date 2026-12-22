#!/usr/bin/env node
// Second review repro suite: verifies all Part 1 (8f6e852) fixes and adversarially
// probes Part 2 (8399a4b) new code against live source (31569c3).
// Every relay uses its own ephemeral port, BROWSER_RELAY_URL, and BROWSER_RELAY_LOG_DIR.
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchBuild, waitFor } from "../../../bench/opus56/env.mjs";
import { readPng } from "../../../bench/opus56/png.mjs";

const LIVE = "31569c3";
const PART1 = "8f6e852935b1a75e2b36aee749c563e0e222b76e";
const PART2 = "8399a4baa024bb2777b185f7cb395553c324b782";

const posts = [];
const handler = async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  const other = String(req.headers.host || "").startsWith("localhost") ? "127.0.0.1" : "localhost";
  const otherBase = `http://${other}:${port}`;
  let rawBody = "";
  if (req.method === "POST") for await (const c of req) rawBody += c;
  if (req.method === "POST" && u.pathname === "/submit") {
    posts.push(Object.fromEntries(new URLSearchParams(rawBody)));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(`<title>Submitted ${posts.length}</title><p id="done">ok</p>`);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (u.pathname === "/api") return setTimeout(() => res.end("API_DATA_OK"), 80);
  if (u.pathname === "/dest") return res.end("<title>Destination</title><h1 id='h'>Arrived</h1>");
  if (u.pathname === "/slow-title") {
    return setTimeout(() => res.end("<title>Slow Loaded Title</title><h1>Slow</h1>"), 120);
  }
  if (u.pathname === "/silent-render") {
    const delay = Number(u.searchParams.get("ms") || 150);
    return res.end(`<title>Shell</title><h1 id="h">Loading...</h1>
      <button id="act" onclick="window.clicked='wrong'" style="width:180px;height:40px">Placeholder</button>
      <script>addEventListener('load',()=>setTimeout(()=>{
        document.title='Hydrated';
        document.getElementById('h').textContent='Ready';
        const b=document.getElementById('act');
        b.textContent='Confirm';
        b.onclick=()=>{window.clicked='right'};
      },${delay}))</script>`);
  }
  if (u.pathname === "/silent-redirect") {
    return res.end(`<title>Start</title><script>addEventListener('load',()=>setTimeout(()=>{location.replace('/dest')},150))</script>`);
  }
  if (u.pathname === "/silent-fetch") {
    return res.end(`<title>Shell</title><p id="out">empty</p>
      <script>addEventListener('load',()=>setTimeout(()=>fetch('/api').then(r=>r.text()).then(t=>{
        document.getElementById('out').textContent=t;document.title='Fetched';
      }),150))</script>`);
  }
  if (u.pathname === "/raf-frame") {
    return res.end(`<body style="margin:0"><button id="b" style="margin:8px">Save</button><p id="st">Idle</p>
      <script>b.onclick=()=>requestAnimationFrame(()=>{st.textContent='Saved';});</script>`);
  }
  if (u.pathname === "/raf-host") {
    return res.end(`<title>RAF</title><iframe width="300" height="120" src="${otherBase}/raf-frame"></iframe>`);
  }
  if (u.pathname === "/frames-paint") {
    return res.end(`<title>Paint</title><button id="go">Go</button>
      <div id="box" style="margin:80px;width:400px;height:400px;background:rgb(255,255,255)"></div>
      <script>window.paintAfter=(n,rgb)=>{go.onclick=()=>{let l=n;const s=()=>{if(--l===0)box.style.background=rgb;else requestAnimationFrame(s)};requestAnimationFrame(s)}};</script>`);
  }
  if (u.pathname === "/photo") {
    // Adjustable noisy height so we can hit PNG sizes right below 5 MB, just above 5 MB, and >7 MB base64.
    const h = Number(u.searchParams.get("h") || 900);
    const w = Number(u.searchParams.get("w") || 1440);
    return res.end(`<!doctype html><title>Photo ${w}x${h}</title><style>body{margin:0;background:#fff}canvas{display:block;width:${w}px;height:${h}px}</style>
      <canvas id="c" width="${w}" height="${h}"></canvas>
      <script>
        const x=c.getContext('2d'),im=x.createImageData(${w},${h});let s=7;
        const rnd=()=>(s=(s*16807)%2147483647)/2147483647;
        for(let i=0;i<${w}*${h};i++){const X=i%${w},Y=(i/${w})|0,n=rnd()*32;im.data.set([128+80*Math.sin(X/23)+n,128+80*Math.cos(Y/19)+n,128+60*Math.sin((X+Y)/31)+n,255],i*4)}
        x.putImageData(im,0,0);
      </script>`);
  }
  if (u.pathname === "/forms") {
    return res.end(`<title>Forms Page</title>
      <form id="f1" method="POST" action="/submit">
        <input id="q" name="q" value="old words">
        <input id="num" name="num" type="number" value="12345">
        <input id="srch" name="srch" type="search" value="find me">
        <textarea id="ta" name="ta">line1\nline2\nline3</textarea>
        <button id="subbtn" type="submit">Send</button>
      </form>
      <form id="f2" method="POST" action="/submit">
        <input id="q2" name="q2" value="two-fields">
        <input id="q3" name="q3" value="second">
        <button type="submit">Send2</button>
      </form>
      <div id="rich" contenteditable="true"><p>para one</p><p>para two</p></div>
      <button id="plainbtn" type="button" onclick="window.btnClicks=(window.btnClicks||0)+1">Act</button>
      <p id="outside">keep me intact</p>`);
  }
  res.end("<title>Blank</title><p>ok</p>");
};

const srv4 = createServer(handler), srv6 = createServer(handler);
await new Promise((r) => srv4.listen(0, "127.0.0.1", r));
const { port } = srv4.address();
await new Promise((r) => { srv6.once("error", r); srv6.listen(port, "::1", r); });
const base = `http://127.0.0.1:${port}`;
const otherBase = `http://localhost:${port}`;

const photoRefPixels = {};

try {
  for (const [label, ref] of [["live", LIVE], ["part1", PART1], ["part2", PART2]]) {
    const env = await launchBuild({
      name: `r2-${label}`,
      ref,
      patchExtension: async (extDir) => {
        const p = join(extDir, "background.js");
        let s = await readFile(p, "utf8");
        s = s
          .replace("const DEFAULT_IDLE_DETACH_SECONDS = 600", "const DEFAULT_IDLE_DETACH_SECONDS = 1")
          .replace("async function wakeTab(tabId) {", "globalThis.__wakes = 0; async function wakeTab(tabId) { globalThis.__wakes++;")
          + "\nsetInterval(() => { void softDetachIdleTabs(); }, 250); globalThis.__tabIdle = (id) => !!tabs.get(id)?.idle;\n";
        await writeFile(p, s);
      },
    });
    try {
      console.log(`\n==================== ${label} (${env.sha}) ====================`);
      const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/blank` });
      const page = await waitFor(() => env.context.pages().find((p) => p.url().includes("/blank")), 10000);
      await page.bringToFront();

      // 1. Finding 1: idle leased tab intruder must NOT wake tab
      {
        const { tabId: leaseTab } = await env.request("POST", "/api/tabs/create", { url: `${base}/blank?lease=1` });
        await waitFor(() => env.context.pages().find((p) => p.url().includes("lease=1")), 10000);
        await env.request("POST", "/api/tabs/claim", { tabId: leaseTab, sessionId: "owner" });
        const sw = env.worker();
        const cid = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes("lease=1"))?.id);
        await waitFor(() => sw.evaluate((id) => globalThis.__tabIdle(id), cid), 5000, "idle detach");
        const wb = await sw.evaluate(() => globalThis.__wakes);
        const resType = await env.request("POST", "/api/type", { tabId: leaseTab, sessionId: "intruder", text: "x" }).then(() => "OK", (e) => e.code);
        const resKey = await env.request("POST", "/api/key", { tabId: leaseTab, sessionId: "intruder", key: "a" }).then(() => "OK", (e) => e.code);
        const resClick = await env.request("POST", "/api/click", { tabId: leaseTab, sessionId: "intruder", selector: "p" }).then(() => "OK", (e) => e.code);
        const wa = await sw.evaluate(() => globalThis.__wakes);
        const idleAfter = await sw.evaluate((id) => globalThis.__tabIdle(id), cid);
        console.log("1. idle leased intruder:", { resType, resKey, resClick, wakesDelta: wa - wb, idleAfter });
        await env.request("POST", "/api/sessions", { sessionId: "owner", action: "stop" });
        await env.request("POST", "/api/tabs/close", { tabId: leaseTab });
      }

      // 2. Finding 2: iframe 1-rAF update in returned /api/actions snapshot
      {
        let saw = 0;
        for (let i = 0; i < 10; i++) {
          await page.goto(`${base}/raf-host`, { waitUntil: "load" });
          const obs = await env.request("POST", "/api/observe", { tabId });
          const btnRef = obs.snapshot.split("\n").find((l) => l.includes('] button "Save"')).match(/\[([^\]]+)\]/)[1];
          const r = await env.request("POST", "/api/actions", { tabId, actions: [{ type: "click", target: { ref: btnRef } }] });
          if (r.task.observation.snapshot.includes("Saved")) saw++;
        }
        console.log(`2. iframe 1-rAF snapshot: ${saw}/10`);
      }

      // 3. Finding 3: navigate default (500ms) on silent-render, silent-redirect, silent-fetch + opt-in returnWhenQuiet
      {
        const n1 = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-render?ms=200` });
        const h1 = (await env.request("POST", "/api/eval", { tabId, expression: "h.textContent" })).result.value;
        await env.request("POST", "/api/click", { tabId, selector: "#act" });
        const clk = (await env.request("POST", "/api/eval", { tabId, expression: "window.clicked" })).result.value;
        const n2 = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-redirect` });
        const n3 = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-fetch` });
        const out3 = (await env.request("POST", "/api/eval", { tabId, expression: "out.textContent" })).result.value;
        const t0 = performance.now();
        const nOpt = await env.request("POST", "/api/navigate", { tabId, url: `${base}/dest`, returnWhenQuiet: true });
        const optMs = Math.round(performance.now() - t0);
        console.log("3. navigate:", {
          render200: { title: n1.title, h1, clk },
          redirect150: { title: n2.title, endsDest: n2.url.endsWith("/dest") },
          fetch150: { title: n3.title, out: out3 },
          optInQuietMs: optMs, optInTitle: nOpt.title,
        });
      }

      // 4. Finding 4: observe(screenshot) after 2, 3, 4 rAFs
      {
        await env.request("POST", "/api/navigate", { tabId, url: `${base}/frames-paint` });
        const res = {};
        for (const frames of [2, 3, 4]) {
          let fresh = 0;
          for (let i = 0; i < 8; i++) {
            const want = [20 + ((i * 53 + frames * 17) % 180), 30 + ((i * 71) % 180), 40 + ((i * 37) % 180)];
            await page.evaluate(([n, rgb]) => { box.style.background = "rgb(255,255,255)"; window.paintAfter(n, rgb); }, [frames, `rgb(${want.join(",")})`]);
            const r = await env.request("POST", "/api/actions", { tabId, observe: "screenshot", actions: [{ type: "click", target: { selector: "#go" } }] });
            const px = readPng(r.task.observation.data).at(250, 250).slice(0, 3);
            if (px.every((v, k) => Math.abs(v - want[k]) < 15)) fresh++;
          }
          res[`${frames}raf`] = `${fresh}/8`;
        }
        console.log("4. observe(screenshot) frames:", res);
      }

      // 5. Finding 5: PNG size near 5 MB (below, just above, well above, odd width) + pixel parity + observe/actions routes
      {
        for (const [tag, q] of [["near-below", "w=1439&h=430"], ["near-above", "w=1439&h=560"], ["large", "w=1440&h=900"]]) {
          await page.goto(`${base}/photo?${q}`, { waitUntil: "load" });
          const t0 = performance.now();
          const s = await env.request("GET", `/api/screenshot?tabId=${tabId}`);
          const ms = Math.round(performance.now() - t0);
          const o = await env.request("POST", "/api/observe", { tabId, mode: "screenshot" });
          const p = readPng(s.data);
          const po = readPng(o.data);
          const sample = [];
          for (let y = 200; y < Math.min(p.height - 100, 700); y += 20)
            for (let x = 200; x < Math.min(p.width - 100, 1200); x += 20)
              sample.push(p.at(x, y).join());
          if (label === "live") photoRefPixels[tag] = sample;
          const diffsVsLive = photoRefPixels[tag] ? sample.filter((v, i) => v !== photoRefPixels[tag][i]).length : 0;
          let diffsObs = 0;
          for (let y = 200; y < Math.min(p.height - 100, 700); y += 20)
            for (let x = 200; x < Math.min(p.width - 100, 1200); x += 20)
              if (p.at(x, y).join() !== po.at(x, y).join()) diffsObs++;
          const bytesMatch = s.bytes === Buffer.byteLength(s.data, "base64");
          console.log(`5. png ${tag} (${q}): http_b64=${s.data.length} (${(s.bytes / 1e6).toFixed(2)}MB) obs_b64=${o.data.length} ms=${ms} bytesMatch=${bytesMatch} diffsVsLive=${diffsVsLive} diffsObs=${diffsObs}`);
        }
      }

      // 6. Part 2: clear on macOS across text, number, search, multiline textarea, contenteditable, empty, no-selector
      {
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await env.request("POST", "/api/type", { tabId, selector: "#q", text: "new1", clear: true });
        await env.request("POST", "/api/type", { tabId, selector: "#num", text: "99", clear: true });
        await env.request("POST", "/api/type", { tabId, selector: "#srch", text: "found", clear: true });
        await env.request("POST", "/api/type", { tabId, selector: "#ta", text: "single", clear: true });
        await env.request("POST", "/api/type", { tabId, selector: "#rich", text: "clean", clear: true });
        // Test clear without selector (already focused on #q)
        await page.focus("#q");
        await env.request("POST", "/api/type", { tabId, text: "focused-clear", clear: true });
        const vals = await page.evaluate(() => ({
          q: q.value, num: num.value, srch: srch.value, ta: ta.value,
          rich: rich.textContent, outside: outside.textContent,
        }));
        console.log("6. clear edge cases:", vals);
      }

      // 7. Part 2: submit & Enter on real forms (single/multi-input, cancelled by onkeydown & onsubmit, textarea, focused button)
      {
        posts.length = 0;
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await env.request("POST", "/api/type", { tabId, selector: "#q", text: "via-type", clear: true, submit: true });
        await waitFor(async () => posts.length >= 1, 2000).catch(() => {});
        const typeSubmits = posts.splice(0).length;

        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await env.request("POST", "/api/type", { tabId, selector: "#q2", text: "via-key", clear: true });
        await env.request("POST", "/api/key", { tabId, key: "Enter" });
        await waitFor(async () => posts.length >= 1, 2000).catch(() => {});
        const keyMultiSubmits = posts.splice(0).length;

        // Cancelled by form onsubmit preventDefault
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await page.evaluate(() => { window.subEv = 0; f1.addEventListener("submit", (e) => { window.subEv++; e.preventDefault(); }); });
        await env.request("POST", "/api/type", { tabId, selector: "#q", text: "c1", clear: true, submit: true });
        const cancelOnsubmit = { subEv: await page.evaluate(() => window.subEv), posts: posts.splice(0).length };

        // Cancelled by input onkeydown preventDefault
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await page.evaluate(() => { window.subEv = 0; q.onkeydown = (e) => { if (e.key === "Enter") e.preventDefault(); }; f1.addEventListener("submit", () => { window.subEv++; }); });
        await env.request("POST", "/api/type", { tabId, selector: "#q", text: "c2", clear: true, submit: true });
        await env.request("POST", "/api/key", { tabId, key: "Enter" });
        const cancelKeydown = { subEv: await page.evaluate(() => window.subEv), posts: posts.splice(0).length };

        // Textarea Enter (key + type submit) must insert newline and NOT submit form
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await env.request("POST", "/api/type", { tabId, selector: "#ta", text: "a", clear: true });
        await env.request("POST", "/api/key", { tabId, key: "Enter" });
        await env.request("POST", "/api/type", { tabId, selector: "#ta", text: "b", submit: true });
        const taRes = { val: await page.inputValue("#ta"), posts: posts.splice(0).length };

        // Focused button Enter -> activates once
        await page.goto(`${base}/forms`, { waitUntil: "load" });
        await page.focus("#plainbtn");
        await env.request("POST", "/api/key", { tabId, key: "Enter" });
        const btnClicks = await page.evaluate(() => window.btnClicks || 0);

        console.log("7. submit/Enter:", { typeSubmits, keyMultiSubmits, cancelOnsubmit, cancelKeydown, taRes, btnClicks });
      }

      // 8. Part 2: /api/tabs tracks navigate, pushState, title change, cross-origin nav, slow-title create, and idle nav
      {
        const getTab = async (id) => (await env.request("GET", "/api/tabs")).tabs.find((t) => t.id === id);
        await env.request("POST", "/api/navigate", { tabId, url: `${base}/forms` });
        const tNav = await getTab(tabId);
        await page.evaluate(() => history.pushState({}, "", "/pushed"));
        await waitFor(async () => (await getTab(tabId))?.url?.endsWith("/pushed"), 1500).catch(() => {});
        const tPush = await getTab(tabId);
        await page.evaluate(() => { document.title = "Mutated Title"; });
        await waitFor(async () => (await getTab(tabId))?.title === "Mutated Title", 1500).catch(() => {});
        const tTitle = await getTab(tabId);
        await page.goto(`${otherBase}/dest`, { waitUntil: "load" });
        await waitFor(async () => (await getTab(tabId))?.url?.startsWith(otherBase), 1500).catch(() => {});
        const tCross = await getTab(tabId);

        // Create tab with slow-loading title
        const { tabId: slowTab } = await env.request("POST", "/api/tabs/create", { url: `${base}/slow-title` });
        await waitFor(async () => (await getTab(slowTab))?.title === "Slow Loaded Title", 2000).catch(() => {});
        const tSlow = await getTab(slowTab);

        // Idle tab navigation
        const sw = env.worker();
        const slowCid = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes("/slow-title"))?.id);
        await waitFor(() => sw.evaluate((id) => globalThis.__tabIdle(id), slowCid), 5000, "slowTab idle");
        const slowPage = env.context.pages().find((p) => p.url().includes("/slow-title"));
        await slowPage.goto(`${base}/dest`, { waitUntil: "load" });
        await waitFor(async () => (await getTab(slowTab))?.title === "Destination", 2000).catch(() => {});
        const tIdle = await getTab(slowTab);
        await env.request("POST", "/api/tabs/close", { tabId: slowTab });

        console.log("8. /api/tabs:", {
          afterNav: [tNav?.title, tNav?.url?.replace(base, "")],
          afterPush: [tPush?.title, tPush?.url?.replace(base, "")],
          afterTitle: [tTitle?.title, tTitle?.url?.replace(base, "")],
          afterCross: [tCross?.title, tCross?.url?.startsWith(otherBase)],
          slowCreate: tSlow?.title,
          idleNav: [tIdle?.title, tIdle?.url?.replace(base, "")],
        });
      }
    } finally {
      await env.close();
    }
  }
} finally {
  srv4.closeAllConnections?.(); srv6.closeAllConnections?.();
  srv4.close(); srv6.close();
}
