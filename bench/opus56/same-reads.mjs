#!/usr/bin/env node
// Differential check: do two builds read every fixture page identically?
// Compares full observations (text, node list with parents and scopes, frames,
// warnings) in every mode, twice, with a DOM change in between.
// Usage: node bench/opus56/same-reads.mjs [baseline-ref]
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { HERE, ROOT, launchBuild, startFixtures } from "./env.mjs";
import { openTabs } from "./run-heldout.mjs";

const EXTRA = `<div role="button">  spaced
 name </div><button aria-hidden="true">hid</button><div role="group" aria-label="G1"><div role="region" aria-label="R1"><button>deep</button><p><a href="/x">link <b>bold</b></a></p></div></div><img alt="pic"><table><tr><td>c<th>h</table><details><summary>Sum</summary>in</details><h3>Repeat</h3><select multiple><option>o1<option>o2</select><input type=search value=s><input type=password value=secret><svg role=img aria-label=S></svg><fieldset><legend>L</legend><input type=radio checked></fieldset>`;
const [base, mine] = await Promise.all([launchBuild({ name: "base", ref: process.argv[2] || "31569c3" }), launchBuild({ name: "mine", ref: "WORKTREE" })]);
let compared = 0, different = 0;
const normal = (r) => {
  const ids = new Map(), frame = (id) => (ids.has(id) || ids.set(id, `F${ids.size}`), ids.get(id));
  for (const f of r.frames) frame(f.id);
  let s = JSON.stringify({ ...r, observationId: 0, capturedAt: 0, etag: 0, nextCursor: !!r.nextCursor });
  for (const [id, name] of ids) s = s.replaceAll(id, name);
  return s.replace(/\be[0-9a-f]{8}_(\d+)/g, "e_$1");
};
try {
  for (const dir of [join(HERE, "fixtures"), join(HERE, "../fixtures"), join(ROOT, "tests/fixtures")]) {
    const fx = await startFixtures(dir);
    for (const file of readdirSync(dir).filter((f) => /^[\w-]+\.html$/.test(f))) {
      const seen = [];
      for (const env of [base, mine]) {
        env.tabs ||= await openTabs(env, fx.base, file);
        const { page, tabId } = env.tabs.foreground, out = [];
        await page.goto(`${fx.base}/${file}`, { waitUntil: "load" });
        await page.waitForTimeout(150);
        for (const round of [0, 1]) {
          for (const body of [{ includeNodes: true }, { mode: "read", includeNodes: true }, { mode: "compact" }, { maxLength: 500 }]) out.push(normal(await env.request("POST", "/api/observe", { tabId, ...body })));
          if (!round) await page.evaluate((html) => document.body.insertAdjacentHTML("afterbegin", html), EXTRA);
        }
        seen.push(out);
      }
      seen[0].forEach((text, i) => {
        compared++;
        if (text === seen[1][i]) return;
        different++;
        let at = 0; while (text[at] === seen[1][i][at]) at++;
        console.log(`${file} read ${i} differs\n  base ${text.slice(Math.max(0, at - 80), at + 160)}\n  mine ${seen[1][i].slice(Math.max(0, at - 80), at + 160)}`);
      });
    }
    await fx.close();
  }
  console.log(`${compared} reads compared, ${different} different`);
} finally { await Promise.all([base.close(), mine.close()]); }
if (different) process.exitCode = 1;
