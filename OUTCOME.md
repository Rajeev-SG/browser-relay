# Outcome contract: Browser Relay (Rajeev's fork, `rajeev/main`)

**Purpose:** let agents drive Rajeev's logged-in Chrome reliably and fast.

## Primary outcome
Task success rate on the committed benchmark workload ("Search invoice / owner Alice / active only; await visible result", balanced suite, actions path), with p50 elapsed per task.

## Guardrails (block a merge)
- `npm test` green (`node --test`: tab isolation in `session-groups` / `sessions`, `remote-auth`, `relay-server`, `transport`, extension-source checks). The Test workflow runs on push and PR.

## Metric definitions
- **Success and latency:** `BROWSER_RELAY_BENCH_SUITE=balanced BROWSER_RELAY_BENCH_RUNS=8 npm run bench:browser` → `docs/benchmarks/browser-runtime-balanced.json`, `summary.actions.successes / runs` and `summary.actions.elapsedMs` (headless Chromium, local fixture page, no network).
- **Cost per success:** not covered by the deterministic bench (no model inference); comes from the moonshot benchmark once it lands.

## Benchmark protocol
On every PR that touches `server/`, `extension/` or `hub/`, and weekly. Compare to the last committed JSON on `rajeev/main`.

## Data source
`docs/benchmarks/*.json` in this repo.

## Baseline
- **8/8 successes (100 %), p50 288 ms per task** for the actions path (`browser-runtime-balanced.json`, measured 2026-09-09). Same workload on 2026-09-08: 7/7, 278.7 ms.
- **Re-run on 14 Dec 2026 failed:** `scripts/benchmark-browser.mjs:96` throws (snapshot ref regex no longer matches the snapshot format), so no fresh number. First step: fix the ref parser, then re-run the command above.

## Threshold
Success 100 %; actions p50 ≤ **297 ms** (288 + 9.4 ms run-to-run spread between the two committed runs). Re-derive after the first fresh run.

## Ratchet
A better result that holds for 2 weeks becomes the new baseline and threshold (edit this file in a PR). Loosening a threshold needs Rajeev. Changes to this file need a second reviewer from a different model.

## Owner
Head of Tech (Orca bot).
