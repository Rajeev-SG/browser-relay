// Local fixtures. The 40-page task keeps its state server-side, so the final
// code can only be had by doing what each page asked: it is a hash of the path
// taken and every choice submitted. Frozen once scored runs begin.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const PAGES = 40;
const SECRET = "relay-pilot-kill-test";
const WORDS = "account billing region ledger archive profile contact delivery summary record review policy window batch supplier invoice team notice schedule audit".split(" ");
const h = (...p) => createHash("sha256").update(p.join("|")).digest();
const pick = (list, ...seed) => list[h(...seed).readUInt32BE(0) % list.length];

// Which pages need something first, and what, for this run.
function need(run, n) {
  if (n === 7) return { kind: "tick", label: pick(["I have checked the billing address", "I accept the data handling terms"], run, n), other: "Send me product news" };
  if (n === 15) { const options = ["Harbour Freight", "Northline", "Kestrel Post", "Blue Fern"]; return { kind: "pick", label: "Courier", options, want: pick(options, run, n) }; }
  if (n === 22) { const names = ["Handling notes", "Customs notes"]; const open = pick(names, run, n); return { kind: "expand", open, names }; }
  if (n === 31) { const options = ["Weekly", "Fortnightly", "Monthly", "Quarterly"]; return { kind: "pick", label: "Report frequency", options, want: pick(options, run, n) }; }
  if (n === 38) return { kind: "tick", label: pick(["Keep a copy for our records", "Flag this account for yearly review"], run, n), other: "Share usage with partners" };
  return null;
}

// What the browser submits from page n when the page's request was followed.
export function correctSubmission(run, n) {
  const x = need(run, n);
  if (!x) return "";
  if (x.kind === "tick") return `tick:${x.label}`;
  if (x.kind === "pick") return `pick:${x.want}`;
  return `expand:${x.open}`;
}
const submissionOf = (run, n, q) => {
  const x = need(run, n);
  if (!x) return "";
  if (x.kind === "tick") return `tick:${[q.get("a") && x.label, q.get("b") && x.other].filter(Boolean).join("+")}`;
  if (x.kind === "pick") return `pick:${q.get("a") || ""}`;
  return `expand:${x.names.filter((_, i) => q.get(`o${i}`) === "1").join("+")}`;
};
const codeOf = (run, path) => h(SECRET, run, JSON.stringify(path)).toString("hex").slice(0, 6).toUpperCase();
export const expectedCode = (run) => codeOf(run, Array.from({ length: PAGES }, (_, i) => [i + 1, correctSubmission(run, i + 1)]));

const style = "<style>body{font:15px system-ui;margin:24px;max-width:720px}nav a{margin-right:12px}button,select{font:inherit;padding:6px 14px}fieldset{margin:16px 0}footer{margin-top:28px;color:#666}</style>";
const doc = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>${style}${body}</html>`;
const sentence = (...seed) => Array.from({ length: 14 }, (_, i) => pick(WORDS, ...seed, i)).join(" ").replace(/^./, (c) => c.toUpperCase()) + ".";

function stepPage(run, n) {
  const x = need(run, n);
  let extra = "";
  if (x?.kind === "tick") extra = `<fieldset><p><strong>Before continuing, tick “${x.label}”.</strong></p><label><input type="checkbox" name="b" value="1"> ${x.other}</label><br><label><input type="checkbox" name="a" value="1"> ${x.label}</label></fieldset>`;
  if (x?.kind === "pick") extra = `<fieldset><p><strong>Before continuing, set ${x.label.toLowerCase()} to “${x.want}”.</strong></p><label>${x.label} <select name="a"><option value="">Choose…</option>${x.options.map((o) => `<option value="${o}">${o}</option>`).join("")}</select></label></fieldset>`;
  if (x?.kind === "expand") extra = `<fieldset><p><strong>Before continuing, open the “${x.open}” section.</strong></p>${x.names.map((name, i) => `<input type="hidden" name="o${i}" value="0"><button type="button" aria-expanded="false" onclick="const s=this.nextElementSibling;s.hidden=!s.hidden;this.setAttribute('aria-expanded',!s.hidden);this.previousElementSibling.value=1">${name}</button><div hidden><p>${sentence(run, n, name)}</p></div>`).join(" ")}</fieldset>`;
  return doc(`Account setup: page ${n} of ${PAGES}`, `
<nav><a href="#help">Help centre</a><a href="#contact">Contact support</a><a href="#terms">Terms</a></nav>
<h1>Page ${n} of ${PAGES}: ${pick(WORDS, run, "t", n)} ${pick(WORDS, run, "u", n)}</h1>
<p>${sentence(run, n, 1)}</p><p>${sentence(run, n, 2)}</p>
<form method="get" action="/wizard"><input type="hidden" name="run" value="${run}"><input type="hidden" name="from" value="${n}">
${extra}
<button name="go" value="back">Back</button> <button name="go" value="save">Save draft</button> <button name="go" value="next">Next</button></form>
<footer>${sentence(run, n, 3)}</footer>`);
}

export async function startFixtures() {
  const paths = new Map(); // run → [[page, submission]]
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1"), q = url.searchParams;
    const send = (html, status = 200) => setTimeout(() => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
    }, 40);
    if (url.pathname === "/wizard") {
      const run = q.get("run") || "0", from = Number(q.get("from") || 0), go = q.get("go");
      if (!from) { paths.set(run, []); return send(stepPage(run, 1)); }
      if (go === "back") return send(stepPage(run, Math.max(1, from - 1)));
      if (go !== "next") return send(stepPage(run, from));
      const path = paths.get(run) || [];
      paths.set(run, path);
      path.push([from, submissionOf(run, from, q)]);
      if (from < PAGES) return send(stepPage(run, from + 1));
      return send(doc("Account setup complete", `<h1>All done</h1><p role="status">Your completion code is <strong id="code">${codeOf(run, path)}</strong></p>`));
    }
    const name = url.pathname.slice(1);
    const dir = name === "practice.html" ? "./" : "../opus56/heldout/";
    if (!["practice.html", "ho-wizard.html", "ho-ticket.html"].includes(name)) return send("not found", 404);
    send(await readFile(fileURLToPath(new URL(dir + name, import.meta.url)), "utf8"));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
