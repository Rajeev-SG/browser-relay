// Local sites for the tasks that need control over timing, dialogs and checking.
// Every click or submit that matters is posted to the server, so what the agent
// actually did is checked, not only what it says.
import { createServer } from "node:http";

export async function startSite(apps) {
  let log = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/log") {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => { log.push(JSON.parse(body)); res.writeHead(204).end(); });
      return;
    }
    const [, app, ...rest] = url.pathname.split("/");
    const html = apps[app]?.(rest.join("/"), url.searchParams);
    if (!html) return res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    log: () => log,
    reset: () => { log = []; },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

export const page = (title, body, script = "") => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px sans-serif;margin:24px;max-width:900px}td,th{border:1px solid #ccc;padding:4px 8px}label{display:block;margin:8px 0}
.overlay{position:fixed;left:0;right:0;bottom:0;top:30%;background:#eef;border-top:2px solid #447;padding:20px}
.modal{position:fixed;inset:0;background:#0008;display:flex;align-items:center;justify-content:center}.modal>div{background:#fff;padding:20px;max-width:420px}</style>
<body>${body}<script>const log=(e,d)=>navigator.sendBeacon("/log",JSON.stringify({e,d}));${script}</script>`;

export const rng = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
