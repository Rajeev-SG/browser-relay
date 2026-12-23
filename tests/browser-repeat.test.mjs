import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./helpers/real-browser.mjs";

test("repeat an action until something happens", { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 120000 }, async (t) => {
  const env = await setupBrowser({ fixtureFile: "browser-gaps.html" });
  t.after(env.close);
  const { tab, page } = env;
  const next = { role: "button", name: "Next page" };
  const item = (n) => ({ role: "link", name: `Item ${n}` });
  const run = async (query = "", extra = {}) => {
    await page.goto(`${env.fixtureUrl}?case=repeat${query}`);
    await page.bringToFront();
    const task = await tab.act([{ type: "repeat", action: { type: "click", target: next }, ...extra }]);
    assert.equal(task.status, "completed", JSON.stringify(task.error));
    return task.results[0];
  };
  const check = async (name, query, extra, repeated, stoppedBecause) => {
    await t.test(name, async () => {
      const result = await run(query, extra);
      assert.deepEqual([result.repeated, result.stoppedBecause], [repeated, stoppedBecause], JSON.stringify(result));
    });
  };

  await check("target appears", "", { until: { target: item(3) } }, 2, "until");
  await check("selector not there yet", "", { until: { target: { selector: "a[href$='never']" } }, maxSteps: 2 }, 2, "limit");
  await check("target goes", "", { until: { target: item(1), state: "hidden" } }, 1, "until");
  await check("already there", "", { until: { target: item(1) } }, 0, "until");
  await check("control disabled", "", {}, 5, "disabled");
  await check("step limit", "", { maxSteps: 2 }, 2, "limit");
  await check("page dialog", "&on=2&do=dialog", {}, 2, "dialog");
  await check("native confirm is cancelled", "&on=2&do=confirm", {}, 2, "dialog");
  await check("new kind of control", "&on=2&do=control", {}, 2, "new_control");
  await check("new control allowed", "&on=2&do=control", { onNewControl: "continue" }, 5, "disabled");
  await check("nothing changes", "&on=3&do=nothing", {}, 3, "no_change");
  await check("control removed", "&on=2&do=remove", {}, 2, "gone");
  await check("address outside expectUrl", "", { expectUrl: "https://example.com/*" }, 0, "left_site");

  await t.test("leaves the site", async () => {
    const result = await run("&on=2&do=leave");
    assert.equal(result.stoppedBecause, "left_site", JSON.stringify(result));
    assert.equal(result.repeated, 2);
  });
  await t.test("confirm was answered no, and restored", async () => {
    await run("&on=1&do=confirm");
    assert.equal(await page.locator("#result").textContent(), "confirm answered false");
    assert.equal(await page.evaluate(() => "__brRepeat" in window || !String(window.confirm).includes("native code")), false);
  });
  await t.test("a safety stop ends the action group", async () => {
    await page.goto(`${env.fixtureUrl}?case=repeat&on=2&do=dialog`);
    await assert.rejects(async () => {
      const task = await tab.act([{ type: "repeat", action: { type: "click", target: next } }, { type: "click", target: next }]);
      if (task.status !== "completed") throw new Error(task.error.message);
    }, /later actions were not run/);
  });
  await t.test("cancelled midway still restores the page's dialogs", async () => {
    await page.goto(`${env.fixtureUrl}?case=repeat&on=1&do=nothing`);
    await assert.rejects(async () => {
      const task = await tab.act([{ type: "repeat", action: { type: "click", target: next } }], { timeoutMs: 500 });
      if (task.status !== "completed") throw new Error(task.error.code);
    });
    await page.waitForFunction(() => !("__brRepeat" in window) && String(window.confirm).includes("native code"), null, { timeout: 5000 });
  });
  await t.test("refs are refused", async () => {
    await assert.rejects(async () => {
      const task = await tab.act([{ type: "repeat", action: { type: "click", target: { ref: "e1_1" } } }]);
      if (task.status !== "completed") throw new Error(task.error.message);
    }, /refs expire/);
  });
});
