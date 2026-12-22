// Dev operations: one default client call each, on the dev pages in fixtures/.
// check() returns {ok, at}: `at` is the page's own timestamp of the effect, so
// latency is max(call returned, effect happened) - call started.
import { readFile } from "node:fs/promises";
import { readPng } from "./png.mjs";

const close = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 35);
const fx = (name) => async (c) => { const at = await c.page.evaluate((n) => window.fx[n], name); return { ok: Number.isFinite(at), at }; };
const inFrame = (part, name) => async (c) => { const f = c.page.frames().find((x) => x.url().includes(part)); const v = await f.evaluate(() => window.fx); return { ok: Number.isFinite(v[name]) && v.trusted !== false, at: v[name] }; };
const has = (pick) => async (c, r) => ({ ok: String(pick(r)).includes(c.nonce) });
const shot = (pick) => async (c, r) => { const p = readPng(pick(r)); return { ok: close(p.at(100, 60), c.ink), size: `${p.width}x${p.height}`, bytes: Math.round(pick(r).length * 0.75) }; };
const act = (action, extra) => (c) => c.request("POST", "/api/actions", { tabId: c.tabId, sessionId: c.sessionId, actions: [typeof action === "function" ? action(c) : action], ...extra });
const direct = (method, path, body) => (c) => {
  const b = { tabId: c.tabId, sessionId: c.sessionId, ...(typeof body === "function" ? body(c) : body) };
  return method === "GET" ? c.request("GET", `${path}?${new URLSearchParams(b)}`) : c.request("POST", path, b);
};
const refOf = (snapshot, role, name, nth = 0) => ({ ref: snapshot.split("\n").filter((l) => l.includes(`] ${role} ${JSON.stringify(name)}`))[nth].match(/\[([^\]]+)\]/)[1] });
const withRef = (role, name, nth) => async (c) => { c.target = refOf((await c.request("POST", "/api/observe", { tabId: c.tabId, sessionId: c.sessionId })).snapshot, role, name, nth); };
const freshFrames = async (c) => { await c.page.evaluate(() => { for (const id of ["same", "cross"]) { const f = document.getElementById(id); f.src = f.src; } }); await c.page.waitForLoadState("load"); await Promise.all(["ops-frame.html"].map(() => c.page.waitForFunction(() => document.getElementById("same").contentDocument?.readyState === "complete"))); for (const f of c.page.frames()) await f.waitForLoadState("load").catch(() => {}); };
const appear = (c) => c.page.evaluate((ms) => window.appear(ms), 60 + (c.rep * 37) % 90);
const y = (want) => async (c) => { const s = await c.page.evaluate(() => ({ y: scrollY, at: window.fx.scroll })); return { ok: s.y === want, at: s.at }; };

export const OPS = [
  // direct commands: what `browser-relay <cmd>` and the MCP browser_* tools send
  { id: "tabs", run: (c) => c.request("GET", "/api/tabs"), check: async (c, r) => ({ ok: r.tabs.length >= 2 }) },
  { id: "eval", run: direct("POST", "/api/eval", { expression: "document.getElementById('nonce').textContent" }), check: has((r) => r.result.value) },
  { id: "snapshot", run: direct("GET", "/api/snapshot"), check: has((r) => r.snapshot) },
  { id: "click", run: direct("POST", "/api/click", { selector: "#go" }), check: fx("click") },
  { id: "type", run: direct("POST", "/api/type", { selector: "#q", text: "abc" }), check: fx("input") },
  { id: "type_clear_submit", run: direct("POST", "/api/type", { selector: "#q", text: "abc", clear: true, submit: true }), check: fx("enter") },
  { id: "key", prep: (c) => c.page.evaluate(() => document.getElementById("q").focus()), run: direct("POST", "/api/key", { key: "a" }), check: fx("input") },
  { id: "scroll", run: direct("POST", "/api/scroll", { direction: "down", amount: 500 }), check: y(500) },
  // wait: time from the element appearing to the call returning
  { id: "wait_overshoot", prep: appear, overshoot: "late", run: direct("POST", "/api/wait", { selector: "#ready" }), check: fx("late") },
  { id: "navigate", run: direct("POST", "/api/navigate", (c) => ({ url: `${c.base}/ops-nav.html?a=${c.rep}` })), check: async (c, r) => ({ ok: (await c.page.evaluate(() => document.getElementById("nav-title").textContent)) === `Section ${c.rep}` && r.title === "Section page" && r.url.endsWith(`a=${c.rep}`) }), leaves: true },
  { id: "screenshot", run: direct("GET", "/api/screenshot"), check: shot((r) => r.data) },
  { id: "screenshot_full", run: direct("GET", "/api/screenshot", { fullPage: "true" }), check: shot((r) => r.data) },
  // photographic content: PNG compression dominates
  { id: "photo_shot", page: "ops-photo.html", heavy: true, run: direct("GET", "/api/screenshot"), check: shot((r) => r.data) },
  // observation and grouped actions, default options (observe: snapshot)
  { id: "read", run: direct("POST", "/api/read"), check: has((r) => r.snapshot) },
  { id: "observe", run: direct("POST", "/api/observe"), check: has((r) => r.snapshot) },
  { id: "observe_shot", run: direct("POST", "/api/observe", { mode: "screenshot" }), check: shot((r) => r.data) },
  { id: "a_click", run: act({ type: "click", target: { selector: "#go" } }), check: fx("click") },
  { id: "a_click_ref", prep: withRef("button", "Run query"), run: act((c) => ({ type: "click", target: c.target })), check: fx("click") },
  { id: "a_click_role", run: act({ type: "click", target: { role: "button", name: "Run query" } }), check: fx("click") },
  { id: "a_click_shadow", run: act({ type: "click", target: { selector: "#deep" } }), check: fx("deep") },
  { id: "a_fill", run: act({ type: "fill", target: { selector: "#q" }, text: "abc" }), check: fx("input") },
  { id: "a_select", run: act({ type: "select", target: { selector: "#owner" }, value: "ben" }), check: fx("select") },
  { id: "a_check", run: act({ type: "check", target: { selector: "#flag" }, checked: true }), check: fx("check") },
  { id: "a_hover", prep: (c) => c.page.mouse.move(5, 5), run: act({ type: "hover", target: { selector: "#menu" } }), check: fx("hover") },
  { id: "a_scroll", run: act({ type: "scroll", x: 400, y: 200, deltaY: 500 }), check: y(500) },
  { id: "a_wait_overshoot", prep: appear, overshoot: "late", run: act({ type: "wait", target: { selector: "#ready" } }), check: fx("late") },
  { id: "a_wait_role_overshoot", prep: appear, overshoot: "late", run: act({ type: "wait", target: { role: "StaticText", name: "ready" } }), check: fx("late") },
  { id: "a_navigate", run: act((c) => ({ type: "navigate", url: `${c.base}/ops-nav.html?a=${c.rep}` })), check: async (c, r) => ({ ok: r.task.observation.snapshot.includes(`Section ${c.rep}`) }), leaves: true },
  // iframes
  { id: "a_frame_same", prep: async (c) => { await freshFrames(c); await withRef("button", "Frame action", 0)(c); }, run: act((c) => ({ type: "click", target: c.target })), check: inFrame("ops-frame.html", "click"), pickFrame: "same" },
  { id: "a_frame_cross", prep: async (c) => { await freshFrames(c); await withRef("button", "Frame action", 1)(c); }, run: act((c) => ({ type: "click", target: c.target })), check: inFrame("x=1", "click") },
  { id: "a_frame_cross_fill", prep: withRef("textbox", "Memo", 1), run: act((c) => ({ type: "fill", target: c.target, text: "m" })), check: inFrame("x=1", "input") },
  // large DOM
  { id: "large_observe", page: "ops-large.html", heavy: true, run: direct("POST", "/api/observe"), check: has((r) => r.snapshot) },
  { id: "large_click_role", page: "ops-large.html", heavy: true, run: act({ type: "click", target: { role: "button", name: "Select person 512" } }), check: fx("p512") },
  // hidden tab
  { id: "bg_observe", bg: true, run: direct("POST", "/api/observe"), check: has((r) => r.snapshot) },
  { id: "bg_click", bg: true, run: direct("POST", "/api/click", { selector: "#go" }), check: fx("click") },
  { id: "bg_a_click", bg: true, run: act({ type: "click", target: { selector: "#go" } }), check: fx("click") },
  { id: "bg_a_fill", bg: true, run: act({ type: "fill", target: { selector: "#q" }, text: "abc" }), check: fx("input") },
  { id: "bg_a_scroll", bg: true, run: act({ type: "scroll", x: 400, y: 200, deltaY: 500 }), check: async (c) => ({ ok: (await c.page.evaluate(() => scrollY)) === 500 }) },
  { id: "bg_screenshot", bg: true, run: direct("GET", "/api/screenshot"), check: shot((r) => r.data) },
  { id: "tab_open_close", run: async (c) => { const t = await c.request("POST", "/api/tabs/create", { url: `${c.base}/ops-nav.html?a=9`, sessionId: c.sessionId }); await c.request("POST", "/api/tabs/close", { tabId: t.tabId, sessionId: c.sessionId }); return t; }, check: async (c, r) => ({ ok: !!r.tabId }) },
  // whole CLI process, and one MCP call over stdio
  { id: "cli_read", cli: (c) => ["read", "--tab", c.tabId], check: has((r) => r.stdout) },
  { id: "cli_eval", cli: (c) => ["eval", "document.getElementById('nonce').textContent", "--tab", c.tabId], check: has((r) => r.stdout) },
  { id: "cli_click", cli: (c) => ["click", "#go", "--tab", c.tabId], check: fx("click") },
  { id: "cli_tabs", cli: () => ["tabs"], check: async (c, r) => ({ ok: r.stdout.includes(c.tabId) }) },
  { id: "cli_screenshot", cli: (c) => ["screenshot", c.file, "--tab", c.tabId], check: async (c) => shot((r) => r)(c, (await readFile(c.file)).toString("base64")) },
  { id: "mcp_observe", mcp: (c) => ["browser_observe", { tabId: c.tabId }], check: has((r) => r.content[0].text) },
  { id: "mcp_click", mcp: (c) => ["browser_click", { tabId: c.tabId, selector: "#go" }], check: fx("click") },
  { id: "mcp_photo", page: "ops-photo.html", heavy: true, mcp: (c) => ["browser_screenshot", { tabId: c.tabId }], check: async (c, r) => shot((x) => x)(c, r.content.find((x) => x.type === "image").data) },
  { id: "mcp_screenshot", mcp: (c) => ["browser_screenshot", { tabId: c.tabId }], check: async (c, r) => shot((x) => x)(c, (r.content.find((x) => x.type === "image") || { data: JSON.parse(r.content[0].text).data }).data) },
];
