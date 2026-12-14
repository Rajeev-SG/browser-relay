import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./helpers/real-browser.mjs";

test(
  "Blocker 2: cancelled or timed-out compound page program cannot act after abort and holds tab until stopped",
  { skip: process.env.BROWSER_RELAY_E2E !== "1", timeout: 45000 },
  async (t) => {
    const env = await setupBrowser();
    t.after(env.close);

    // Install a delayed button that appears at 180ms and increments window.__lateClicks on click
    await env.page.evaluate(() => {
      window.__lateClicks = 0;
      setTimeout(() => {
        const btn = document.createElement("button");
        btn.id = "late-target";
        btn.textContent = "Late target";
        btn.onclick = () => {
          window.__lateClicks += 1;
        };
        document.body.appendChild(btn);
      }, 180);
    });

    // Submit a compound fastPath batch that waits for #late-target then clicks it,
    // with a 70ms task timeout so it times out BEFORE #late-target appears.
    await assert.rejects(
      () =>
        env.request("POST", "/api/actions", {
          tabId: env.tab.id,
          sessionId: env.browser.sessionId,
          fastPath: true,
          timeoutMs: 70,
          observe: "none",
          actions: [
            { type: "wait", target: { selector: "#late-target" }, timeoutMs: 2000 },
            { type: "click", target: { selector: "#late-target" } },
          ],
        }),
      (err) => err.code === "task_timeout" || err.code === "task_cancelled",
    );

    // Immediately run a follow-up job on the same tab to verify queue serialization
    const followUp = await env.request("POST", "/api/evaluate", {
      tabId: env.tab.id,
      sessionId: env.browser.sessionId,
      expression: "window.__lateClicks",
    });
    assert.equal(followUp.value, 0);

    // Wait past the 180ms element appearance window and confirm the aborted compound program NEVER clicked it
    await new Promise((r) => setTimeout(r, 320));
    const clicksAfter = await env.page.evaluate(() => ({
      exists: !!document.querySelector("#late-target"),
      clicks: window.__lateClicks,
    }));
    assert.equal(clicksAfter.exists, true, "delayed button should have appeared");
    assert.equal(
      clicksAfter.clicks,
      0,
      "cancelled/timed-out compound page program must not click after abort",
    );
  },
);
