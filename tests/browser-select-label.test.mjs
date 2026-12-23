import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./helpers/real-browser.mjs";

test("select by visible label or value", { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 60000 }, async (t) => {
  const env = await setupBrowser({ fixtureFile: "browser-gaps.html" });
  t.after(env.close);
  const { tab, page } = env;
  const chosen = () => page.locator("#plan").inputValue();
  await page.goto(`${env.fixtureUrl}?case=labelled-select`);
  await page.bringToFront();
  const combo = { role: "combobox", name: "Plan" };

  for (const [name, target, options] of [
    ["role target", combo, {}],
    ["CSS target", { selector: "#plan" }, {}],
    ["fused DOM batch", { selector: "#plan" }, { fastPath: true }],
  ]) {
    await t.test(name, async () => {
      await page.selectOption("#plan", "p-0");
      const batch = (value) => [{ type: "select", target, value }, { type: "wait", target: { selector: "#plan" } }];
      await tab.act(batch("Pro"), options);
      assert.equal(await chosen(), "p-1");
      await tab.act(batch("p-0"), options);
      assert.equal(await chosen(), "p-0");
      await assert.rejects(async () => {
        const task = await tab.act(batch("Team"), options);
        if (task.status !== "completed") throw new Error(task.error.code);
      }, /option_ambiguous/);
      await assert.rejects(async () => {
        const task = await tab.act(batch("Gold"), options);
        if (task.status !== "completed") throw new Error(task.error.code);
      }, /option_not_found/);
      assert.equal(await chosen(), "p-0");
    });
  }
});
