// One throwaway browser and relay per relay build, on random ports with temp
// logs. Never his Chrome, never ports 18795-18798.
import { launchBuild } from "../opus56/env.mjs";
import { assertIsolated } from "../pilot/env.mjs";

// The relay builds under test. "live" is byte-for-byte the installed 1.5.4-rg.6.
export const REFS = {
  live: "48d49eb",
  nolook: process.env.ANYJOB_REF_NOLOOK || "Rajeev-SG/relay-anyjob-nolook",
  steps: process.env.ANYJOB_REF_STEPS || "bfe2507",
  all: process.env.ANYJOB_REF_ALL || "WORKTREE",
  // Confirming run: several steps plus no separate looking, pinned.
  both: "9d29801",
};

const builds = new Map();
export async function relayFor(name) {
  if (!builds.has(name)) {
    const relay = await launchBuild({ name: `anyjob-${name}`, ref: REFS[name], width: 1280, height: 900, dpr: 1 });
    assertIsolated(relay.env);
    builds.set(name, relay);
  }
  return builds.get(name);
}
export async function closeAll() {
  for (const relay of builds.values()) await relay.close();
  builds.clear();
}
