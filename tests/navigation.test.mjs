import test from "node:test";
import assert from "node:assert/strict";
import { createNavigationWatch, NAV_QUIET_MS, NAV_SETTLE_MS } from "../server/navigation.js";

// A page whose DOM last changed at `changedAt` (ms, Date.now clock).
function fakePage() {
  const page = { changedAt: 0, reads: 0 };
  page.send = async (method, params) => {
    if (method === "Runtime.evaluate") return { result: { objectId: "o1" } };
    if (/read/.test(params?.functionDeclaration || "")) { page.reads++; return { result: { value: { quiet: Date.now() - page.changedAt, title: "T", url: "http://x.test/" } } }; }
    return {};
  };
  return page;
}
const start = (watch, loader = "L1", request = "R1") => {
  watch.event("Network.requestWillBeSent", { requestId: request, loaderId: loader, type: "Document" });
  watch.event("Page.frameNavigated", { frame: { id: "F", loaderId: loader } });
};
const timed = async (promise) => { const t = Date.now(); const value = await promise; return { value, ms: Date.now() - t }; };

test("a loaded, silent page settles after one quiet window", async () => {
  const watch = createNavigationWatch(), page = fakePage();
  start(watch); watch.event("Network.loadingFinished", { requestId: "R1" }); watch.event("Page.loadEventFired");
  const { value, ms } = await timed(watch.settled(page.send, { loaderId: "L1" }));
  assert.deepEqual(value, { title: "T", url: "http://x.test/" });
  assert(ms >= NAV_QUIET_MS - 5 && ms < NAV_SETTLE_MS - 100, `${ms} ms`);
});

test("anything unproven waits for the full ceiling", async () => {
  const cases = {
    "load event missing": (w) => { start(w); w.event("Network.loadingFinished", { requestId: "R1" }); },
    "request still in flight": (w) => { start(w); w.event("Network.loadingFinished", { requestId: "R1" }); w.event("Network.requestWillBeSent", { requestId: "R2", loaderId: "L1", type: "Fetch" }); w.event("Page.loadEventFired"); },
    "network events not visible": (w) => { w.event("Page.frameNavigated", { frame: { id: "F", loaderId: "L1" } }); w.event("Page.loadEventFired"); },
    "only the previous document loaded": (w) => { start(w, "L0", "R0"); w.event("Network.loadingFinished", { requestId: "R0" }); w.event("Page.loadEventFired"); },
  };
  await Promise.all(Object.entries(cases).map(async ([name, arrange]) => {
    const watch = createNavigationWatch(); arrange(watch);
    const { value, ms } = await timed(watch.settled(fakePage().send, { loaderId: "L1" }));
    assert.equal(value, null, name); assert(ms >= NAV_SETTLE_MS - 5, `${name}: ${ms} ms`);
  }));
  const failed = await timed(createNavigationWatch().settled(fakePage().send, { loaderId: "L1", errorText: "net::ERR" }));
  assert.equal(failed.value, null); assert(failed.ms >= NAV_SETTLE_MS - 5);
});

test("late requests and DOM changes restart the quiet window; a hung page call cannot outlast the ceiling", async () => {
  const watch = createNavigationWatch(), page = fakePage();
  start(watch); watch.event("Network.loadingFinished", { requestId: "R1" }); watch.event("Page.loadEventFired");
  setTimeout(() => watch.event("Network.requestWillBeSent", { requestId: "R2", loaderId: "L1", type: "Fetch" }), 60);
  setTimeout(() => { watch.event("Network.loadingFinished", { requestId: "R2" }); page.changedAt = Date.now(); }, 180);
  const { value, ms } = await timed(watch.settled(page.send, { loaderId: "L1" }));
  assert.equal(value?.title, "T"); assert(ms >= 180 + NAV_QUIET_MS - 10, `${ms} ms`);
  const hung = createNavigationWatch(); start(hung); hung.event("Network.loadingFinished", { requestId: "R1" }); hung.event("Page.loadEventFired");
  const stuck = await timed(hung.settled(() => new Promise(() => {}), { loaderId: "L1" }));
  assert.equal(stuck.value, null); assert(stuck.ms < NAV_SETTLE_MS + 150);
});
