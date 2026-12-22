#!/usr/bin/env node
// Repro 3: iframe clicks (late snapshot, moving, nested, double_click, late-added, hidden),
// role lookup on large pages (closed shadow DOM, srcdoc iframe, hidden/inert, mid-lookup mutation),
// and background scroll (smooth window + nested smooth scroller).
import { createServer } from "node:http";
import { launchBuild, waitFor } from "../../../bench/opus56/env.mjs";

const handler = (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  const other = String(req.headers.host || "").startsWith("localhost") ? "127.0.0.1" : "localhost";
  const otherBase = `http://${other}:${port}`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");

  if (u.pathname === "/raf-frame") {
    return res.end(`<body style="margin:0"><button id="b" style="margin:8px">Save</button><p id="st">Idle</p>
      <script>
        b.onclick = () => requestAnimationFrame(() => { st.textContent = 'Saved'; });
      </script>`);
  }
  if (u.pathname === "/raf-host") {
    return res.end(`<title>RAF Iframe</title><iframe id="f" width="300" height="120" src="${otherBase}/raf-frame"></iframe>`);
  }
  if (u.pathname === "/dbl-frame") {
    return res.end(`<body style="margin:0"><button id="b" style="margin:8px">Dbl</button>
      <script>window.clicks=0;window.dbls=0;b.onclick=()=>clicks++;b.ondblclick=()=>dbls++;</script>`);
  }
  if (u.pathname === "/dbl-host") {
    return res.end(`<title>Dbl Iframe</title><iframe id="f" width="300" height="100" src="${otherBase}/dbl-frame"></iframe>`);
  }
  if (u.pathname === "/hover-shift-frame") {
    return res.end(`<body style="margin:0"><div id="pad" style="height:0"></div><button id="b" style="margin:8px;height:30px">ShiftBtn</button>
      <script>
        window.hits=0; window.moves=0;
        b.onmouseenter = () => { moves++; pad.style.height = '80px'; };
        b.onclick = () => hits++;
      </script>`);
  }
  if (u.pathname === "/hover-shift-host") {
    return res.end(`<title>Hover Shift</title><iframe id="f" width="300" height="200" src="${otherBase}/hover-shift-frame"></iframe>`);
  }
  if (u.pathname === "/nested-leaf") {
    return res.end(`<body style="margin:0"><button id="leaf" style="margin:8px">Deep Leaf</button><script>window.hits=0;leaf.onclick=e=>{if(e.isTrusted)hits++}</script>`);
  }
  if (u.pathname === "/nested-mid") {
    return res.end(`<body style="margin:0"><iframe id="leafFrame" width="260" height="80" src="${otherBase}/nested-leaf"></iframe>`);
  }
  if (u.pathname === "/nested-host") {
    return res.end(`<title>Nested 2+3</title>
      <iframe id="sameMid" width="320" height="120" src="/nested-mid"></iframe>
      <iframe id="crossMid" width="320" height="120" src="${otherBase}/nested-mid"></iframe>`);
  }
  if (u.pathname === "/large-roles") {
    const filler = "<span></span>".repeat(450);
    return res.end(`<title>Large Roles</title><main>
      ${filler}
      <button>UniqueMain</button>
      <button>DupBtn</button>
      <button>DupBtn</button>
      <button>SharedWithFrame</button>
      <button style="display:none">DispNone</button>
      <button style="visibility:hidden">VisHidden</button>
      <button aria-hidden="true">AriaHidden</button>
      <button hidden>AttrHidden</button>
      <div inert><button>InertBtn</button></div>
      <details><summary>More</summary><button>DetailsHidden</button></details>
      <p>HelloStatic</p>
      <div id="open-host"></div>
      <div id="closed-host"></div>
      <iframe id="sd" srcdoc="<button>SrcdocBtn</button>"></iframe>
      <iframe id="same" src="/same-role-frame"></iframe>
      <iframe id="cross" src="${otherBase}/cross-role-frame"></iframe>
      </main>
      <script>
        document.getElementById('open-host').attachShadow({mode:'open'}).innerHTML = '<button>OpenShadowBtn</button>';
        document.getElementById('closed-host').attachShadow({mode:'closed'}).innerHTML = '<button>ClosedShadowBtn</button>';
      </script>`);
  }
  if (u.pathname === "/same-role-frame") return res.end("<button>SameFrameBtn</button><button>SharedWithFrame</button>");
  if (u.pathname === "/cross-role-frame") return res.end("<button>CrossFrameBtn</button>");
  if (u.pathname === "/bg-scroll") {
    return res.end(`<html style="scroll-behavior:smooth"><title>BgScroll</title>
      <style>
        #box { height: 200px; width: 300px; overflow: auto; scroll-behavior: smooth; border: 1px solid #000; }
        #inner { height: 2000px; }
        #tail { height: 3000px; }
      </style>
      <div id="box"><div id="inner">nested content</div></div>
      <div id="tail">page tail</div></html>`);
  }
  res.end("<title>Blank</title>");
};

const srv4 = createServer(handler), srv6 = createServer(handler);
await new Promise((r) => srv4.listen(0, "127.0.0.1", r));
const { port } = srv4.address();
await new Promise((r) => { srv6.once("error", r); srv6.listen(port, "::1", r); });
const base = `http://127.0.0.1:${port}`;

try {
  for (const [label, ref] of [["live", "31569c3"], ["mine", "WORKTREE"]]) {
    const env = await launchBuild({ name: `frs-${label}`, ref });
    try {
      const { tabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/blank` });
      const { tabId: bgTabId } = await env.request("POST", "/api/tabs/create", { url: `${base}/bg-scroll` });
      const fgPage = await waitFor(() => env.context.pages().find((p) => p.url().includes("/blank")), 10000);
      const bgPage = await waitFor(() => env.context.pages().find((p) => p.url().includes("/bg-scroll")), 10000);
      await fgPage.bringToFront();

      console.log(`\n=== ${label} (${env.sha}) ===`);

      // 1. Iframe click with 1-rAF delayed DOM update: does returned snapshot capture "Saved"?
      {
        let sawSaved = 0;
        const trials = 10;
        for (let i = 0; i < trials; i++) {
          await fgPage.goto(`${base}/raf-host`, { waitUntil: "load" });
          const obs = await env.request("POST", "/api/observe", { tabId });
          const refLine = obs.snapshot.split("\n").find((l) => l.includes('] button "Save"'));
          const btnRef = refLine.match(/\[([^\]]+)\]/)[1];
          const res = await env.request("POST", "/api/actions", {
            tabId, actions: [{ type: "click", target: { ref: btnRef } }],
          });
          if (res.task.observation.snapshot.includes("Saved")) sawSaved++;
        }
        console.log(`iframe 1-rAF update in returned snapshot: ${sawSaved}/${trials}`);
      }

      // 2. Iframe double_click
      {
        await fgPage.goto(`${base}/dbl-host`, { waitUntil: "load" });
        const obs = await env.request("POST", "/api/observe", { tabId });
        const btnRef = obs.snapshot.split("\n").find((l) => l.includes('] button "Dbl"')).match(/\[([^\]]+)\]/)[1];
        await env.request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "double_click", target: { ref: btnRef } }] });
        const f = fgPage.frames().find((x) => x.url().includes("/dbl-frame"));
        console.log("iframe double_click:", await f.evaluate(() => ({ clicks, dbls })));
      }

      // 3. Iframe element shifts on mouseenter (hover-shift)
      {
        await fgPage.goto(`${base}/hover-shift-host`, { waitUntil: "load" });
        const obs = await env.request("POST", "/api/observe", { tabId });
        const btnRef = obs.snapshot.split("\n").find((l) => l.includes('] button "ShiftBtn"')).match(/\[([^\]]+)\]/)[1];
        await env.request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { ref: btnRef } }] });
        const f = fgPage.frames().find((x) => x.url().includes("/hover-shift-frame"));
        console.log("iframe hover-shift:", await f.evaluate(() => ({ hits, moves })));
      }

      // 4. Nested iframes: same->cross (visible in snapshot) vs cross->cross
      {
        await fgPage.goto(`${base}/nested-host`, { waitUntil: "load" });
        await waitFor(async () => {
          const leaves = fgPage.frames().filter((x) => x.url().includes("/nested-leaf"));
          return leaves.length >= 2 && (await Promise.all(leaves.map((f) => f.evaluate(() => !!document.getElementById("leaf")).catch(() => false)))).every(Boolean);
        }, 5000);
        const obs = await env.request("POST", "/api/observe", { tabId });
        const leafLines = obs.snapshot.split("\n").filter((l) => l.includes('] button "Deep Leaf"'));
        const btnRef = leafLines[0]?.match(/\[([^\]]+)\]/)?.[1];
        if (btnRef) {
          await env.request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { ref: btnRef } }] });
        }
        const leaves = fgPage.frames().filter((x) => x.url().includes("/nested-leaf"));
        const leafHits = await Promise.all(leaves.map((f) => f.evaluate(() => hits)));
        console.log("nested iframes (same->cross & cross->cross):", { foundInSnapshot: leafLines.length, leafHits });
      }

      // 4b. Late-added same-origin iframe (added after last observe, clicked by selector+frameId)
      {
        await fgPage.goto(`${base}/blank`, { waitUntil: "load" });
        await fgPage.evaluate(() => { window.stray = 0; addEventListener("click", () => window.stray++); });
        await env.request("POST", "/api/observe", { tabId }); // populates st.frames without the new iframe
        await fgPage.evaluate((url) => new Promise((done) => {
          const f = document.createElement("iframe");
          f.style.marginTop = "120px"; f.width = 300; f.height = 80; f.src = url; f.onload = done;
          document.body.append(f);
        }), `${base}/dbl-frame?late=1`);
        const cdp = await env.context.newCDPSession(fgPage);
        const ft = await cdp.send("Page.getFrameTree");
        const lateFrameId = ft.frameTree.childFrames[0].frame.id;
        await cdp.detach();
        await env.request("POST", "/api/actions", { tabId, observe: "none", actions: [{ type: "click", target: { selector: "#b", frameId: lateFrameId } }] });
        const lateFrame = fgPage.frames().find((x) => x.url().includes("late=1"));
        console.log("late-added same-origin iframe click:", {
          frameClicks: await lateFrame.evaluate(() => clicks),
          mainPageStray: await fgPage.evaluate(() => window.stray),
        });
      }

      // 5. Role lookup on large page (>400 elements)
      {
        await fgPage.goto(`${base}/large-roles`, { waitUntil: "load" });
        await waitFor(async () => {
          const f = fgPage.frames().find((x) => x.url().includes("/cross-role-frame"));
          return f && (await f.evaluate(() => !!document.querySelector("button")).catch(() => false));
        }, 5000);
        const probe = (target) => env.request("POST", "/api/actions", {
          tabId, observe: "none", actions: [{ type: "wait", state: "attached", timeoutMs: 20, target }],
        }).then(() => "FOUND_1", (e) => `${e.code}(${e.message.match(/matches (\d+)/)?.[1] || ""})`);
        const cases = [
          ["UniqueMain", { role: "button", name: "UniqueMain" }],
          ["DupBtn", { role: "button", name: "DupBtn" }],
          ["SharedWithFrame", { role: "button", name: "SharedWithFrame" }],
          ["DispNone", { role: "button", name: "DispNone" }],
          ["VisHidden", { role: "button", name: "VisHidden" }],
          ["AriaHidden", { role: "button", name: "AriaHidden" }],
          ["AttrHidden", { role: "button", name: "AttrHidden" }],
          ["InertBtn", { role: "button", name: "InertBtn" }],
          ["DetailsHidden", { role: "button", name: "DetailsHidden" }],
          ["OpenShadowBtn", { role: "button", name: "OpenShadowBtn" }],
          ["ClosedShadowBtn", { role: "button", name: "ClosedShadowBtn" }],
          ["SrcdocBtn", { role: "button", name: "SrcdocBtn" }],
          ["SameFrameBtn", { role: "button", name: "SameFrameBtn" }],
          ["CrossFrameBtn", { role: "button", name: "CrossFrameBtn" }],
          ["StaticText", { role: "StaticText", name: "HelloStatic" }],
        ];
        const out = {};
        for (const [k, t] of cases) out[k] = await probe(t);
        console.log("large-roles:", JSON.stringify(out));

        // 5b. Page mutates mid-lookup (adds/removes matching button every 1ms while clicking by role)
        await fgPage.evaluate(() => {
          window.mutHits = 0;
          const b = document.createElement("button");
          b.textContent = "MutBtn"; b.onclick = () => window.mutHits++;
          document.body.append(b);
          window.mutInt = setInterval(() => {
            const p = document.createElement("span");
            document.body.append(p);
            p.remove();
          }, 1);
        });
        const mutRes = await env.request("POST", "/api/actions", {
          tabId, observe: "none", actions: [{ type: "click", target: { role: "button", name: "MutBtn" } }],
        }).then(() => "OK", (e) => e.code);
        const mutHits = await fgPage.evaluate(() => { clearInterval(window.mutInt); return window.mutHits; });
        console.log("large-roles mid-mutation click:", { mutRes, mutHits });
      }

      // 6. Background scroll: direct window smooth scroll + /api/actions nested smooth scroller
      {
        const bgVis = await bgPage.evaluate(() => document.visibilityState);
        await env.request("POST", "/api/scroll", { tabId: bgTabId, direction: "down", amount: 500 });
        const winY = await bgPage.evaluate(() => window.scrollY);
        await bgPage.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await env.request("POST", "/api/actions", {
          tabId: bgTabId, observe: "none", actions: [{ type: "scroll", x: 100, y: 100, deltaY: 400 }],
        });
        const boxTop = await bgPage.evaluate(() => document.getElementById("box").scrollTop);
        await env.request("POST", "/api/actions", {
          tabId: bgTabId, observe: "none", actions: [{ type: "scroll", target: { selector: "#box" }, deltaY: 300 }],
        });
        const boxTop2 = await bgPage.evaluate(() => document.getElementById("box").scrollTop);
        console.log("background scroll:", { bgVis, directWinY: winY, actionsNestedPoint: boxTop, actionsNestedTarget: boxTop2 });
      }
    } finally {
      await env.close();
    }
  }
} finally {
  srv4.closeAllConnections?.(); srv6.closeAllConnections?.();
  srv4.close(); srv6.close();
}
