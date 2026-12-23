// Every pilot arm's settings in one place. Frozen before its scored runs.
import { claudeBrain } from "./pilot.mjs";
import { chatBrain, decisionBrain, lunaBrain } from "./brains.mjs";
import { ROUTES } from "./openrouter.mjs";

export const THRESHOLD = 0.5;
export const armOf = (arm, threshold = THRESHOLD) => ({
  B: { brain: claudeBrain() },
  B2: { brain: claudeBrain(), selectByText: true },
  C: { brain: decisionBrain("typesafe/jev-1.16", threshold), selectByText: true },
  E: { brain: chatBrain(ROUTES.latency), selectByText: true },
  E2: { brain: chatBrain(ROUTES.nitro), selectByText: true },
  F: { brain: lunaBrain(), selectByText: true },
})[arm];
