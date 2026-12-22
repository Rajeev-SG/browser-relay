#!/usr/bin/env node
// Repro 2: navigate early-return on >100 ms post-load silence + screenshot stale frames & size delta.
// Runs against both live (31569c3) and candidate (WORKTREE) on isolated Chromium instances.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { launchBuild, waitFor } from "../../../bench/opus56/env.mjs";
import { readPng } from "../../../bench/opus56/png.mjs";

const server = createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (u.pathname === "/api") return setTimeout(() => res.end("API_DATA_OK"), 80);
  if (u.pathname === "/dest") return res.end("<title>Destination</title><h1 id='h'>Arrived</h1>");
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
    const delay = Number(u.searchParams.get("ms") || 150);
    return res.end(`<title>Start</title><h1 id="h">Redirecting...</h1>
      <script>addEventListener('load',()=>setTimeout(()=>{location.replace('/dest')},${delay}))</script>`);
  }
  if (u.pathname === "/silent-fetch") {
    const delay = Number(u.searchParams.get("ms") || 150);
    return res.end(`<title>Shell</title><p id="out">empty</p>
      <script>addEventListener('load',()=>setTimeout(()=>fetch('/api').then(r=>r.text()).then(t=>{
        document.getElementById('out').textContent=t;document.title='Fetched';
      }),${delay}))</script>`);
  }
  if (u.pathname === "/frames-paint") {
    return res.end(`<title>Paint</title><button id="go">Go</button>
      <div id="box" style="margin:80px;width:400px;height:400px;background:rgb(255,255,255)"></div>
      <script>
        window.paintAfter = (n, rgb) => {
          document.getElementById('go').onclick = () => {
            let left = n;
            const step = () => { if (--left === 0) document.getElementById('box').style.background = rgb; else requestAnimationFrame(step); };
            requestAnimationFrame(step);
          };
        };
      </script>`);
  }
  if (u.pathname === "/photo") {
    return res.end(`<!doctype html><title>Photo</title><style>body{margin:0}canvas{display:block;width:1440px;height:900px}</style>
      <canvas id="c" width="1440" height="900"></canvas>
      <script>
        const x=c.getContext('2d'),im=x.createImageData(1440,900);let s=7;const rnd=()=>(s=(s*16807)%2147483647)/2147483647;
        for(let i=0;i<1440*900;i++){const X=i%1440,Y=(i/1440)|0,n=rnd()*18;im.data.set([128+90*Math.sin(X/37)+n,128+90*Math.cos(Y/29)+n,128+60*Math.sin((X+Y)/53)+n,255],i*4)}
        x.putImageData(im,0,0);
      </script>`);
  }
  res.end("<title>Blank</title><p>ok</p>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function startMcp(env) {
  if (new URL(env.env.BROWSER_RELAY_URL).port !== String(env.port)) throw new Error("wrong relay URL");
  const p = spawn(process.execPath, [join(env.buildDir, "server/mcp-server.js")], {
    env: { ...env.env, BROWSER_RELAY_SESSION: "repro" }, stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map(); let id = 0;
  createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const rpc = (method, params) => new Promise((r) => { waiting.set(++id, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "repro", version: "1" } });
  return { call: (name, a) => rpc("tools/call", { name, arguments: a }).then((m) => m.result), stop: () => p.kill() };
}

try {
  for (const [label, ref] of [["live", "31569c3"], ["mine", "WORKTREE"]]) {
    const env = await launchBuild({ name: `nav-${label}`, ref });
    const mcp = await startMcp(env);
    try {
      const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/blank` });
      const page = await waitFor(() => env.context.pages().find((p) => p.url().includes("/blank")), 10000);
      await page.bringToFront();

      console.log(`\n=== ${label} (${env.sha}) ===`);

      // A. Navigate silent-render (150ms and 250ms) + immediate read & click
      for (const delay of [150, 250]) {
        const t0 = performance.now();
        const nav = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-render?ms=${delay}` });
        const navMs = Math.round(performance.now() - t0);
        const h1 = (await env.request("POST", "/api/eval", { tabId, expression: "document.getElementById('h').textContent" })).result.value;
        await env.request("POST", "/api/click", { tabId, selector: "#act" });
        const clicked = (await env.request("POST", "/api/eval", { tabId, expression: "window.clicked" })).result.value;
        console.log(`navigate silent-render ${delay}ms: navMs=${navMs} returnedTitle=${JSON.stringify(nav.title)} h1=${JSON.stringify(h1)} immediateClick=${JSON.stringify(clicked)}`);
      }

      // B. Navigate silent-redirect (150ms)
      {
        const t0 = performance.now();
        const nav = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-redirect?ms=150` });
        const navMs = Math.round(performance.now() - t0);
        console.log(`navigate silent-redirect 150ms: navMs=${navMs} returnedTitle=${JSON.stringify(nav.title)} returnedUrl=${nav.url}`);
      }

      // C. Navigate silent-fetch (150ms silence, then 80ms fetch)
      {
        const t0 = performance.now();
        const nav = await env.request("POST", "/api/navigate", { tabId, url: `${base}/silent-fetch?ms=150` });
        const navMs = Math.round(performance.now() - t0);
        const out = (await env.request("POST", "/api/eval", { tabId, expression: "document.getElementById('out').textContent" })).result.value;
        console.log(`navigate silent-fetch 150ms: navMs=${navMs} returnedTitle=${JSON.stringify(nav.title)} out=${JSON.stringify(out)}`);
      }

      // D. Stale screenshot frames: 2 rAFs vs 3 rAFs vs 4 rAFs after click
      await env.request("POST", "/api/navigate", { tabId, url: `${base}/frames-paint` });
      for (const frames of [2, 3, 4]) {
        let fresh = 0;
        const trials = 8;
        for (let i = 0; i < trials; i++) {
          const want = [20 + ((i * 53 + frames * 17) % 180), 30 + ((i * 71) % 180), 40 + ((i * 37) % 180)];
          await page.evaluate(([n, rgb]) => { document.getElementById("box").style.background = "rgb(255,255,255)"; window.paintAfter(n, rgb); }, [frames, `rgb(${want.join(",")})`]);
          const r = await env.request("POST", "/api/actions", { tabId, observe: "screenshot", actions: [{ type: "click", target: { selector: "#go" } }] });
          const px = readPng(r.task.observation.data).at(250, 250).slice(0, 3);
          if (px.every((v, k) => Math.abs(v - want[k]) < 15)) fresh++;
        }
        console.log(`observe(screenshot) after ${frames}-rAF paint: fresh=${fresh}/${trials}`);
      }

      // E. Photo screenshot sizes & pixel equality (HTTP direct vs MCP shrinkPng, interior away from glow)
      await env.request("POST", "/api/navigate", { tabId, url: `${base}/photo` });
      const httpShot = await env.request("GET", `/api/screenshot?tabId=${tabId}`);
      const mcpShot = await mcp.call("browser_screenshot", { tabId });
      const mcpImg = mcpShot.content.find((c) => c.type === "image");
      const pHttp = readPng(httpShot.data), pMcp = readPng(mcpImg.data);
      let diffs = 0;
      for (let y = 300; y < 1400; y += 10) for (let x = 300; x < 2400; x += 10)
        if (pHttp.at(x, y).join() !== pMcp.at(x, y).join()) diffs++;
      console.log(`photo screenshot: http_b64=${httpShot.data.length} (${(httpShot.bytes / 1e6).toFixed(2)} MB) mcp_b64=${mcpImg.data.length} (${(Buffer.byteLength(mcpImg.data, "base64") / 1e6).toFixed(2)} MB) interiorPixelDiffs=${diffs}`);
    } finally {
      mcp.stop();
      await env.close();
    }
  }
} finally {
  server.closeAllConnections?.();
  server.close();
}
