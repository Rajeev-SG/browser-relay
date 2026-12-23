import { spawnSync } from "node:child_process";
const result = spawnSync(
  process.execPath,
  [
    "--test",
    "--test-concurrency=1",
    "tests/browser-e2e.test.mjs",
    "tests/browser-reliability.test.mjs",
    "tests/browser-parity.test.mjs",
    "tests/browser-review.test.mjs",
    "tests/browser-activity.test.mjs",
    "tests/browser-background.test.mjs",
    "tests/browser-blockers.test.mjs",
    "tests/browser-scroll.test.mjs",
    "tests/browser-click-order.test.mjs",
    "tests/browser-speed.test.mjs",
    "tests/browser-direct.test.mjs",
    "tests/browser-select-label.test.mjs",
  "tests/browser-repeat.test.mjs",
  "tests/browser-actions-report.test.mjs",
  ],
  { stdio: "inherit", env: { ...process.env, BROWSER_RELAY_E2E: "1" } },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
