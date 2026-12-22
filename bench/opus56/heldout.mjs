// HELD-OUT SET v2. Frozen before any Opus 5.6 optimisation; see OPUS56.md.
// Do not tune on these tasks. Dev work uses ops.mjs and bench/lib/tasks.mjs.
//
// Every task is written the way a client would drive the page (normal HTTP SDK
// transport, default options, no fastPath/batch/ws/cache) and is judged only
// by page state or screenshot pixels read outside Browser Relay.
import { readPng } from "./png.mjs";

const refOf = (snapshot, role, name) => {
  const line = snapshot.split("\n").find((l) => l.includes(`] ${role} ${JSON.stringify(name)}`));
  if (!line) throw new Error(`no ${role} ${JSON.stringify(name)} in observation`);
  return { ref: line.match(/\[([^\]]+)\]/)[1] };
};
const frameOf = (page, part) => page.frames().find((f) => f.url().includes(part));
const session = (page, key) => page.evaluate((k) => JSON.parse(sessionStorage.getItem(k) || "null"), key);
// Dark inks only: the activity glow may lighten screenshot pixels a little, and
// the untouched page is white or #ddd, so a missed update can never pass.
const ink = (rep) => [20 + (rep * 37) % 130, 20 + (rep * 53) % 130, 20 + (rep * 71) % 130];
const sameInk = (shot, x, y, want) => { const got = readPng(shot).at(x, y); return got.every((v, i) => Math.abs(v - want[i]) <= 35); };

export const HELDOUT_V2 = [
  {
    id: "v2_frames_approval", path: () => "/ho-approval.html", ready: "load",
    about: "nested cross-site iframes, one below the fold; trusted clicks required",
    run: async ({ act, observe }) => {
      const { snapshot } = await observe();
      await act([
        { type: "click", target: refOf(snapshot, "button", "Accept risk") },
        { type: "fill", target: refOf(snapshot, "textbox", "Reviewer note"), text: "Checked rollback plan" },
        { type: "click", target: refOf(snapshot, "button", "Save note") },
        { type: "check", target: refOf(snapshot, "checkbox", "I have reviewed the change"), checked: true },
        { type: "click", target: refOf(snapshot, "button", "Sign off") },
      ]);
    },
    verify: async ({ page }) =>
      (await frameOf(page, "ho-approval-risk").evaluate(() => document.body.dataset.ok)) === "1" &&
      (await frameOf(page, "ho-approval-notes").evaluate(() => document.body.dataset.note)) === "Checked rollback plan" &&
      (await frameOf(page, "ho-approval-sign").evaluate(() => document.body.dataset.signed)) === "1",
  },
  {
    id: "v2_shadow_settings", path: () => "/ho-settings.html",
    about: "form controls two open shadow roots deep",
    run: async ({ act, observe }) => {
      await observe();
      await act([
        { type: "fill", target: { selector: ".ws-name" }, text: "Northwind" },
        { type: "select", target: { selector: ".ws-region" }, value: "sg" },
        { type: "check", target: { role: "switch", name: "Weekly digest" }, checked: true },
        { type: "click", target: { role: "button", name: "Save settings" } },
        { type: "wait", target: { selector: "#saved[data-saved]" } },
      ]);
    },
    verify: async ({ page }) => {
      const s = await session(page, "ho-settings");
      return s?.name === "Northwind" && s.region === "sg" && s.digest === true;
    },
  },
  {
    id: "v2_large_catalog", path: () => "/ho-catalog.html",
    about: "2,500-row table (about 30k elements), role/name locator",
    run: async ({ act, observe }) => {
      await observe();
      await act([
        { type: "click", target: { role: "button", name: "Reserve SKU-1873" } },
        { type: "wait", target: { selector: '#cart[data-count="1"]' } },
      ]);
    },
    verify: async ({ page }) => (await page.evaluate(() => document.getElementById("cart").dataset.skus)) === "1873",
  },
  {
    id: "v2_background_inbox", path: () => "/ho-inbox.html", background: true,
    about: "hidden tab: read, filter, archive, clear, scroll",
    run: async ({ act, request, tabId, sessionId }) => {
      await request("POST", "/api/read", { tabId, sessionId });
      await act([
        { type: "fill", target: { role: "textbox", name: "Filter messages" }, text: "renewal" },
        { type: "click", target: { role: "button", name: "Archive message 9" } },
        { type: "wait", target: { selector: '#count[data-shown="11"]' } },
        { type: "fill", target: { selector: "#filter" }, text: "" },
        { type: "scroll", x: 300, y: 300, deltaY: 400 },
      ]);
    },
    verify: async ({ page }) => {
      const s = await page.evaluate(() => ({ a: document.body.dataset.archived, y: scrollY, n: document.getElementById("count").dataset.shown, v: document.visibilityState }));
      return s.v === "hidden" && s.a === "9" && s.y === 400 && s.n === "59";
    },
  },
  {
    id: "v2_background_article", path: () => "/ho-article.html", background: true,
    about: "hidden tab whose page sets scroll-behavior:smooth, direct scroll command",
    run: async ({ request, tabId, sessionId }) => { await request("POST", "/api/scroll", { tabId, sessionId, direction: "down", amount: 600 }); },
    verify: async ({ page }) => (await page.evaluate(() => scrollY)) === 600,
  },
  {
    id: "v2_direct_ticket", path: () => "/ho-chart.html",
    about: "direct commands as the CLI and MCP tools send them: navigate, snapshot, type, wait, click, screenshot",
    params: (rep) => ({ ink: ink(rep) }),
    run: async ({ request, tabId, sessionId, base, params }) => {
      const s = { tabId, sessionId };
      await request("POST", "/api/navigate", { ...s, url: `${base}/ho-ticket.html?ink=${params.ink.join(",")}` });
      await request("GET", `/api/snapshot?tabId=${tabId}&sessionId=${sessionId}`);
      await request("POST", "/api/type", { ...s, selector: "#subject", text: "Export stalls at 90%", clear: true });
      await request("POST", "/api/type", { ...s, selector: "#tag", text: "exports", submit: true });
      await request("POST", "/api/wait", { ...s, selector: ".tag" });
      await request("POST", "/api/click", { ...s, selector: "#raise" });
      await request("POST", "/api/wait", { ...s, selector: "#confirm-btn" });
      await request("POST", "/api/click", { ...s, selector: "#confirm-btn" });
      const shot = await request("GET", `/api/screenshot?tabId=${tabId}&sessionId=${sessionId}`);
      return { shot: shot.data };
    },
    verify: async ({ page, result, params }) => {
      const s = await session(page, "ho-ticket");
      // `clear` in the direct type command sends Ctrl+A, which is not select-all
      // on macOS, so existing builds keep the old text. Only the typed text is
      // required here; clearing itself is covered by a separate probe.
      return s?.subject?.includes("Export stalls at 90%") && s.tags.join() === "exports" && sameInk(result.shot, 40, 40, params.ink);
    },
  },
  {
    id: "v2_feed_scroll", path: () => "/ho-feed.html",
    about: "foreground wheel scrolling through a lazily growing feed",
    run: async ({ act, scroll }) => {
      for (let i = 0; i < 3; i++) await scroll({ type: "scroll", x: 400, y: 300, deltaY: 900 });
      await act([{ type: "click", target: { role: "button", name: "Star event 14" } }]);
    },
    verify: async ({ page }) => {
      const s = await page.evaluate(() => ({ star: document.body.dataset.starred, y: scrollY, n: document.querySelectorAll("article").length }));
      return s.star === "Star event 14" && s.y > 0 && s.n >= 16;
    },
  },
  {
    id: "v2_page_wizard", path: () => "/ho-chart.html",
    about: "three server-rendered pages (40 ms each), form submits that navigate",
    run: async ({ act, base }) => {
      await act([
        { type: "navigate", url: `${base}/ho-wizard.html?step=1` },
        { type: "fill", target: { role: "textbox", name: "Team name" }, text: "Harbour" },
        { type: "click", target: { role: "button", name: "Continue" } },
        { type: "wait", target: { role: "combobox", name: "Plan" } },
        { type: "select", target: { role: "combobox", name: "Plan" }, value: "pro" },
        { type: "click", target: { role: "button", name: "Continue" } },
        { type: "wait", target: { role: "spinbutton", name: "Seats" } },
        { type: "fill", target: { selector: "input[name=seats]" }, text: "12" },
        { type: "click", target: { role: "button", name: "Continue" } },
        { type: "wait", target: { role: "heading", name: "All set" } },
      ]);
    },
    verify: async ({ page }) => {
      const s = await page.evaluate(() => ["team", "plan", "seats"].map((k) => sessionStorage.getItem(`wiz-${k}`)).join("/") + "/" + document.getElementById("out").dataset.done);
      return s === "Harbour/pro/12/1";
    },
    reset: (page) => page.evaluate(() => sessionStorage.clear()),
  },
  {
    id: "v2_visual_chart", path: (p) => `/ho-chart.html?ink=${p.ink.join(",")}`,
    about: "click that redraws a canvas on the next frame, then a screenshot",
    params: (rep) => ({ ink: ink(rep + 3) }),
    run: async ({ act, request, tabId, sessionId }) => {
      await act([{ type: "click", target: { role: "button", name: "Stacked view" } }]);
      const shot = await request("POST", "/api/observe", { tabId, sessionId, mode: "screenshot" });
      return { shot: shot.data };
    },
    verify: async ({ page, result, params }) => (await page.evaluate(() => document.getElementById("mode").textContent)) === "Stacked" && sameInk(result.shot, 100, 100, params.ink),
  },
];
