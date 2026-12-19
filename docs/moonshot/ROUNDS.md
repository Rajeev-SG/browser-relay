# Default-path optimisation rounds (branch `Rajeev-SG/relay-default-path-rounds`)

Base: `Rajeev-SG/relay-moonshot` @ `0b66889`. Mac, Node 24.14.0, isolated bench relay and temp Chromium profile, default path only (no `fastPath`, no `BROWSER_RELAY_EXPERIMENTAL`). Raw results in `bench/results/` (`r0-*` baseline, `r1-*`..`r3-*` after each round). Reproduce with `bench/bench-cli.mjs`, `bench/profile-steps.mjs`, `bench/run-bench.mjs ... --modes protocol` and `bench/compare-protocol.mjs`.

| Round | Change | Before p50 / p95 | After p50 / p95 | Runs |
|---|---|---|---|---|
| 0 | measurement only (commit `7173ec6`) | | | |
| 1 | CLI: `node:http` for plain-http relay calls, lazy `ws` import | `browser-relay read` 44.9 / 47.5 ms | 37.3 / 39.1 ms | 30 vs 50 |
| 2 | scroll: wait for the first scrolled frame, one evaluate fewer | scroll 63.7 / 65.8 ms | 47.6 / 51.6 ms | 60 |
| 3 | click: send mouseMoved and mousePressed back to back (main frame) | click 15.7 / 16.7 ms | 2.3 / 5.3 ms | 60 |

Round 3 on the protocol suite (15 warm runs per task, all passed, p50 ms at 0 / 20 / 80 ms RTT):
invoice 173 → 147 / 205 → 185 / 335 → 308; todomvc 55 → 24 / 99 → 68 / 220 → 196; table 89 → 65 / 130 → 106 / 247 → 231; checkout 153 → 108 / 186 → 149 / 313 → 273; shadow_iframe 99 → 99 / 143 → 128 / 274 → 259; dashboard 222 → 185 / 280 → 219 / 399 → 366.

## Breakdowns that drove the order
- CLI: bare node 16 ms, `import sdk` 25 ms, CLI read 45 ms. The first global `fetch()` costs ~19 ms against ~13 ms for `node:http`; `ws` ~1 ms. cli.js's own service-module imports cost 0.7 ms.
- Scroll: wheel ack ~25 ms (fixed), then `awaitPaint` 33 ms (two rAFs), two metadata evaluates ~2 ms.
- Click: `mouseMoved` ack 12 ms, press 0.9 ms, release 0.5 ms.

## Tried and dropped
- Lazy imports of the CLI's service/script/npx modules: 0.7 ms, within noise.
- Scroll watcher started together with the wheel: the wheel lands after two frames, the watcher saw no movement and re-ran; no gain.
- Reading the scroll offset right after the wheel ack: never moved yet, so the frame wait is real.
- `appendFileSync` request log: 19 µs per call, not worth touching.
- Key press (keyDown+keyUp ~1 ms total) and navigate (~9 ms local; polling pause only matters on slow pages): nothing worth the risk.
- Child-iframe paint waits: left as is (they prevent dropped clicks in fresh subframes, f7b678e); this is the remaining cost of `heldout_shadow_iframe`.
