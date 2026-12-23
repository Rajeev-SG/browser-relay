// Checks, without any model, that each task can be done and that its check
// passes a correct result and fails a wrong one. Local pages in headless Chromium.
import { chromium } from "playwright";
import { TASKS } from "./tasks.mjs";

const browser = await chromium.launch();
const task = (id) => TASKS.find((t) => t.id === id);
async function on(id, drive) {
  const t = task(id), expected = await t.expected();
  const site = t.site ? await t.site() : null;
  let answer = "";
  if (site) {
    const p = await browser.newPage();
    p.setDefaultTimeout(8000);
    await p.goto(site.base + t.start);
    answer = await drive(p, expected);
    await p.close();
  } else answer = await drive(null, expected);
  const log = site?.log() || [];
  console.log(id, "right:", t.matches(answer, expected, log), "wrong:", t.matches("I could not finish. 0", expected, log), JSON.stringify(expected).slice(0, 160));
  await site?.close();
}
await on("long-form", async (p, f) => {
  const fill = async (o) => { for (const [n, v] of Object.entries(o)) await p.fill(`[name=${n}]`, v); };
  const next = () => p.click("#next");
  await fill({ org: f.org, reg: f.reg, founded: f.founded }); await p.selectOption("[name=type]", { label: f.type }); await next();
  await fill({ contact: f.contact, email: f.email, phone: f.phone, role: f.role }); await next();
  await fill({ street: f.street, town: f.town, postcode: f.postcode }); await p.selectOption("[name=region]", { label: f.region }); await next();
  await fill({ project: f.project, summary: f.summary, amount: f.amount }); await p.selectOption("[name=start]", { label: f.start }); await p.selectOption("[name=length]", { label: f.length }); await next();
  await p.check("[name=match][value=Yes]"); await p.fill("[name=matchAmount]", f.matchAmount);
  for (const a of f.areas) await p.check(`[name=areas][value=${a}]`);
  await p.check(`[name=report][value=${f.report}]`); await p.check("[name=declare]"); await next();
  await p.click("#send");
  return await p.locator("strong").innerText();
});
await on("hockey-search", async (_, w) => [w.ny, w.to].map((t) => `${t.name} ${t.year} ${t.wins} ${t.gf}`).join("; "));
await on("books-compare", async (_, w) => [w.top, w.low].map((b) => `£${b.price} ${b.upc} ${b.stock}`).join("; "));
await on("dashboard", async (p) => {
  const out = [];
  for (const region of ["North", "South"]) {
    await p.selectOption("#region", { label: region }); await p.selectOption("#month", { label: "November" });
    await p.uncheck("[value=Paid]"); await p.uncheck("[value=Draft]"); await p.click("#apply"); await p.waitForSelector("table");
    await p.click("#sort");
    const first = await p.locator("tr").nth(1).innerText();
    const count = parseInt(await p.locator("#out p").first().innerText(), 10);
    let total = 0;
    for (;;) {
      for (const v of await p.locator("tr td:nth-child(5)").allInnerTexts()) total += Number(v);
      if (!(await p.locator("#nextp").count())) break;
      await p.click("#nextp");
    }
    out.push(`${region} ${count} ${total} ${first}`);
  }
  return out.join("; ");
});
await on("slow-rooms", async (p) => {
  await p.click("#no"); await p.selectOption("#arrive", { label: "Friday 22 January" }); await p.selectOption("#nights", { label: "2 nights" }); await p.click("#load");
  const out = [];
  for (const [i, name] of ["Garden room", "Loft suite", "Courtyard double", "Attic single"].entries()) {
    const s = p.locator(`section[aria-label="${name}"]`);
    await s.locator(".price").click();
    if (i === 0) await p.click("#later");
    out.push(`${name} ${(await s.locator("p").filter({ hasText: "Total" }).innerText()).match(/£\d+/)[0]}`);
  }
  const c = p.locator('section[aria-label="Courtyard double"]');
  await c.getByText("Show rate code").click(); await c.getByText("CTY-5K4").waitFor();
  return out.join("; ") + " CTY-5K4";
});
await on("subscriptions", async (p, w) => {
  const out = [];
  for (const link of await p.locator("li a").evaluateAll((a) => a.map((x) => x.href))) {
    await p.goto(link);
    if (await p.locator("#keep").count()) await p.click("#keep");
    out.push(await p.locator("body").innerText().then((t) => t.match(/.*£\d+[\s\S]*?Renews on: .*/)[0].slice(-60)), await p.locator("h1").innerText());
  }
  return `${out.join("; ")} total ${w.total}`;
});
await browser.close();
