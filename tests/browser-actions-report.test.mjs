import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./helpers/real-browser.mjs";

test("actions answer after the page reacts, also on failure", { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 120000 }, async (t) => {
  const env = await setupBrowser({ fixtureFile: "browser-gaps.html" });
  t.after(env.close);
  const { tab, page } = env;
  await page.goto(env.fixtureUrl);
  await page.bringToFront();
  await page.evaluate(() => {
    document.body.innerHTML = '<button onclick="out.textContent=\'Loading…\';setTimeout(()=>out.textContent=\'Result 42\',1200)">Load</button><p id="out"></p>';
  });
  await t.test("waits out a loading notice", async () => {
    const task = await tab.act([{ type: "click", target: { role: "button", name: "Load" } }], { diff: false });
    assert.match(task.observation.snapshot, /Result 42/);
  });
  await t.test("a failed group carries the page", async () => {
    await assert.rejects(
      async () => {
        const task = await tab.act([{ type: "click", target: { role: "button", name: "Missing" } }]);
        if (task.status !== "completed") throw Object.assign(new Error(task.error.message), { task });
      },
      (error) => {
        const observation = (error.task || error.payload?.task)?.observation;
        assert.match(observation.controls ?? observation.snapshot, /Load/);
        return true;
      },
    );
  });
});
