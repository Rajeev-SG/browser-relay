# Independent review: Opus 5.6 Browser Relay speed work (`28adcb0`)

Reviewed draft PR #5 at commit `28adcb0a45080d30480a7be108b68b3fb635e66d` against the live build's source `31569c3` (1.5.4-rg.5) and Gemini Neon's final `da22563`, on macOS (Apple Silicon), Node v24.14.0 (`/usr/local/bin/node`), and isolated Playwright Chromium 153.0.8010.12. No product code was changed; all checks used isolated browsers, throwaway profiles, ephemeral ports, and local pages only.

## Verdicts

- **Beat Neon and live on the default path: yes.**
  - **Independent interleaved ops subset** (11 representative operations, `n=20`; `photo_shot` `n=7`, 4-way rotated order): candidate beats both live and Neon on every targeted command — `click` **5.76x** vs live / **4.80x** vs Neon, `wait_overshoot` **24.19x / 25.26x**, `navigate` **4.08x / 4.07x**, `screenshot` **1.38x / 1.28x**, `photo_shot` **3.86x / 4.04x**, `a_wait_role_overshoot` **2.72x / 2.55x**, `a_frame_same` **5.59x / 5.60x**, `a_frame_cross` **4.31x / 4.32x**, `cli_read` **1.27x / 1.55x**, `cli_click` **1.41x / 1.77x** — while staying flat on `observe` (**0.96x** vs live `[0.86, 1.06]`, **1.10x** vs Neon). Subset geometric mean: **3.18x vs live, 3.28x vs Neon**.
  - **Independent interleaved frozen held-out set at 0 ms** (all 9 tasks, `n=10`; `v2_large_catalog` `n=5`): candidate passes **9/9 tasks (85/85 runs)** vs **8/9** for live and Neon (`v2_background_article` 0/10 on both) and **7/9** for `before`. Across the 8 shared passing tasks, geometric mean speedup is **1.32x vs live** and **1.36x vs Neon** (matching the author's reported 1.32x / 1.36x).
- **Safe to install: yes, after named fixes.**
  1. **Fix `BrowserRelay.sequence` idle-tab lease bypass** (`extension/background.js:721-723`): enforce `automation.sessions.check(tabId, leaseSessionId)` before calling `wakeTab(...)`, so another session cannot wake/re-attach an idle leased tab.
  2. **Restore post-click paint settlement for child-iframe clicks** (`extension/automation.js:1945,1962`): keep `pointerReachesFrame` to skip pre-click waits, but wait a frame after the click before capturing the returned `/api/actions` snapshot so 1-rAF iframe updates are not lost (currently **0/10** vs live's **10/10**).
  3. **Explicitly decide on `/api/navigate` early return (`server/navigation.js:10`)**: pages with >100 ms post-load silence before rendering, fetching, or redirecting now return early (~115–130 ms) and cause immediate reads/clicks to hit stale shells or placeholder controls where live's 500 ms wait succeeded. Either accept the stricter contract (callers must follow `navigate` with `wait`) or raise `NAV_QUIET_MS` / revert early return if the ~1.1x real-site gain is not worth breaking existing callers.

---

## 1. Are the numbers fair?

### Harness audit and git history

- **Equal treatment of all four builds**: Verified in `bench/opus56/env.mjs` and `bench/lib/env.mjs`. Each build (`before` `74d0e512`, `neon` `da22563`, `live` `31569c3`, `mine` worktree) gets its own ephemeral-port relay daemon, its own copied extension, its own isolated Chromium process with `--headless=new` and Playwright `noDefaults` (preserving real `document.visibilityState === "hidden"`), and its own `server/sdk.js`, `server/cli.js`, and `server/mcp-server.js`. All `BROWSER_RELAY_*` shell variables are stripped before launch, so only default options run. Build execution order rotates every repetition (`envs[(k + rep) % envs.length]`).
- **Real page effects timed**: Verified in `bench/opus56/ops.mjs` and `bench/opus56/heldout.mjs`. Interactive commands record page-side event timestamps (`window.fx`) and compute `max(returned, effectAt) - start`; screenshot commands change `#patch` to a fresh random RGB per repetition and verify decoded PNG pixels; `v2_frames_approval` checks `event.isTrusted`. One minor caveat: `type_clear_submit` checks `keydown Enter` (`fx.enter`) rather than cleared value or form submission, because both clear-on-macOS and form-submit are broken in live too (documented in `heldout.mjs`).
- **Held-out freeze verified in git**: `bench/opus56/heldout.mjs`, `bench/opus56/run-heldout.mjs`, and all 13 fixtures in `bench/opus56/heldout/` were committed in `f8b1d2a` (`2026-12-22 18:46:22 UTC`), prior to the first optimisation commit `a6c6ac5` (`19:01:04 UTC`). `git log f8b1d2a..28adcb0 -- bench/opus56/heldout bench/opus56/heldout.mjs bench/opus56/run-heldout.mjs` is empty — zero modifications after freeze.
- **Committed JSON math verified**: Recomputing from `bench/opus56/results/final-ops.json` gives geometric mean **1.456x vs live** and **1.564x vs Neon** (author reports 1.45x / 1.56x), with 22 faster (95% CI > 1), 25 flat, 2 slower (`a_click_ref` 0.92x, `mcp_observe` 0.89x). Recomputing from `final-heldout.json` gives **1.315x / 1.355x** at 0 ms, **1.326x / 1.357x** at 20 ms, and **1.290x / 1.288x** at 80 ms.

### Independent interleaved rerun: ops subset

Command: `lockf -k /tmp/m5-browser.lock /usr/local/bin/node bench/opus56/run-ops.mjs --builds before,neon,live,mine --runs 20 --only click,navigate,wait_overshoot,a_wait_role_overshoot,screenshot,photo_shot,a_frame_same,a_frame_cross,observe,cli_read,cli_click` (load avg 3.6–5.3). p50 in ms, 95% bootstrap CI in brackets.

| Operation | n | before | neon | live | mine | vs live | vs neon |
|---|---:|---:|---:|---:|---:|---|---|
| `click` | 20 | 15.92 | 9.39 | 11.27 | 1.96 | **5.76x** [4.55–6.73] | **4.80x** [3.55–8.27] |
| `wait_overshoot` | 20 | 50.05 | 48.76 | 46.70 | 1.93 | **24.19x** [11.04–38.04] | **25.26x** [11.27–38.43] |
| `navigate` | 20 | 509.40 | 510.51 | 511.40 | 125.32 | **4.08x** [4.04–4.14] | **4.07x** [4.04–4.13] |
| `screenshot` | 20 | 67.86 | 62.70 | 67.52 | 49.03 | **1.38x** [1.31–1.46] | **1.28x** [1.21–1.37] |
| `photo_shot` | 7 | 811.40 | 837.12 | 800.15 | 207.34 | **3.86x** [3.76–4.10] | **4.04x** [3.88–4.22] |
| `observe` | 20 | 37.66 | 4.82 | 4.19 | 4.37 | **0.96x** [0.86–1.06] | **1.10x** [1.00–1.21] |
| `a_wait_role_overshoot` | 20 | 86.45 | 35.50 | 37.85 | 13.91 | **2.72x** [1.94–3.44] | **2.55x** [1.88–3.37] |
| `a_frame_same` | 20 | 50.36 | 82.01 | 81.76 | 14.64 | **5.59x** [5.35–5.75] | **5.60x** [5.35–5.76] |
| `a_frame_cross` | 20 | 49.95 | 65.19 | 64.97 | 15.08 | **4.31x** [3.99–4.47] | **4.32x** [4.00–5.31] |
| `cli_read` | 20 | 73.64 | 52.25 | 43.02 | 33.75 | **1.27x** [1.25–1.29] | **1.55x** [1.51–1.57] |
| `cli_click` | 20 | 61.82 | 55.90 | 44.40 | 31.60 | **1.41x** [1.39–1.53] | **1.77x** [1.75–1.79] |

### Independent interleaved rerun: frozen held-out set @ 0 ms

`n=10` for 8 tasks, `n=5` for `v2_large_catalog`, 4-way rotated order (load avg 5.2–5.9). p50 in ms.

| Task (@0 ms) | n | before | neon | live | mine | vs live | vs neon |
|---|---:|---|---|---|---|---|---|
| `v2_frames_approval` | 10 | 2/10 · 184.57 | 10/10 · 345.04 | 10/10 · 339.84 | 10/10 · 139.69 | **2.43x** [2.29–2.50] | **2.47x** [2.33–2.62] |
| `v2_shadow_settings` | 10 | 10/10 · 201.68 | 10/10 · 57.90 | 10/10 · 60.19 | 10/10 · 59.58 | **1.01x** [0.95–1.07] | **0.97x** [0.93–1.01] |
| `v2_background_inbox` | 10 | 10/10 · 2747.94 | 10/10 · 101.34 | 10/10 · 102.59 | 10/10 · 102.91 | **1.00x** [0.94–1.05] | **0.98x** [0.93–1.05] |
| `v2_background_article` | 10 | 0/10 | 0/10 | 0/10 | 10/10 · 1.81 | — (fixed) | — (fixed) |
| `v2_direct_ticket` | 10 | 10/10 · 849.31 | 10/10 · 869.43 | 10/10 · 847.43 | 10/10 · 341.24 | **2.48x** [2.35–2.53] | **2.55x** [2.41–2.59] |
| `v2_feed_scroll` | 10 | 10/10 · 339.71 | 10/10 · 205.55 | 10/10 · 149.13 | 10/10 · 156.99 | **0.95x** [0.92–1.03] | **1.31x** [1.25–1.42] |
| `v2_page_wizard` | 10 | 10/10 · 414.61 | 10/10 · 244.49 | 10/10 · 259.93 | 10/10 · 259.65 | **1.00x** [0.98–1.01] | **0.94x** [0.89–0.98] |
| `v2_visual_chart` | 10 | 10/10 · 159.60 | 10/10 · 97.75 | 10/10 · 102.63 | 10/10 · 85.70 | **1.20x** [1.16–1.24] | **1.14x** [1.12–1.18] |
| `v2_large_catalog` | 5 | 5/5 · 5224.42 | 5/5 · 4421.06 | 5/5 · 4217.67 | 5/5 · 3217.92 | **1.31x** [1.26–1.43] | **1.37x** [1.33–1.50] |
| **Geomean (8 shared)** | | | | | | **1.32x** | **1.36x** |

### Is averaging 49 chosen operations a fair headline?

**Only as an internal scorecard, not as the expected real-world speedup.** The held-out **1.32x vs live / 1.36x vs Neon** (and the author's own **~1.1x** on real sites for `navigate`) is the fairer headline:

1. **Skewed distribution**: Across the 49 committed operations, the **median ratio vs live is 1.04x** (25 ops are flat, 2 slightly slower), while a few large multipliers pull the geometric mean to 1.456x.
2. **Overshoot denominators**: `wait_overshoot` (21.9x) and `a_wait_role_overshoot` (3.45x) measure only detection lag after the element appears, not total wait duration. Excluding the three overshoot rows lowers the 49-op geometric mean from 1.456x to **1.360x** vs live (**1.470x** vs Neon).
3. **Unweighted duplicate variants**: Screenshots appear 8 times, direct clicks 4 times, CLI invocations 5 times, and main-frame `/api/actions` 14 times. Changing the mix of variants directly shifts the headline (grouping into 15 equal-weighted mechanism families gives 1.89x vs live because `wait_overshoot` gets 1/15 weight instead of 1/49).
4. **Loopback vs real networks**: `navigate` shows 4.1x on an instant local page (`511 → 125 ms`), whereas real-site network/render latency compresses that to ~1.1x.

---

## 2. Findings by severity

Each finding is tagged **reproduced** or **from reading only**, and **new** or **already in live**. Reproduction scripts live in `docs/moonshot/opus56-review-repros/`.

### High (fix before install)

1. **`BrowserRelay.sequence` wakes idle leased tabs before checking session ownership** — **reproduced, new**
   - Location: `extension/background.js:721-723`
   - Repro: `docs/moonshot/opus56-review-repros/repro-sequence-and-live-bugs.mjs`
   - Evidence: When session `"owner"` claims a tab and the tab later soft-detaches for idleness, an unauthorized session `"intruder"` sending `/api/type` (or `/api/click`, `/api/key`) triggers `if (tab?.idle) await wakeTab(...)` *before* the per-step `handleForwardCdpCommand` runs `automation.sessions.check(tabId, leaseSessionId)`.
     - Live (`31569c3`): `intrude: "tab_claimed"`, `wakesAfter: 0`, `idleAfter: true`
     - Candidate (`28adcb0`): `intrude: "tab_claimed"`, **`wakesAfter: 1`**, **`idleAfter: false`**
   - Impact: An unleased or competing session can re-attach Chrome's debugger to another session's leased idle tab (re-triggering the debugging banner, `Page.enable`, and `Target.attachedToTarget`) before being rejected.
   - Fix: Resolve `tabId` and call `automation.sessions.check(tabId, leaseSessionId)` before `wakeTab` inside the `BrowserRelay.sequence` branch (and reject missing/unknown `sessionId` rather than passing `undefined`).

2. **Child-iframe clicks skip post-click paint settlement, causing `/api/actions` returned snapshots to miss 1-rAF updates** — **reproduced, new**
   - Location: `extension/automation.js:1945,1962`
   - Repro: `docs/moonshot/opus56-review-repros/repro-frames-roles-scroll.mjs`
   - Evidence: Clicking a button inside a cross-origin iframe whose `onclick` updates `<p id="st">Saved</p>` inside `requestAnimationFrame`:
     - Live (`31569c3`): returned `/api/actions` snapshot contained `"Saved"` **10/10** times.
     - Candidate (`28adcb0`): returned `/api/actions` snapshot contained `"Saved"` **0/10** times.
   - Root cause: `settle = isChildFrame && !(await pointerReachesFrame(...))` conflates pre-click hit-test readiness with post-click paint settlement. When `pointerReachesFrame` proves routing (the common fast case), line 1962 (`if (settle) await awaitPaint(tabId)`) is skipped, so the immediate post-action `observe` reads the iframe before the next frame commits.
   - Impact: Default `/api/actions` callers inspecting the returned snapshot see stale pre-click UI state and may retry mutating iframe clicks.
   - Fix: Decouple pre-click routing settlement from post-click paint settlement (e.g., keep a 1-frame `awaitPaint(tabId, node.sessionId, 1)` after child-frame clicks even when `pointerReachesFrame` succeeded).

### Medium-High (behavioural trade-off to explicitly decide before install)

3. **`/api/navigate` returns early (~115–130 ms) on pages with >100 ms post-load silence before rendering, fetching, or redirecting** — **reproduced, new**
   - Location: `server/navigation.js:10`, `server/relay-server.js:908-915`
   - Repro: `docs/moonshot/opus56-review-repros/repro-navigate-and-screenshots.mjs`
   - Evidence:
     - 150 ms / 250 ms post-load timer that updates title/heading and swaps placeholder button `#act` from `wrong` to `right`:
       - Live (`31569c3`): `navMs=518/508`, `returnedTitle="Hydrated"`, `h1="Ready"`, immediate click hit **`"right"`**.
       - Candidate (`28adcb0`): `navMs=130/115`, `returnedTitle="Shell"`, `h1="Loading..."`, immediate click hit **`"wrong"`**.
     - 150 ms post-load JS redirect (`location.replace('/dest')`):
       - Live: `navMs=510`, returned `/dest` (`"Destination"`).
       - Candidate: `navMs=113`, returned `/silent-redirect?ms=150` (`"Start"`), leaving subsequent commands to race the redirect.
     - 150 ms post-load silence before `fetch('/api')`:
       - Live: `navMs=513`, `returnedTitle="Fetched"`, `out="API_DATA_OK"`.
       - Candidate: `navMs=116`, `returnedTitle="Shell"`, `out="empty"`.
   - Real-world likelihood: Moderate-to-high on SPAs with deferred hydration/effects, consent banners, or JS/SSO bounce pages where `load` fires on a shell and work resumes after >100 ms. Live's 500 ms sleep never guaranteed full SPA readiness either, but existing callers that omit an explicit `wait` after `navigate` now lose the 100–500 ms buffer — in exchange for only ~45–100 ms (~1.1x) on real sites.

### Medium

4. **`observe(mode: "screenshot")` misses renders 4 animation frames after an action** — **reproduced, new**
   - Location: `extension/automation.js:823`
   - Repro: `docs/moonshot/opus56-review-repros/repro-navigate-and-screenshots.mjs`
   - Evidence: After clicking a button that paints a box `N` rAFs later:
     - 2 rAFs: live `8/8`, candidate `8/8`.
     - 3 rAFs: live `8/8`, candidate `8/8` (the `Page.captureScreenshot` frame still covers 3 rAFs).
     - 4 rAFs: live **`8/8`**, candidate **`0/8`** (returned stale pre-click frame).
   - Impact: Low for typical 1–2 frame UI updates; noticeable only on multi-frame chained rAF renders.

### Low

5. **CLI `loopbackFetch` rejects `Transfer-Encoding: chunked` replies** — **reproduced, new**
   - Location: `server/loopback-http.js:42`
   - Repro: `docs/moonshot/opus56-review-repros/repro-http-and-node26.mjs`
   - Evidence: Against a local server sending `Transfer-Encoding: chunked`, `httpFetch` (`oneShot: false`) returns `{ ok: true }` while `loopbackFetch` (`oneShot: true`) fails with `transport_error: fetch failed`.
   - Impact: `relay-server.js` always sets `Content-Length` via `jsonResponse` and `loopbackFetch` sends `HTTP/1.0`, so direct relay traffic is unaffected; only a local HTTP/1.1 reverse proxy on loopback that forces chunked replies would fail.
   - Verified passing on `loopbackFetch`: truncated replies (including when `Content-Length` is followed by other headers), 12 MB responses, 403/500 JSON errors, 150 ms timeouts, pre-aborted `AbortSignal`, IPv6 `[::1]`, `localhost` on both IPv4-only and IPv6-only servers, and `Authorization: Bearer` forwarding on loopback `remoteHost`.

6. **Direct HTTP and CLI photo screenshots are ~23% larger (MCP is smaller via `shrinkPng`)** — **reproduced, new**
   - Location: `extension/protocol.js:4`, `server/png.js:28`, `server/mcp-server.js:394`
   - Repro: `docs/moonshot/opus56-review-repros/repro-navigate-and-screenshots.mjs`
   - Evidence: On a 1440×900 (2× Retina) synthetic photo canvas:
     - Live: HTTP `/api/screenshot` **4.81 MB** (6.41 MB base64); MCP **4.81 MB** (6.41 MB base64); 0 interior pixel diffs.
     - Candidate: HTTP `/api/screenshot` **5.89 MB** (7.85 MB base64, **+22.5%**); MCP **4.17 MB** (5.56 MB base64, shrunk by `shrinkPng`); **0 interior pixel diffs**.
   - Impact: Non-MCP HTTP/CLI callers forwarding raw PNGs to size-capped APIs (e.g. 5 MB limits) may hit size caps on photo-heavy pages that previously stayed under 5 MB.

7. **Flaky test setup in `tests/helpers/real-browser.mjs`** — **reproduced, already in live / touched in `f0684f9`**
   - Evidence: First run of `scripts/run-browser-tests.mjs` passed 51/52 (`scroll has moved the page...` failed inside `setupBrowser` at `tests/helpers/real-browser.mjs:171` with `page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE`); second run passed **52/52**.

8. **3-level cross-origin nested iframes (`cross -> cross`) are omitted from snapshots, and hover-shifting iframe buttons miss clicks** — **reproduced, already in live**
   - Repro: `docs/moonshot/opus56-review-repros/repro-frames-roles-scroll.mjs`
   - Evidence: Both live and candidate find the `same -> cross` nested iframe (`foundInSnapshot: 1`, `leafHits: [1, 0]`) and miss `cross -> cross` (autoAttach is only on the main target). Both also miss a button that shifts down 80 px on `mouseenter` (`hits: 0, moves: 1`).

---

## 3. Confirmation of pre-existing live-build bug claims & LaunchAgent Node version

All four claims in `docs/moonshot/OPUS56.md` are **confirmed on both live (`31569c3`) and candidate (`28adcb0`)**:

| Claim | Live (`31569c3`) | Candidate (`28adcb0`) | Verdict & evidence |
|---|---|---|---|
| `exec` fails on Node 26 | `tests/runtime.test.mjs`: 3/9 pass, **6/9 fail** | `tests/runtime.test.mjs`: 3/9 pass, **6/9 fail** | **Confirmed.** `server/runtime-worker.js:90` crashes immediately on Node v26.13.0 with `TypeError: Cannot read properties of undefined (reading 'on')` on `runtime._domain`. Both pass 9/9 on Node v24.14.0. |
| `type` with `clear` does nothing on macOS | `"initial"` → **`"replacedinitial"`** | `"initial"` → **`"replacedinitial"`** | **Confirmed.** Sends `Ctrl+A` (`modifiers: 2`), which does not select all on macOS. |
| `type` with `submit` and `key Enter` do not submit forms | `subAfterType: 0`, `subAfterKey: 0` | `subAfterType: 0`, `subAfterKey: 0` | **Confirmed.** Neither submits a real HTML `<form>` (`keyDown` omits `text: "\r"`). |
| `/api/tabs` returns stale title and URL after navigation | Before & after `/page2`: still `/form` + old title | Before & after `/page2`: still `/form` + old title | **Confirmed.** Extension does not push `Target.targetInfoChanged` on navigation. |
| *(Bonus, author "from reading only")* Direct `click` `doubleClick: true` | `{ clicks: 1, dbls: 1 }` | `{ clicks: 1, dbls: 1 }` | **Partially confirmed.** Sends one press/release with `clickCount: 2`: Chromium still fires `dblclick` once, but only 1 `click` event instead of 2. |

- **Node version run by installed services (LaunchAgent plists, read-only)**:
  - All four installed `~/Library/LaunchAgents/org.browser-relay*.service.plist` service definitions (ports 18795–18798) set `ProgramArguments[0]` to `/opt/homebrew/bin/node`, which resolves to **Node v26.13.0** (`node` on default shell `PATH` is also `/opt/homebrew/bin/node`, v26.13.0). Thus the installed relay services — and any CLI/MCP `exec` spawned with the default `node` — run on **Node 26.13.0**, where `browser_exec` / `browser-relay exec` is broken today on both live and this build.

---

## 4. Areas verified clean

- **Unit & real-extension suites on Node v24.14.0**:
  - `/usr/local/bin/node --test`: **227 tests, 203 pass, 0 fail, 24 skipped**.
  - `lockf -k /tmp/m5-browser.lock /usr/local/bin/node scripts/run-browser-tests.mjs`: **52/52 pass** on rerun (51/52 first run due to `setupBrowser` flake noted above).
- **Six earlier blockers & opt-in defaults**: `git diff 31569c3..28adcb0` made zero changes to `tests/moonshot-blockers.test.mjs`, `tests/moonshot-defaults.test.mjs`, or `tests/browser-blockers.test.mjs`. All 28 blocker/default unit tests and the browser blocker test pass. `fastPath`, `/api/batch`, `/ws`, workflow replay, adaptive planner, and observe cache remain off by default.
- **Large-page role lookup (`>=400` elements, `Accessibility.queryAXTree`)**: Exact 15/15 parity with live across unique buttons, main-doc duplicates (`ambiguous_target(2)`), main+iframe duplicates (`ambiguous_target(2)`), `display:none`, `visibility:hidden`, `aria-hidden="true"`, `hidden`, `inert`, closed `<details>`, open shadow DOM, **closed shadow DOM**, `srcdoc` iframe, same-origin iframe, cross-origin iframe, `StaticText`, and active 1 ms DOM mutations mid-lookup.
- **Read parity**: `bench/opus56/same-reads.mjs` reported **120 reads compared, 0 different**.
- **Mixed-version compatibility & sequence failure handling**: Both `oldExt (31569c3) + newServer (28adcb0)` (gracefully falls back when `"cdp-sequence"` is absent) and `newExt (28adcb0) + oldServer (31569c3)` passed `click`, `type`, `key`, `navigate`, and `screenshot`. Closing a tab mid-sequence fails cleanly with `cdp_error` without falling through to another tab; mid-sequence navigation completes without hanging.
- **Background scroll & late-added same-origin iframe fixes**: Verified both author bug fixes — direct `/api/scroll` on a hidden smooth-scrolling tab moves from `0` (live) to `500` (candidate), `/api/actions` nested smooth scrollers continue to move (`400` / `700`), and clicking a late-added same-origin iframe improves from `frameClicks: 0, mainPageStray: 1` (live) to `frameClicks: 1, mainPageStray: 0` (candidate).

---

## 5. What was not checked

- Public websites (excluded by review boundary: local pages only).
- AI model calls, adaptive planner with a live LLM, or OpenRouter/Codex paths.
- Paced timing runs (`--pause 2500`), simulated network RTTs (`@20 ms`, `@80 ms`), full 5-launch pooling across all 49 operations, and `trace.mjs` stage attribution.
- Node 18 and Node 22 test runs, Windows/Linux service scripts, remote Cloudflare hub end-to-end transport, and CSS-scaled (`transform: scale(...)`) iframes.
- Live relay services (ports 18795–18798), the user's Chrome profiles, and the global npm install.

## Reproduction scripts

All scripts run against isolated builds/ports only (never ports 18795–18798):

- `docs/moonshot/opus56-review-repros/repro-http-and-node26.mjs`
- `docs/moonshot/opus56-review-repros/repro-navigate-and-screenshots.mjs`
- `docs/moonshot/opus56-review-repros/repro-frames-roles-scroll.mjs`
- `docs/moonshot/opus56-review-repros/repro-sequence-and-live-bugs.mjs`
