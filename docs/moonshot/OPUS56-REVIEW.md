# Independent second review: Opus 5.6 Browser Relay fixes (`8f6e852` and `8399a4b`)

Reviewed two exact heads against live source `31569c3` (1.5.4-rg.5) and Gemini Neon's final `da22563`:
- **Part 1 (speed + first-review fixes)**: PR #5 at `8f6e852935b1a75e2b36aee749c563e0e222b76e`
- **Part 2 (live bug fixes on top of Part 1)**: PR #6 at `8399a4baa024bb2777b185f7cb395553c324b782`

*(The first review of `28adcb0` is preserved in git history at commit `1e75a6f`.)* No product code was modified. Every relay started in this review used its own ephemeral port, `BROWSER_RELAY_URL`, and `BROWSER_RELAY_LOG_DIR`; live relays (ports 18795–18798), the user's Chrome profiles, and the global install were untouched.

---

## Verdicts

- **Safe to install Part 2 (which includes Part 1): yes.** Every finding from the first review is closed and independently verified on both `8f6e852` and `8399a4b`, all four Part 2 live bug fixes pass adversarial checks (including full Node 26 unit green for `exec`), and the full real-extension browser suites pass on Node 24 (`57/57` on Part 1, `62/62` on Part 2). For the unsettled rare Chromium 153 rapid-navigation crash, code inspection shows no plausible mechanism by which this diff would crash Chrome in ordinary use; **installing on one profile first, with a one-command rollback**, is a sound, proportional way to carry the remaining tail risk while capturing the Node 26 `exec`, macOS `clear`, form `Enter`, and `/api/tabs` fixes.
- **Does it still beat Neon and live on the default path: yes, modestly.** On an independent interleaved rerun of the frozen held-out set at 0 ms (`n=10` for 8 tasks, `n=5` for `v2_large_catalog`), Part 2 (`8399a4b`) passes **9/9 tasks (85/85 runs)** vs **8/9** on live and Neon (`v2_background_article` fails 0/10 on both), and is **1.12x faster than live** and **1.13x faster than Neon** (geometric mean across the 8 shared passing tasks), closely matching the author's updated claim of 1.11x / 1.13x.

---

## 1. Held-out performance at 0 ms (`live` vs `neon` vs `part2`)

Command: `lockf -k /tmp/m5-browser.lock /usr/local/bin/node bench/opus56/run-heldout.mjs --builds live,neon,8399a4baa024bb2777b185f7cb395553c324b782 --rtts 0 --runs 10` (and `--runs 5` for `v2_large_catalog`), rotated build order, Node v24.14.0, Chromium 153.0.8010.12, run alone (load avg 3.9–5.8). p50 in ms, 95% bootstrap CI in brackets.

| Task (@0 ms) | n | live (`31569c3`) | neon (`da22563`) | Part 2 (`8399a4b`) | vs live | vs neon |
|---|---:|---|---|---|---|---|
| `v2_frames_approval` | 10 | 10/10 · 345.88 | 10/10 · 346.65 | 10/10 · 276.84 | **1.25x** [1.23–1.33] | **1.25x** [1.24–1.33] |
| `v2_shadow_settings` | 10 | 10/10 · 59.04 | 10/10 · 58.22 | 10/10 · 57.00 | **1.04x** [0.93–1.21] | **1.02x** [0.93–1.07] |
| `v2_background_inbox` | 10 | 10/10 · 135.76 | 10/10 · 116.71 | 10/10 · 119.03 | **1.14x** [0.93–1.73] | **0.98x** [0.83–1.12] |
| `v2_background_article` | 10 | 0/10 | 0/10 | 10/10 · 1.78 | — (fixed) | — (fixed) |
| `v2_direct_ticket` | 10 | 10/10 · 868.12 | 10/10 · 866.69 | 10/10 · 777.58 | **1.12x** [1.10–1.15] | **1.11x** [1.09–1.15] |
| `v2_feed_scroll` | 10 | 10/10 · 153.54 | 10/10 · 205.24 | 10/10 · 153.88 | **1.00x** [0.98–1.08] | **1.33x** [1.30–1.36] |
| `v2_page_wizard` | 10 | 10/10 · 265.26 | 10/10 · 248.19 | 10/10 · 267.18 | **0.99x** [0.99–1.01] | **0.93x** [0.89–1.00] |
| `v2_visual_chart` | 10 | 10/10 · 103.25 | 10/10 · 106.06 | 10/10 · 91.15 | **1.13x** [1.09–1.20] | **1.16x** [1.12–1.21] |
| `v2_large_catalog` | 5 | 5/5 · 4346.90 | 5/5 · 4213.45 | 5/5 · 3206.25 | **1.36x** [1.30–1.44] | **1.31x** [1.25–1.39] |
| **Geomean (8 shared)** | | | | | **1.12x** | **1.13x** |

Why the held-out speedup moved from 1.32x/1.36x (at `28adcb0`) to **1.12x/1.13x** (at `8399a4b`): the three safety restorations intentionally gave back the unsafe latency cuts — default `/api/navigate` 500 ms settle (`v2_direct_ticket` 2.48x → 1.12x), post-click `awaitPaint` on child iframes (`v2_frames_approval` 2.43x → 1.25x), and 2-rAF `observe(screenshot)` (`v2_visual_chart` 1.20x → 1.13x). The remaining gains — `v2_large_catalog` (1.36x), `v2_frames_approval` (1.25x), `v2_visual_chart` (1.13x), `v2_direct_ticket` (1.12x), fast PNG capture + repacking, `BrowserRelay.sequence`, direct/role wait observers, CLI bare socket, and the background smooth-scroll fix (`v2_background_article` 0/10 → 10/10) — are all preserved.

---

## 2. Crash checks, counts collected, and risk assessment

Bulk page-load loops were cancelled mid-run at the owner's request and were not restarted; instead, a realistic ordinary-pace sanity check was completed on Chrome for Testing 159. All collected counts from this review are below (alongside the author's earlier Chromium 153 counts for context):

| Machine | Browser version | Workload | live (`31569c3`): navs / crashes | Part 2 (`8399a4b`): navs / crashes |
|---|---|---|---|---|
| `mac-m5` (this review, `taskpolicy -b`) | Chrome for Testing `159.0.8154.6` | **Ordinary-pace sanity check** (~1 visit/s, alternating 50-visit blocks; mix of 50 `read`, 50 `click`, 50 `type`, 50 `screenshot` per build on local pages with iframe) | **200 / 0** (0 errors) | **200 / 0** (0 errors) |
| `mac-m5` (this review, partial before cancel, `taskpolicy -b`) | Chrome for Testing `159.0.8154.6` | Rapid alternating 250-nav blocks (500 no-click `goto+observe`, 250 iframe-click per build) | **750 / 0** (0 errors) | **750 / 0** (0 errors) |
| `vps-oracle` (this review, partial before cancel, `nice -n 19`, `MemoryMax=3G`, load<=2 throttle) | Chromium `153.0.8010.12` (Linux arm64) | Rapid alternating blocks (live: 150 no-click, 50 click; Part 2: 50 no-click, 50 click) | **200 / 0** (0 errors) | **100 / 0** (0 errors) |
| *Author's earlier report (`OPUS56.md`, `mac-m5`)* | *Chromium `153.0.8010.12`* | *Rapid ~100 ms navigation churn* | *26,806 / 0* | *20,262 / 3 (bug-fix branch)* |

### What these counts do and do not prove

- **Proves**: Zero crashes and zero errors across 400 ordinary-pace visits (200 live, 200 Part 2) and 1,500 rapid navigations (750 live, 750 Part 2) on Chrome for Testing 159 (`mac-m5`), and 300 rapid navigations on Chromium 153 (`vps-oracle`). Ordinary use with Chrome 159 shows no gross instability.
- **Does NOT prove / what stays unknown**: At the author's observed rate of ~1 crash per 6,750 rapid navigations (`3 / 20,262`), 200 ordinary visits — or even 950 total Part 2 navigations on Chrome 159 — has negligible statistical power (an expected ~0.14 crashes even if Chrome 159 had the exact same rate). Whether Chromium 153's 3-vs-0 split was chance (~1 in 12), a Chromium 153 browser bug, or a subtle interaction triggered only under sustained rapid navigation churn remains **unsettled**.

### Plausibility of a Chrome crash in ordinary use & rollout judgement

- **Code-level plausibility**: Reading the full Part 1 + Part 2 diff (`31569c3..8399a4b`) reveals **no plausible mechanism** that would uniquely crash Chrome's main process in ordinary use:
  - In the author's own report, one of the three Chromium 153 crashes occurred in a **no-click `observe + navigate` loop**, where live and Part 2 send the exact same CDP calls (`Runtime.evaluate`, `Page.getFrameTree`, `Accessibility.getFullAXTree`, `Target.setAutoAttach`) in the exact same order.
  - Default `/api/navigate` is now back to live's exact `Page.navigate` + 500 ms wait (`returnWhenQuiet` is off by default).
  - Part 2's `/api/tabs` listener (`chrome.tabs.onUpdated` → `Target.targetInfoChanged`) only sends a JSON message over the extension WebSocket to the local Node daemon and issues **zero** `chrome.debugger` calls.
  - `BrowserRelay.sequence` runs ordinary sequential `chrome.debugger.sendCommand` calls (the same `mouseMoved`+`mousePressed` pattern `automation.js` already ran on live), and `server/png.js`, `server/loopback-http.js`, and `server/runtime-worker.js` are pure Node code outside Chrome.
- **Rollout judgement**: Installing Part 2 on **one canary profile first, with a one-command rollback**, is a reasonable and proportional way to carry the small residual tail risk — particularly because live currently ships four confirmed defects (most notably `exec` broken on Node 26 across all four installed LaunchAgents).

---

## 3. Verification of Part 1 fixes and Part 2 code review

All checks below were run on isolated local pages via `docs/moonshot/opus56-review-repros/repro-second-review.mjs` across `live` (`31569c3`), `part1` (`8f6e852`), and `part2` (`8399a4b`).

### First-review findings — all closed

| First-review finding | Part 1 (`8f6e852`) | Part 2 (`8399a4b`) | Status |
|---|---|---|---|
| `BrowserRelay.sequence` woke idle leased tab before lease check | `resType/resKey/resClick = tab_claimed`, `wakesDelta: 0`, `idleAfter: true` | Same (`wakesDelta: 0`, `idleAfter: true`) | **Closed (reproduced)** |
| Child-iframe click skipped post-click paint wait (0/10 1-rAF snapshot) | **10/10** returned snapshots contain `"Saved"` | **10/10** returned snapshots contain `"Saved"` | **Closed (reproduced)** |
| `/api/navigate` returned early on >100 ms silent render/redirect/fetch | Default 500 ms restored: `render200 = Hydrated/Ready/right`, `redirect150 = Destination`, `fetch150 = Fetched/API_DATA_OK`; `returnWhenQuiet` opt-in only | Same | **Closed (reproduced)** |
| `observe(screenshot)` missed 4-rAF paints (0/8) | `2raf: 8/8`, `3raf: 8/8`, `4raf: 8/8` | `2raf: 8/8`, `3raf: 8/8`, `4raf: 8/8` | **Closed (reproduced)** |
| Direct HTTP/CLI photo PNGs ~23% larger (crossing 5 MB) | `server/png.js` re-filters & repacks >5M b64 on all local routes; sizes *smaller* than live (`4.50M → 4.17M`, `5.83M → 5.42M`, `7.86M → 7.29M` b64), `bytesMatch=true`, **0 pixel diffs** vs live & between HTTP/observe | Same (`4.15M`, `5.42M`, `7.30M` b64), **0 pixel diffs** | **Closed (reproduced)** |
| CLI `loopbackFetch` refuses chunked replies | Documented as known limit (`server/loopback-http.js:7-9`); relay always sends `Content-Length` | Same | **Accepted / documented** |

Additional `server/png.js` repack unit checks (odd width `513×257` RGBA & RGB, `1×200`, `200×1`, `300×300` solid): **0 pixel diffs** on all 5 cases; Paeth predictor, row swap, Adler-32 checksum, and `Z_SYNC_FLUSH` slice framing audited clean.

### Part 2 (`8399a4b`) new code review

- **`exec` on Node 24 & Node 26 (`server/runtime-worker.js`)**: Uses `repl.start({ handleError })` on Node 25.9+ and `runtime._domain?.on("error", ...)` on older Node. Passes `tests/runtime.test.mjs` **10/10** and full unit suite **206/206** on **both Node v24.14.0 and Node v26.13.0**. Adversarial probe: late timer throw and late unhandled `Promise.reject` firing *after* `execute()` completes do not crash the worker or break retained bindings on either Node 24 or Node 26 (`{ r1: 10, r2: 20, r3: 15 }`).
- **`type` with `clear: true` on macOS (`server/relay-server.js`, `extension/background.js`)**: Sends `commands: ["selectAll"]` + Backspace (`vk: 8`) on both relay and remote paths. Reproduced clean replacement on `input[type=text]`, `input[type=number]`, `input[type=search]`, multiline `<textarea>`, multi-paragraph `contenteditable`, and no-selector focused clear, leaving outside page text intact (`live` prepended onto old text in all 5 fields).
- **`submit: true` and `key Enter` on real forms (`server/relay-server.js`, `extension/background.js`)**: Sends `text: "\r", unmodifiedText: "\r"` when unmodified `Enter` is pressed (remote `apiKey` already had `text: "\r"`). Reproduced on Part 2: **1** submission on single-input `/api/type` `submit: true`, **1** submission on multi-input form via `/api/key` `Enter`, **0** real submissions when cancelled by `form.onsubmit` or `input.onkeydown` `preventDefault()`, newline insertion (`"a\nb\n"`, **0** submissions) in `<textarea>`, and **1** click on a focused `<button>` (vs `0` on live/Part 1).
- **`/api/tabs` live title & URL tracking (`extension/background.js`)**: Uses `chrome.tabs.get` on attach and forwards `Target.targetInfoChanged` from `chrome.tabs.onUpdated` whenever `url` or `title` changes (including for idle tabs). Reproduced accurate updates on `/api/navigate`, `history.pushState`, `document.title` mutation, cross-origin navigation (`127.0.0.1 → localhost`), slow-loading `/api/tabs/create`, and navigation while soft-detached/idle (`live` and Part 1 stayed stale on every one).

---

## 4. Findings by severity

### High / Medium

- **None (0 new blockers or medium regressions found in Part 1 `8f6e852` or Part 2 `8399a4b`).**

### Low

1. **Idle soft-detach + `wakeTab` does not re-enable `Network.enable`, causing opt-in `returnWhenQuiet: true` to fall back to the 500 ms ceiling on previously idled tabs** — **reproduced, already in live (for `/api/network`) / affects new opt-in `returnWhenQuiet`**
   - Location: `extension/background.js:612` (`wakeTab`), `server/relay-server.js:455` (`enableNetworkCapture`), `server/navigation.js:56` (`sawDocument`).
   - Evidence: In `repro-second-review.mjs` (where idle detach was shortened to 1 s), once a tab had gone idle and been woken by `wakeTab`, `networkEnabledSessions` in `relay-server.js` still held its `sessionId`, so `Network.enable` was not re-sent after debugger re-attach. Because `navigation.js` requires `sawDocument` before returning early, opt-in `returnWhenQuiet: true` safely fell back to the 500 ms ceiling (`optInQuietMs: 508–509 ms`) rather than returning early. Default `/api/navigate` is unaffected.
2. **CLI `loopbackFetch` rejects `Transfer-Encoding: chunked` replies** — **reproduced, new (now documented)**
   - Location: `server/loopback-http.js:7-9,46`. Direct relay traffic always includes `Content-Length`; only a local HTTP/1.1 reverse proxy forcing chunked responses on loopback would hit this.

---

## 5. Test suites & live log verification

| Suite | Part 1 (`8f6e852`) | Part 2 (`8399a4b`) |
|---|---|---|
| Node 24.14.0 unit (`node --test`) | **205 pass, 0 fail**, 29 skipped | **206 pass, 0 fail**, 34 skipped |
| Node 24.14.0 real-extension browser (`scripts/run-browser-tests.mjs`) | **57 pass, 0 fail** (82.5 s) | **62 pass, 0 fail** (79.1 s) |
| Node 26.13.0 `tests/runtime.test.mjs` | 3 pass, 6 fail (pre-existing `exec` bug) | **10 pass, 0 fail** |
| Node 26.13.0 full unit (`node --test`) | 197 pass, 8 fail, 29 skipped | **206 pass, 0 fail**, 34 skipped |

- **Live log integrity (`~/Library/Logs/browser-relay/browser-relay.log`)**:
  - **Before this review**: `8051 bytes`, first line: `{"timestamp":"2026-12-22T22:40:51.751Z","event":"http.request","level":"info","method":"POST","path":"/api/observe","remote":"127.0.0.1","status":200,"durationMs":4.726}`
  - **After this review**: `18241 bytes`, first line: `{"timestamp":"2026-12-22T22:40:51.751Z","event":"http.request","level":"info","method":"POST","path":"/api/observe","remote":"127.0.0.1","status":200,"durationMs":4.726}`
  - First line is unchanged and no test relay wrote to or rotated the live log.

---

## 6. What was not checked

- High-volume (40,000 navs/build) crash reproduction — cancelled at the owner's request; only the 200+200 ordinary-pace CfT 159 sanity check and the partial pre-cancel counts (750+750 CfT 159 on `mac-m5`, 200+100 Chromium 153 on `vps-oracle`) were collected.
- Full 49-operation dev scoreboard rerun on `8399a4b`, non-zero simulated RTTs (`@20 ms`, `@80 ms`), and paced (`--pause 2500`) runs.
- Live public websites, real-world Chrome profiles, AI model calls, remote Cloudflare hub end-to-end tests outside `tests/browser-direct.test.mjs`, Windows/Linux service install scripts, and Node 18/22.

## Reproduction scripts

- `docs/moonshot/opus56-review-repros/repro-second-review.mjs` *(Part 1 fix confirmations + Part 2 adversarial suite across live, Part 1, and Part 2)*
- `docs/moonshot/opus56-review-repros/repro-http-and-node26.mjs`
- `docs/moonshot/opus56-review-repros/repro-navigate-and-screenshots.mjs`
- `docs/moonshot/opus56-review-repros/repro-frames-roles-scroll.mjs`
- `docs/moonshot/opus56-review-repros/repro-sequence-and-live-bugs.mjs`
