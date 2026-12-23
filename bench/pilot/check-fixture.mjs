// No model, no browser: the right submissions give the expected code, one wrong choice does not.
import assert from "node:assert/strict";
import { startFixtures, expectedCode, correctSubmission, PAGES } from "./fixtures.mjs";

const f = await startFixtures();
const drive = async (run, spoil) => {
  let html = await (await fetch(`${f.base}/wizard?run=${run}`)).text();
  for (let n = 1; n <= PAGES; n++) {
    const q = new URLSearchParams({ run, from: n, go: "next" });
    const [kind, value] = correctSubmission(run, n).split(":");
    if (kind === "tick") q.set("a", "1");
    if (kind === "pick") q.set("a", value);
    if (kind === "expand") q.set(`o${["Handling notes", "Customs notes"].indexOf(value)}`, "1");
    if (n === spoil) q.delete([...q.keys()].at(-1));
    if (n === spoil) q.set("go", "next");
    html = await (await fetch(`${f.base}/wizard?${q}`)).text();
  }
  return html.match(/id="code">(\w+)</)?.[1];
};
try {
  for (const run of ["1", "2", "7"]) assert.equal(await drive(run), expectedCode(run));
  for (const page of [7, 15, 22, 31, 38]) assert.notEqual(await drive("3", page), expectedCode("3"), `spoiled page ${page}`);
  console.log("fixture ok", ["1", "2", "3"].map((r) => `${r}:${expectedCode(r)} ${[7, 15, 22, 31, 38].map((n) => correctSubmission(r, n)).join(" | ")}`).join("\n"));
} finally { await f.close(); }
