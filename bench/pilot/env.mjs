// Own relay (ephemeral port, temp log dir), own throwaway Chromium, local pages.
import { launchBuild } from "../opus56/env.mjs";
import { startFixtures } from "./fixtures.mjs";

export async function startEnv() {
  const fixtures = await startFixtures();
  // launchBuild picks a free port outside 18795-18798 and a temp log dir.
  const relay = await launchBuild({ name: "pilot", ref: "WORKTREE", width: 1280, height: 900, dpr: 1 });
  return { fixtures, relay, close: async () => { await relay.close(); await fixtures.close(); } };
}

// Run before every run: a missing variable means "someone's live relay".
export function assertIsolated(env) {
  for (const key of ["BROWSER_RELAY_URL", "BROWSER_RELAY_LOG_DIR"]) if (!env[key]) throw new Error(`${key} is not set`);
  const port = Number(new URL(env.BROWSER_RELAY_URL).port);
  if (!port || (port >= 18795 && port <= 18798)) throw new Error(`refusing port ${port}`);
  if (env.BROWSER_RELAY_LOG_DIR.includes("Library/Logs")) throw new Error("refusing the live log directory");
}

// Open the start page in a fresh tab so nothing carries over between runs.
export async function freshTab({ relay }, url) {
  const page = await relay.context.newPage();
  for (const old of relay.context.pages()) if (old !== page && !old.url().startsWith("chrome-extension")) await old.close();
  await page.goto(url);
  const tab = await relay.tabFor(url);
  return { page, tabId: tab.tabId || tab.id };
}
