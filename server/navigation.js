// `navigate` gives every page NAV_SETTLE_MS before it reports the title and
// address. Callers rely on that time: a page can be silent and still have a
// timer running that will render, fetch or redirect, and nothing outside the
// page can see it.
//
// `returnWhenQuiet: true` gives that up for speed. The time is then only a
// ceiling, and navigate returns earlier when
//   - the new document's load event has fired,
//   - none of its requests is still in flight, and
//   - neither the network nor the DOM has changed for NAV_QUIET_MS.
// Anything that cannot be told (missing events, streams, pages that never go
// quiet, failed navigations) still waits for the ceiling.
export const NAV_SETTLE_MS = 500;
export const NAV_QUIET_MS = 100;

// Held by reference, so nothing is added to the page. The daemon keeps the time
// because timers inside a hidden tab only run about once a second. Our own
// activity glow and favicon frames are not page activity.
const WATCH_DOM = `(() => {
  let at = performance.now();
  const ours = n => n.dataset?.browserRelayActivity || n.dataset?.browserRelayOverlay || (n.localName === 'link' && n.relList.contains('icon'));
  const page = r => !ours(r.target) && (r.type !== 'childList' || [...r.addedNodes, ...r.removedNodes].some(n => !ours(n)));
  const seen = records => { if (records.some(page)) at = performance.now(); };
  const observer = new MutationObserver(seen);
  observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  return { read() { seen(observer.takeRecords()); return { quiet: performance.now() - at, title: document.title, url: location.href }; }, stop() { observer.disconnect(); } };
})()`;

export function createNavigationWatch() {
  const inflight = new Map(), committed = new Set();
  let loader = null, loaded = false, sawDocument = false, lastNetwork = Date.now(), wake = () => {};
  const sleep = (ms) => new Promise((resolve) => {
    const timer = setTimeout(done, Math.max(0, ms));
    function done() { clearTimeout(timer); wake = () => {}; resolve(); }
    wake = done;
  });

  function event(method, params = {}) {
    if (method === "Page.frameNavigated" && params.frame && !params.frame.parentId) {
      loader = params.frame.loaderId;
      committed.add(loader);
      loaded = false;
      // Requests of the document that was just replaced no longer matter.
      for (const [id, owner] of inflight) if (owner !== loader) inflight.delete(id);
    } else if (method === "Page.loadEventFired") loaded = loader !== null;
    else if (method === "Network.requestWillBeSent") {
      inflight.set(params.requestId, params.loaderId);
      if (params.type === "Document") sawDocument = true;
      lastNetwork = Date.now();
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      inflight.delete(params.requestId);
      lastNetwork = Date.now();
    } else return;
    wake();
  }

  async function quietPage(send, navigation, deadline) {
    const sameDocument = !navigation.loaderId;
    // A network navigation must have shown us its own document request;
    // otherwise requests are invisible here and silence proves nothing.
    const idle = () => !inflight.size && (sameDocument || (loaded && sawDocument && committed.has(navigation.loaderId)));
    let dom = null;
    const call = async (name) => (await send("Runtime.callFunctionOn", { objectId: dom, functionDeclaration: `function(){return this.${name}()}`, returnByValue: true }))?.result?.value;
    try {
      while (Date.now() < deadline) {
        if (!idle()) { await sleep(deadline - Date.now()); continue; }
        try {
          dom ||= (await send("Runtime.evaluate", { expression: WATCH_DOM }))?.result?.objectId;
          const page = await call("read");
          const quiet = Math.min(page.quiet, Date.now() - lastNetwork);
          if (idle() && quiet >= NAV_QUIET_MS) return { title: page.title, url: page.url };
          await sleep(Math.min(NAV_QUIET_MS - quiet + 1, deadline - Date.now()));
        } catch {
          // The document was replaced under us (a redirect): watch the new one.
          dom = null;
          await sleep(Math.min(10, deadline - Date.now()));
        }
      }
      return null;
    } finally {
      if (dom) void call("stop").catch(() => {}).then(() => send("Runtime.releaseObject", { objectId: dom })).catch(() => {});
    }
  }

  // {title, url} once settled, or null when the ceiling was reached first.
  async function settled(send, navigation) {
    const deadline = Date.now() + NAV_SETTLE_MS;
    let timer;
    const ceiling = new Promise((resolve) => { timer = setTimeout(resolve, NAV_SETTLE_MS, null); });
    try { return navigation?.errorText || !navigation ? await ceiling : await Promise.race([quietPage(send, navigation, deadline), ceiling]); }
    finally { clearTimeout(timer); wake(); }
  }
  return { event, settled };
}
