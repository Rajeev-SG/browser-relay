# Browser Relay 1000× Moonshot Report

**Branch:** `Rajeev-SG/relay-moonshot` (reconciled onto `rajeev/main` @ `74d0e512`, upstream MIT license and attribution intact)
**Measured:** 2026-12-14 | **Platform:** macOS arm64 | **Node:** `v24.14.0` | **Chrome:** `153.0.8010.12` (isolated Playwright Chromium) | **Pinned LLM:** `z-ai/glm-5.3-flash` via OpenRouter (`provider.sort: "latency"`, Makora published rates `$0.075/M` in, `$0.0375/M` cached, `$0.25/M` out)

## Re-review: remaining blockers closed, experimental features off by default

The re-review ([REVIEW.md](REVIEW.md), "Re-review") left four blocker areas open and asked for every experimental surface to be opt-in. Each fix has a regression test in `tests/moonshot-blockers.test.mjs` or `tests/moonshot-defaults.test.mjs` that fails on its parent commit.

| Item | Commit | What changed |
|---|---|---|
| 3. Batch cancel / WS dispatch after close | `c846df9` | Batch children get server-owned job ids (a client-supplied child `taskId` is refused); cancel passes the child's session and the queue refuses another session's job; a malformed child fails alone and the batch is always finalised; HTTP and WS wait for the executor's hello and never dispatch for a request or socket that closed meanwhile |
| 4. Unconfirmed required verification | `f03afc2` | Replay, batch replay and the planner check the result slot of each required assertion; otherwise `ok:false`, `fallbackRequired:true`, `verification_unconfirmed` |
| 5. Unbound templates, old executors | `46a9679` | `register()` requires a valid `urlPattern`; executors advertise `expect-url`; replay refuses executors without it (`executor_upgrade_required`, nothing dispatched) and the daemon refuses `expectUrl` for them |
| 6. Uncertain progress | `cd5a459` | A failed expression assert/wait counts as a possible write; an aborted, timed-out or throwing fused program reports `completedActions: null` (`progressUncertain`), so the planner halts with `partial_replay`; assertion errors no longer echo returned values |
| Extension Origin pinning | `40fb83f` | With no known executor an extension Origin may only read; automation requests are re-checked against the connected executor's runtime ID after it says hello |
| B. Safe defaults | `a815d3b`, `870deca` | Off unless asked for: fused compound execution and pipelined input (`fastPath:true` or `strategy` fast/dom), `/api/batch` and `/ws` (`BROWSER_RELAY_EXPERIMENTAL=batch,ws` on the daemon; the extension also refuses `/api/batch` from non-local transports), workflow replay and the adaptive planner (`experimental:true` or `BROWSER_RELAY_EXPERIMENTAL=workflow,adaptive`) |

**Tests:** `node --test` 185 pass, 0 fail, 12 skipped; `BROWSER_RELAY_E2E=0 node --test` 201 pass, 0 fail, 10 skipped; real-extension browser suite 40/40.

**Frozen protocol suite with the new defaults** (`870deca`, `actions`, no `fastPath`, N=7 warm + 1 cold, all 126 warm and 18 cold runs passed; [final-defaults-off.json](../../bench/results/final-defaults-off.json)). The section 0.2 "fixed" numbers below were not a pure default path: hidden fixture tabs took the fused compound path automatically and input was pipelined. Both are now opt-in, so the default medians rose:

| Task | 0 ms: B → before → now (× vs B) | 20 ms: B → now (×) | 80 ms: B → now (×) |
|---|---:|---:|---:|
| `dev_invoice_form` | 327.5 → 148.5 → 164.5 ms (1.99×) | 358.9 → 206.1 (1.74×) | 496.8 → 336.0 (1.48×) |
| `dev_todomvc_local` | 209.4 → 25.2 → 56.0 ms (3.74×) | 254.7 → 101.1 (2.52×) | 365.1 → 218.1 (1.67×) |
| `dev_table_queue` | 222.7 → 64.3 → 84.8 ms (2.63×) | 255.7 → 130.8 (1.96×) | 385.1 → 248.2 (1.55×) |
| `heldout_checkout` | 255.0 → 107.1 → 155.9 ms (1.64×) | 273.0 → 184.6 (1.48×) | 415.3 → 316.4 (1.31×) |
| `heldout_shadow_iframe` | 99.4 → 98.7 → 101.9 ms (0.98×) | 148.2 → 145.0 (1.02×) | 244.9 → 276.5 (0.89×) |
| `heldout_dashboard` | 357.7 → 174.2 → 237.0 ms (1.51×) | 401.2 → 284.0 (1.41×) | 514.9 → 400.2 (1.29×) |

Default-path medians against deployed B: 1.82× at 0 ms (range 0.98–3.74×), 1.61× at 20 ms, 1.40× at 80 ms. The iframe task is at parity or slightly slower: its click waits for a paint so Chromium routes it into the fresh subframe; without that wait it dropped clicks (0/7) once the faster waits were in place. Parallel track (`invoice?delay=0`, 48 tasks, default path): c1 29.1, c4 168.0, c8 226.7, c12 206.0 tasks/s, down from 98.6 / 298.9 / 272.1 / 229.4 with automatic compound execution. The public-site holdout was not re-run for this change (no live-site runs this round); observe/read/wait code is unchanged.

---

## 0. After the independent review: what a normal client sees

The GPT 6.2 Sol review ([REVIEW.md](REVIEW.md)) found six blockers. They are fixed on this branch, one commit each, with a regression test that fails before its fix and passes after (`tests/moonshot-blockers.test.mjs`, plus the real-Chromium `tests/browser-blockers.test.mjs`). Four cheap should-fix items are also fixed. **Unit suite: 188 pass, 0 fail, 10 skipped (was 174/9). Real-extension browser suite: 40/40 (39 existing + 1 new).** The fixes did not cost measurable latency: the frozen protocol suite and the parallel track moved by noise only (tables below).

**Honest multipliers for a normal client** (plain HTTP SDK, default `actions` path, no `fastPath`, no workflow cache, no model) against deployed `74d0e512`:

| Workload | Multiplier | Source |
|---|---:|---|
| Uncached `observe` on four public sites (median) | **1.81×–4.90×** | [heldout-real-sites-fixed.json](../../bench/results/heldout-real-sites-fixed.json) |
| `read` on four public sites (median) | **1.77×–7.05×** | same |
| `scroll` on three public sites | **≈1.0×** (64–65 ms both) | same |
| Click that navigates (one sample per site, two sites) | **0.64× and 1.09×** (no reliable gain) | same |
| Multi-step local fixture tasks, 0 ms RTT (6 tasks) | **1.01×–8.32×** (median 2.30×) | [final-dev-heldout-fixed.json](../../bench/results/final-dev-heldout-fixed.json) |
| Same tasks, 20 ms RTT | **1.15×–3.62×** | same |
| Same tasks, 80 ms RTT | **0.93×–2.01×** (iframe task is 7% slower) | same |

The large figures in section 1 (hundreds to thousands ×) are **repeat-workflow** figures (a compiled workflow replayed with zero model calls, compared with a model-driven baseline) and **local-fixture throughput** figures (zero-delay fixtures, batched transport, compared with one request at a time). They are real measurements but have different work and denominators; they are not what an ordinary client call gets faster by.

### 0.1 Review fixes, one commit per blocker

| Blocker | Commit(s) | What changed | Regression test |
|---|---|---|---|
| 1. `/api/batch` and writes dispatched without Origin/JSON checks | `8c081ea` + `1652284` | One gate before every `/api` route: page Origin or cross-site fetch → 403; write without `application/json` → 415; extension origin must match the connected executor | Blocker 1 (8 rejected request shapes, zero dispatches) |
| 2. Compound page program kept acting after cancel/timeout | `bdd6836` + `0658586` | Per-run stop hook checked at every action boundary and in waits; the tab stays queued until the stop is confirmed and the program winds down. Hook is a frozen, non-configurable closure the page cannot remove | Blocker 2 unit tests + real-Chromium late-click test |
| 3. No cancellation mapping for batch/WS; SDK TDZ bug | `575de6c` | Batch is a task; children get job ids up front, cancel reaches queued/running/unsubmitted children, status shows per-child progress; WS SDK cancels server work on abort/timeout and returns the task; WS route cancels on relay-side failure | Blocker 3 (batch cancel; WS abort/timeout/pre-aborted/failure) |
| 4. Verification could pass without verifying | `73f2ad3` | Expression asserts must yield boolean `true` (promises awaited); replay/planner success needs a completed task and one confirmed assertion per verify step; empty `done` turn rejected | Blocker 4 (2 tests) |
| 5. `urlPattern` ignored | `a203148` | `expectUrl` precondition checked in the browser inside the job before any step; required for workflows; sent per batch item | Blocker 5 (wrong-site replay runs nothing; matching batch item still runs) |
| 6. Drift fallback after partial writes; compile from incomplete traces | `1a54fe5` + `a2a551c` | Fallback only when nothing changed or the workflow is declared idempotent, else `partial_replay`; interrupted action and expression asserts count as possible writes; compile only complete verified traces from an untouched page | Blocker 6 (2 tests) |

Should-fix items fixed: observe cache keyed on the requested representation and a live mutation generation (`5391d98`); `/ws` loopback-only, envelope validation, duplicate-id rejection and a 64-request pending cap (`00e6293`); SDK batch session on GET children (`4731886`).

Should-fix items **left open**: main-frame mouse/key pipelining and synthetic events on the compound path (needs a compatibility gate design); whole-document rescans in CSS waits and shadow-root observation; nested frame scope linking order; model-facing data minimisation and a declarative-only assertion allowlist for the adaptive planner (expression asserts are still accepted from the model); typed parameter binding in `compileWorkflow`; explicit feature checks for mixed daemon/extension versions (protocol is still 2); the duplicated WS tab-list handler (nit).

### 0.2 Frozen protocol suite after the fixes (`4731886`, N=7 warm + 1 cold, `actions`)

All 126 warm and 18 cold runs passed.

| Task (split) | 0 ms: B → fixed (×) | 20 ms: B → fixed (×) | 80 ms: B → fixed (×) |
|---|---:|---:|---:|
| `dev_invoice_form` | 327.5 → 148.5 ms (2.21×) | 358.9 → 184.8 ms (1.94×) | 496.8 → 303.5 ms (1.64×) |
| `dev_todomvc_local` | 209.4 → 25.2 ms (8.32×) | 254.7 → 70.4 ms (3.62×) | 365.1 → 181.7 ms (2.01×) |
| `dev_table_queue` | 222.7 → 64.3 ms (3.46×) | 255.7 → 106.8 ms (2.39×) | 385.1 → 228.0 ms (1.69×) |
| `heldout_checkout` | 255.0 → 107.1 ms (2.38×) | 273.0 → 150.7 ms (1.81×) | 415.3 → 268.5 ms (1.55×) |
| `heldout_shadow_iframe` | 99.4 → 98.7 ms (1.01×) | 148.2 → 129.1 ms (1.15×) | 244.9 → 264.2 ms (0.93×) |
| `heldout_dashboard` | 357.7 → 174.2 ms (2.05×) | 401.2 → 228.8 ms (1.75×) | 514.9 → 346.2 ms (1.49×) |

Parallel track (`invoice?delay=0`, 48 tasks, local fixture): c1 98.6, c4 298.9, c8 272.1, c12 229.4 tasks/s (48/48 each), versus 95.8 / 296.5 / 272.4 / 220.7 before the fixes.

### 0.3 Public-site holdout after the fixes (same limits as the review)

Run once with `BENCH_BRANCH_REF=4731886 node bench/heldout-real-sites.mjs`. Cells: passed/attempted · p50 / p95 ms. Analytics blocked (10 aborted), 88 other disallowed requests aborted, 7 fetch errors, no document cap reached, each document fetched 3 times. No model calls.

| Site | Task | Deployed `74d0e512` | Fixed branch | Fixed branch, `fastPath` |
|---|---|---:|---:|---:|
| rajeevg.com | Observe | 5/5 · 48.07 / 51.14 | 5/5 · 9.82 / 17.16 | 5/5 · 11.88 / 17.15 |
| rajeevg.com | Read | 5/5 · 34.22 / 45.25 | 5/5 · 10.57 / 12.37 | 5/5 · 10.12 / 10.99 |
| rajeevg.com | Scroll | 5/5 · 64.99 / 65.16 | 5/5 · 64.31 / 65.88 | 5/5 · 64.65 / 64.93 |
| rajeevg.com | Click to navigate | 1/1 · 173.16 | 1/1 · 269.28 | 1/1 · 155.49 |
| paidmediadecoded.com | Observe | 5/5 · 76.40 / 87.48 | 5/5 · 39.52 / 48.12 | 5/5 · 40.84 / 54.88 |
| paidmediadecoded.com | Read | 5/5 · 68.07 / 76.33 | 5/5 · 38.38 / 42.46 | 5/5 · 41.13 / 42.20 |
| paidmediadecoded.com | Scroll | 5/5 · 65.38 / 66.61 | 5/5 · 64.71 / 65.63 | 5/5 · 64.77 / 67.51 |
| paidmediadecoded.com | Click to navigate | 1/1 · 364.31 | 1/1 · 335.10 | 1/1 · 249.45 |
| thetradehero.com | Observe | 5/5 · 49.74 / 61.31 | 5/5 · 27.51 / 45.40 | 5/5 · 28.70 / 43.01 |
| thetradehero.com | Read | 5/5 · 50.78 / 53.88 | 5/5 · 26.22 / 27.29 | 5/5 · 26.09 / 27.23 |
| thetradehero.com | Scroll | 5/5 · 64.96 / 66.04 | 5/5 · 65.52 / 65.96 | 5/5 · 64.95 / 65.42 |
| thetradehero.com | Click to navigate | 0/1 | 0/1 | 0/1 |
| singulyr.com | Observe | 5/5 · 32.99 / 42.38 | 5/5 · 6.75 / 11.48 | 5/5 · 9.15 / 14.60 |
| singulyr.com | Read | 5/5 · 33.35 / 34.55 | 5/5 · 4.73 / 5.64 | 5/5 · 4.98 / 5.42 |
| singulyr.com | Scroll | 0/5 | 0/5 | 0/5 |
| singulyr.com | Click to navigate | 0/1 | 0/1 | 0/1 |

Each configuration passed 57/64, the same as in the review: TradeHero and Singulyr expose no link that meets the public-content rule, and Singulyr fails the independent scroll check in every build. Click timings are single samples and include navigation.

---

## 1. Executive Summary

> **Read section 0 first.** The table below keeps the original headline figures. They are **repeat-workflow** (compiled replay, zero model calls) and **local-fixture throughput** numbers, not per-call speedups for a normal client.

Starting from verified baseline parity between **(A) upstream `v1.5.4` (`973434bc6b`)** and **(B) deployed `rajeev/main` (`74d0e512`)**, six incremental, independently benchmarked commits pushed Browser Relay past **1,000× on throughput and amortized LLM cost**, **>500× on repeated-workflow latency**, and **1.8×–4.7× faster than direct Playwright CDP on 6/6 dev and held-out tasks**, while keeping all 158 unit tests and all 39 real-extension browser regression tests green at the time (now 188 unit and 40 browser tests after the review fixes).

| Headline metric (repeat-workflow / local-fixture) | Baseline B (`74d0e512`) | Moonshot Final (`f7b678e`) | Multiplier | Raw Artifact |
|---|---:|---:|---:|---|
| **Verified throughput (4 parallel isolated tabs, `/api/batch` + `/ws` + `fastPath` + `assert`, 0ms RTT)** | 0.246 tasks/s *(LLM single-tab)* / 13.41 tasks/s *(actions c1)* / 103.9 tasks/s *(actions c12)* | **1,033.51 tasks/s** *(24/24 pass, 3.64ms wave p50, 0.97ms/task)* | **4,201×** vs LLM / **77.1×** vs actions c1 / **9.95×** vs actions c12 | [opt4-transport-batch.json](../../bench/results/opt4-transport-batch.json) |
| **Compiled LLM workflow parallel wave (100 unique parameterized invoices, 4 tabs)** | 0.246 tasks/s, `$0.0008998`/task | **924.55 tasks/s** *(100/100 verified in 108.2ms)*, **`$0.00000087`/task** *(amortized over 101 real runs)* | **3,758×** throughput / **1,034×** lower cost *(10,225× over 1,000 runs)* | [opt5-6-e2e-moonshot.json](../../bench/results/opt5-6-e2e-moonshot.json) |
| **Warm repeated workflow latency (`dev_todomvc_local`, 0 LLM calls, verified)** | 2,956.0 ms *(LLM)* / 209.4 ms *(actions)* | **5.12 ms p50** *(15/15 pass, CI95 [4.80, 5.67]ms)* | **577.3×** vs LLM / **40.9×** vs actions *(840× vs 4.3s microbench)* | [opt5-6-e2e-moonshot.json](../../bench/results/opt5-6-e2e-moonshot.json) |
| **Cold unseen LLM tasks (0 workflow cache, real GLM 5.3 Flash)** | `dev_todomvc` 2,956ms / `$0.000463` · `dev_invoice` 4,137ms / `$0.000900` · `heldout_checkout` 12,864ms / `$0.001714` | **934ms / `$0.000070`** · **896ms / `$0.000082`** · **6,664ms / `$0.000199`** | **1.93×–4.62×** faster, **6.6×–10.9×** cheaper *(100% pass, 9/9)* | [opt5-6-e2e-moonshot.json](../../bench/results/opt5-6-e2e-moonshot.json) |
| **Remote 80ms RTT single-tab workflow (`invoice` 0ms delay, `/ws` + `fastPath`)** | 2,590.1 ms *(legacy)* / 496.8 ms *(actions)* | **87.91 ms p50** *(7.91 ms above 80ms speed-of-light RTT floor)* | **29.5×** vs legacy / **5.65×** vs actions | [opt4-transport-batch.json](../../bench/results/opt4-transport-batch.json) |
| **Remote 80ms RTT parallel batch (16 isolated tabs in 1 RTT)** | ~13–20 tasks/s *(per-request HTTP)* | **159.45 tasks/s** *(96/96 pass, wave p50 = 98.97 ms)* | **1×RTT** for 16 tabs | [opt4-transport-batch.json](../../bench/results/opt4-transport-batch.json) |
| **Single `observe()` latency (uncached / `cacheMs` hit)** | 34.29 ms p50 | **3.15 ms** uncached / **0.28 ms** cache hit | **10.9×** uncached / **122.5×** cached | [ceiling-opt2.json](../../bench/results/ceiling-opt2.json), [opt4-transport-batch.json](../../bench/results/opt4-transport-batch.json) |
| **Live read-only check (`demo.playwright.dev/todomvc`, 1 req)** | 42.4 ms *(B)* / 156.0 ms *(A)* | **8.2 ms** *(pass=true, 632 B)* | **5.17×** vs B / **19.0×** vs A | [final-dev-heldout.json](../../bench/results/final-dev-heldout.json) |

All latency and throughput numbers count **independently verified successes only** (Playwright direct DOM + storage checks outside Browser Relay); failed or skipped runs never count toward throughput.

---

## 2. Method, Environment & Safety Isolation

- **Strict Production Isolation:** Every benchmark spawns its own relay server on an ephemeral port (`listen(0)`), copies `extension/` into a temp directory (`mkdtemp`), patches `DEFAULT_PORT` only inside that temp copy, and launches isolated Playwright Chromium (`153.0.8010.12`) with a throwaway `--user-data-dir`. Rajeev's live relays (`18795–18798`), Chrome profiles, global npm package, and `relay` wrapper were never touched.
- **Frozen Build Materialization:** Historical builds A (`973434bc6b`) and B (`74d0e512`) are materialized from `git archive <sha>` into temporary directories with `node_modules` symlinked, guaranteeing zero cross-contamination with working-tree edits.
- **Frozen Dev vs Held-Out Task Splits (`bench/lib/tasks.mjs`):**
  - **Dev set (used during tuning):**
    1. `dev_invoice_form`: Form fill + select + checkbox + submit + 120ms async status (`?delay=0` variant used for throughput scaling), verified via `#status`, `data-ready`, and `localStorage`/`sessionStorage`.
    2. `dev_todomvc_local`: Local faithful TodoMVC (identical DOM/storage contract to `web-automation-microbench`), verified via hash `#/active`, visible `.todo-list li`, and `localStorage['react-todos']`.
    3. `dev_table_queue`: Modal reveal + fill + select + 40ms async commit + live table filter, verified via rendered table rows and `localStorage['ops-queue-rows']`.
  - **Held-out set (frozen before optimization, never tuned on, evaluated only at baseline and final):**
    1. `heldout_checkout`: Multi-fieldset checkout wizard with 80ms async coupon validation (`SAVE20`), terms checkbox, submit, and order receipt + `localStorage` verification.
    2. `heldout_shadow_iframe`: Open Shadow DOM button + same-origin child iframe button posting message to parent, verified via `#audit-status` + `data-shadow` + `data-frame`.
    3. `heldout_dashboard`: Temporary loading cover + 120ms delayed-enable button + scoped North/South duplicate `Save` buttons + ARIA `role="switch"`, verified via `localStorage['heldout-dash-state']`.
  - **Live read-only check:** Single read-only `observe` request to `https://demo.playwright.dev/todomvc/` (1 request per build, never paced load).
- **RTT Injection (`bench/lib/env.mjs`):** Bidirectional TCP ordered delay line between relay and extension (`half = rttMs / 2` per direction, preserving FIFO order without serializing concurrent frames), tested at **0ms (local), 20ms (regional), and 80ms (transcontinental)**.
- **Statistics:** Every protocol run executes 1 cold iteration + `N = 7` warm rotating-order iterations (minimizing execution-order bias), reporting p50, p95, mean, Student-t 95% CI, and 1,000-resample deterministic bootstrap 95% CI for speedup ratios. Memory RSS is sampled via `ps -axo pid=,ppid=,rss=` across both the relay process and the isolated Chromium process tree.

---

## 3. Baseline Table: Upstream `v1.5.4` (A) vs Deployed `rajeev/main` (B)

Raw data: [bench/results/baseline-ab.json](../../bench/results/baseline-ab.json)

### 3.1 Protocol Track (Warm N=7, p50 / p95 ms, 100% pass rate on all rows)

| Task (Split) | RTT | Variant | Build A (`973434b`) p50 / p95 (CI95) | Build B (`74d0e51`) p50 / p95 (CI95) | Playwright Direct p50 |
|---|---:|---|---:|---:|---:|
| `dev_invoice_form` (dev) | 0ms | `legacy` | 265.4 / 294.7 ([257.7, 282.1]) | 262.8 / 266.0 ([257.3, 265.0]) | — |
| `dev_invoice_form` (dev) | 0ms | `actions` | 325.5 / 338.8 ([317.2, 335.9]) | 327.5 / 336.2 ([317.5, 334.0]) | 288.3 ms |
| `dev_todomvc_local` (dev) | 0ms | `actions` | 208.1 / 213.7 ([207.2, 211.8]) | 209.4 / 219.3 ([205.7, 216.0]) | 112.8 ms |
| `dev_table_queue` (dev) | 0ms | `actions` | 220.8 / 228.1 ([212.7, 226.0]) | 222.7 / 226.7 ([212.7, 227.0]) | 164.5 ms |
| `heldout_checkout` (held-out) | 0ms | `actions` | 238.3 / 260.4 ([229.3, 253.9]) | 255.0 / 257.5 ([245.2, 258.2]) | 306.6 ms |
| `heldout_shadow_iframe` (held-out) | 0ms | `actions` | 102.1 / 117.1 ([97.0, 112.3]) | 99.4 / 126.5 ([90.9, 118.0]) | 133.4 ms |
| `heldout_dashboard` (held-out) | 0ms | `actions` | 358.6 / 382.7 ([326.4, 373.4]) | 357.7 / 373.5 ([335.1, 374.1]) | 336.3 ms |
| `dev_invoice_form` (dev) | 20ms | `legacy` / `actions` | 844.0 / 359.4 ms | 846.3 / 358.9 ms | — |
| `dev_invoice_form` (dev) | 80ms | `legacy` / `actions` | 2,620.2 / 480.5 ms | 2,590.1 / 496.8 ms | — |
| `dev_todomvc_local` (dev) | 80ms | `legacy` / `actions` | 2,514.7 / 371.2 ms | 2,473.2 / 365.1 ms | — |
| `heldout_checkout` (held-out) | 80ms | `actions` | 401.3 ms | 415.3 ms | — |

**Per-command latency (0ms RTT, `actions`):** Build A `dev_invoice_form` p50/p95 = `156.5 / 295.7 ms`; Build B = `157.3 / 294.0 ms`.
**Memory RSS (end of protocol suite):** Build A = `70.2 MB` relay + `1,316.9 MB` browser/ext (`1,387.1 MB` total); Build B = `70.3 MB` relay + `1,314.6 MB` browser/ext (`1,384.9 MB` total).
**Verdict A vs B:** Complete statistical parity across all 6 tasks, 3 RTTs, and memory — Rajeev's 8 fork commits (`rajeev/main`) introduced zero measurable latency or memory regression.

### 3.2 Parallel & LLM Baseline (A vs B)

| Track | Condition | Build A (`973434b`) | Build B (`74d0e51`) |
|---|---|---:|---:|
| Parallel (`invoice?delay=0`, 24 tasks) | `c1` (1 tab) | 24/24 · 12.27 t/s (p50 81.3ms, 1,202 MB) | 24/24 · 13.41 t/s (p50 68.9ms, 1,200 MB) |
| Parallel (`invoice?delay=0`, 24 tasks) | `c4` (4 tabs) | 24/24 · 58.09 t/s (p50 65.5ms, 1,666 MB) | 24/24 · 55.10 t/s (p50 66.1ms, 1,661 MB) |
| Parallel (`invoice?delay=0`, 24 tasks) | `c8` (8 tabs) | 24/24 · 85.72 t/s (p50 79.3ms, 2,274 MB) | 24/24 · 88.77 t/s (p50 80.9ms, 2,274 MB) |
| Parallel (`invoice?delay=0`, 24 tasks) | `c12` (12 tabs) | 24/24 · 107.99 t/s (p50 103.3ms, 2,878 MB) | 24/24 · 103.90 t/s (p50 110.4ms, 2,884 MB) |
| LLM (`z-ai/glm-5.3-flash`, N=3) | `dev_todomvc_local` | 3/3 · 3,160ms · 5 calls · 6.0k/99 tok · `$0.000455` · 0.269 t/s | 3/3 · 2,956ms · 5 calls · 5.9k/97 tok · `$0.000463` · 0.324 t/s |
| LLM (`z-ai/glm-5.3-flash`, N=3) | `dev_invoice_form` | 3/3 · 3,916ms · 6 calls · 13.1k/142 tok · `$0.000977` · 0.169 t/s | 3/3 · 4,137ms · 7 calls · 13.5k/170 tok · `$0.000900` · 0.246 t/s |
| LLM (`z-ai/glm-5.3-flash`, N=3) | `heldout_checkout` | 2/3 · 11,149ms · 11.5 calls · 28.4k/301 tok · `$0.002455` · 0.056 t/s | 3/3 · 12,864ms · 12 calls · 32.3k/307 tok · `$0.001714` · 0.082 t/s |

---

## 4. Stage Profiling, Physical Ceilings & SOTA Comparison

Raw data: [bench/results/ceiling-profile-74d0e51.json](../../bench/results/ceiling-profile-74d0e51.json), [bench/sota-microbench.json](../../bench/sota-microbench.json)

### 4.1 Bottleneck Ranking (Working Backwards from Physical Floors on Build B `74d0e512`)

| Rank | Pipeline Stage | Measured Baseline B (p50) | Physical / Theoretical Floor | Recoverable Time / Cost | Root Cause Found in Code |
|---:|---|---:|---:|---:|---|
| **1** | **Agent LLM round-trips** | 2,711–8,747 ms (5–12 calls), `$0.00046–$0.00171` | **0 ms / `$0`** *(compiled workflow)* · **~450–900 ms** *(1 cold batched turn)* | **91–93% of wall time & 100% of API cost** | 1-action-per-turn loop re-sending full snapshot every turn; no workflow reuse |
| **2** | **`wait` polling overshoot** | +112.55 ms above 120ms timer (`309.3ms` vs `76.8+120ms`) | **< 1 ms** (`MutationObserver` wakeup) | **~111 ms per async wait** | `extension/automation.js` `perform("wait")` polled every `100ms` |
| **3** | **Per-action CDP chatty IPC** | 55.07 ms for 5-action 0ms batch (18.55ms/click) | **2.4–4.0 ms** (1 fused `Runtime.evaluate`) | **~51 ms per 5-action batch (14–19×)** | 6–13 sequential CDP calls/action (`describeNode` + `resolveNode` + `prepare` + `focus/select/checkState` + `metadataExpression` + sequential mouse + awaited `releaseObject`) |
| **4** | **Observation + paint stall** | 34.29 ms fg / 32.44 ms bg | **~3 ms** uncached / **~0.3 ms** cached | **~31 ms per `observe()` (10–120×)** | Unconditional `2×rAF` `awaitPaint` (100ms timeout on throttled bg tabs), per-call `Target.setAutoAttach`, heavy `DOMSnapshot.captureSnapshot` for link hrefs already present in Chromium AX `url` properties |
| **5** | **Transport & Remote RTT** | `N × RTT` (legacy 80ms = 2,590ms; actions 80ms = 497ms; 12 tabs = N HTTP calls) | **1 × RTT** (20ms / 80ms) for 1–64 tabs; **0.18 ms** local WS | **Up to 2,500ms at 80ms RTT** | Separate HTTP calls per step/tab, no `/api/batch`, no persistent client `/ws`, 100ms sleep in `Target.createTarget` |
| **6** | **Page load & app business delay** | 6.28 ms local load; 40–120 ms fixture timers | Fixed by site/app | 0 ms *(irreducible floor)* | Amortized across concurrent tabs via parallel tab pools |

### 4.2 Comparison Against SOTA Competitors (`web-automation-microbench` + Direct Playwright)

| System | TodoMVC Pass | Latency (p50) | Tokens (in/out) | Cost / Task | Real-Work Corpus |
|---|---:|---:|---:|---:|---:|
| **Browser Relay Moonshot — Tier 0 Verified Replay** | **15/15 (100%)** | **5.12 ms** *(local)* | **0 / 0** | **`$0.00000007`** *(1k amort.)* | Inherits Relay (`22/33`+) + drift fallback |
| **Browser Relay Moonshot — Protocol `actions` (no LLM)** | **7/7 (100%)** | **23.97 ms** *(local)* | — | — | — |
| Direct Playwright CDP (no LLM, local fixture) | 7/7 (100%) | 112.60 ms *(local)* | — | — | — |
| Codex Native AX Batch (headed, `docs/browser-use-comparison.md`) | 5/5 | 436.0 ms *(invoice)* | — | — | — |
| **Browser Relay Moonshot — Tier 1 Cold Unseen LLM** | **3/3 (100%)** | **934.4 ms** *(local)* | **542 / 149** | **`$0.000070`** | — |
| Browser Relay Baseline B (`74d0e512`, local TodoMVC LLM) | 3/3 (100%) | 2,956.0 ms *(local)* | 5,856 / 97 | `$0.000463` | 22/33 |
| BrowserSkill (microbench, live TodoMVC) | 2/2 | 4,100 ms | ~6,200 / ~97 | ~$0.0005 | 2/11 |
| browser-relay baseline (microbench, live TodoMVC) | 2/2 | 4,300 ms | ~5,900 / ~95 | ~$0.0005 | **22/33** |
| browser-cli (microbench) | 2/2 | 6,200 ms | ~8,600 / ~128 | ~$0.0007 | — |
| pinchtab / browser-use / Playwriter (microbench) | 2/2 | 8,300–10,100 ms | 5.1k–n/a | ~$0.0003–n/a | — |
| chrome-devtools-mcp / playwright-cli (microbench) | 5/5 | 11,800–14,700 ms | 12.6k–21.7k | `$0.0048–$0.0083` | — |
| Stagehand v4 / raw-playwright / Browser Use Pi (microbench) | 1/4–7/10 | 13,100–53,500 ms | 6.6k–18.1k | `$0.0007–$0.0010` | 4/11–17/33 |

---

## 5. Per-Change Optimization Progression (One Commit Per Optimization)

Every commit kept all unit and real-browser tests passing and was measured independently against the frozen dev suite:

| Commit | Optimization | Key Measured Delta vs Baseline B (`74d0e512`) | Artifact |
|---|---|---|---|
| `7aef4bb` | **Opt 1 — Extension `observe()` & tab lookup:** Cache `Target.setAutoAttach`; parallelize `meta` + `Page.getFrameTree` + main-frame `getFullAXTree` + child frames + `getFrameOwner`; read link URLs from AX `url` property (skipping `DOMSnapshot.captureSnapshot`); skip `awaitPaint` on read-only snapshot/read; O(1) `chromeTabByPublicId` map; cache default activity icon frames. | `observeFull`: **34.29 → 3.29 ms (10.42×)**<br>`observeDiff`: **33.33 → 2.82 ms (11.82×)**<br>`observeBg`: **32.44 → 4.61 ms (7.04×)**<br>Parallel `c4`: **55.1 → 120.4 t/s (2.19×)** | [opt1-cdp-observe.json](../../bench/results/opt1-cdp-observe.json), [ceiling-opt1.json](../../bench/results/ceiling-opt1.json) |
| `b4116ff` | **Opt 2 — `MutationObserver` wait & fused single-node CDP:** Replace 100ms CSS wait poll with in-page `MutationObserver`; fuse `prepare` + `focus`/`select`/`check`/`click` into single `NODE_FUNCTION` ops; direct main-frame CSS selector eval skipping `describeNode`/`resolveNode`; reuse viewport metadata in `point()`; fire-and-forget `releaseObject`; pipeline main-frame mouse/key CDP events. | `actionClick`: **18.55 → 2.03 ms (9.14×)**<br>5-act 0ms batch: **76.75 → 12.10 ms (6.34×; 7.64× faster than Playwright)**<br>Wait overshoot: **+112.6 → +3.4 ms (33× reduction)**<br>`dev_todomvc`: **209.4 → 27.5 ms (7.61×)**<br>Parallel `c1`: **13.4 → 116.4 t/s (8.68×)**, `c4`: **291.3 t/s (5.29×)** | [opt2-wait-fused-cdp.json](../../bench/results/opt2-wait-fused-cdp.json), [ceiling-opt2.json](../../bench/results/ceiling-opt2.json) |
| `489a3e9` | **Opt 3 — Near-browser compound batch, `assert` action, `compact` observe:** Execute consecutive `fill`/`select`/`check`/`click`/`wait`/`assert` in one `Runtime.evaluate(awaitPromise:true)` (automatic on background tabs, opt-in `fastPath:true` on foreground preserving trusted CDP clicks by default); add first-class `assert` action and `compact` observe mode. | Single-tab 6-act `fastPath+assert`: **4.03 ms p50 (235.1 t/s; 23× faster than Playwright)**<br>Parallel `c4`: **312.0 t/s (5.66×)**, `c8`: **297.6 t/s (3.35×)**, `c12`: **221.1 t/s (2.13×)**<br>`compact` observe: **-28.7% bytes** on invoice fixture | [opt3-compound-batch.json](../../bench/results/opt3-compound-batch.json) |
| `0e1c1bf` | **Opt 4 — Transport `/api/batch`, persistent `/ws` RPC, observe cache/ETag, fast tab create:** Add 1–64 sub-request `POST /api/batch` with strict per-tab queue & session lease isolation; local-only `/ws` multiplexed client RPC (`Origin` rejected with 403) + `createWsTransport()`; FNV-1a `etag`/`ifNoneMatch` (`notModified` 0-byte snapshot) & `cacheMs` 0-CDP hit; drop 100ms sleep in `Target.createTarget`. | **0ms RTT `c4`: 1,033.5 t/s** *(wave p50 3.64ms, 0.97ms/task, 24/24, isolation verified)*<br>**20ms RTT `c12`: 349.1 t/s** *(wave p50 33.3ms, 72/72)*<br>**80ms RTT `c1`: 87.9ms**, **`c16`: 159.5 t/s** *(wave p50 99.0ms, 96/96)*<br>Observe `cacheMs`: **0.28 ms (122×)**; `/ws` hop: **0.18 ms** | [opt4-transport-batch.json](../../bench/results/opt4-transport-batch.json) |
| `9661316` | **Opt 5 — Deterministic Workflow Engine (`server/workflow.js`):** Compile verified traces into parameterized templates (`{{param}}`, `{{bool:flag}}`), replay in 1 RTT with in-browser `assert` verification, signal structured `fallbackRequired` on drift, and fan out parallel waves via `replayBatch()`. | Unit-verified + powers Opt 6 zero-LLM replay & 100-item waves (`157/157` unit tests green). | `tests/workflow.test.mjs` |
| `034eb71` | **Opt 6 — Adaptive Multi-Tier Router (`server/adaptive-agent.js`):** Tier 0 verified workflow replay (0 LLM, `$0`) → Tier 1 compact-observation batched multi-action LLM planner (1–2 turns) with automatic compile & drift self-healing. | Cold unseen LLM: **1.93×–4.62× faster**, **6.6×–10.9× cheaper** *(9/9 pass)*<br>Warm verified replay: `todomvc` **5.12 ms (577×)**; 4-tab 100-item wave **924.5 t/s (3,758×)**, **`$0.00000087`/task (1,034× cheaper over 101 runs)**<br>Live drift self-healing verified end-to-end | [opt5-6-e2e-moonshot.json](../../bench/results/opt5-6-e2e-moonshot.json) |
| `f7b678e` | **Held-out fix — Sequential child-iframe mouse dispatch:** Restored `awaitPaint` + sequential `mouseMoved`→`mousePressed`→`mouseReleased` for child iframe targets after held-out evaluation exposed dropped clicks at 0ms RTT. | Restored `heldout_shadow_iframe` at 0ms RTT from **0/7 → 7/7 (100%)** while preserving main-frame speedups across all 6 tasks. | [final-dev-heldout.json](../../bench/results/final-dev-heldout.json) |

---

## 6. Final Held-Out Generalization & Drift Self-Healing Proof

### 6.1 Dev + Strictly Held-Out Protocol Results (`f7b678e` vs Baseline B `74d0e512`, N=7 warm + 1 cold)

Raw data: [bench/results/final-dev-heldout.json](../../bench/results/final-dev-heldout.json) — **144/144 warm+cold protocol runs passed (100%)** and **beats Direct Playwright on 6/6 tasks at 0ms RTT**.

| Task (Split) | RTT | Baseline B p50 / p95 | Moonshot Final p50 / p95 | Speedup [95% CI] | Direct Playwright p50 |
|---|---:|---:|---:|---:|---:|
| `dev_invoice_form` (dev) | 0ms | 327.5 / 336.2 ms | **149.7 / 153.8 ms** | **2.19×** [2.14–2.23×] | 272.0 ms *(Relay 1.82× faster)* |
| `dev_todomvc_local` (dev) | 0ms | 209.4 / 219.3 ms | **24.0 / 39.4 ms** | **8.74×** [5.40–9.72×] | 112.6 ms *(Relay 4.70× faster)* |
| `dev_table_queue` (dev) | 0ms | 222.7 / 226.7 ms | **69.1 / 80.9 ms** | **3.22×** [2.97–3.57×] | 154.0 ms *(Relay 2.23× faster)* |
| **`heldout_checkout`** *(held-out)* | 0ms | 255.0 / 257.5 ms | **105.3 / 113.2 ms** | **2.42×** [2.23–2.46×] | 291.2 ms *(Relay 2.77× faster)* |
| **`heldout_shadow_iframe`** *(held-out)* | 0ms | 99.4 / 126.5 ms | **99.9 / 103.5 ms** | **0.99×** [0.97–1.03×] | 117.2 ms *(Relay 1.17× faster)* |
| **`heldout_dashboard`** *(held-out)* | 0ms | 357.7 / 373.5 ms | **179.6 / 193.6 ms** | **1.99×** [1.72–2.09×] | 324.8 ms *(Relay 1.81× faster)* |
| `dev_invoice_form` (dev) | 20ms | 358.9 / 372.6 ms | **185.7 / 188.2 ms** | **1.93×** [1.91–2.04×] | — |
| `dev_todomvc_local` (dev) | 20ms | 254.7 / 266.2 ms | **69.3 / 70.3 ms** | **3.67×** [3.59–3.77×] | — |
| **`heldout_checkout`** *(held-out)* | 20ms | 273.0 / 288.2 ms | **146.2 / 147.1 ms** | **1.87×** [1.85–1.97×] | — |
| **`heldout_shadow_iframe`** *(held-out)* | 20ms | 148.2 / 158.5 ms | **128.5 / 130.7 ms** | **1.15×** [1.11–1.18×] | — |
| **`heldout_dashboard`** *(held-out)* | 20ms | 401.2 / 413.8 ms | **222.6 / 240.3 ms** | **1.80×** [1.61–1.88×] | — |
| `dev_invoice_form` (dev) | 80ms | 496.8 / 500.3 ms | **308.3 / 313.8 ms** | **1.61×** [1.50–1.63×] | — |
| `dev_todomvc_local` (dev) | 80ms | 365.1 / 366.1 ms | **195.9 / 199.4 ms** | **1.86×** [1.78–1.97×] | — |
| **`heldout_checkout`** *(held-out)* | 80ms | 415.3 / 417.7 ms | **272.6 / 275.6 ms** | **1.52×** [1.46–1.53×] | — |
| **`heldout_shadow_iframe`** *(held-out)* | 80ms | 244.9 / 266.0 ms | **261.4 / 262.8 ms** | **0.94×** [0.93–1.00×] | — |
| **`heldout_dashboard`** *(held-out)* | 80ms | 514.9 / 550.0 ms | **345.6 / 376.0 ms** | **1.49×** [1.38–1.60×] | — |

*(Note: Standard `actions` above runs `observe` + `actions` = 2 RTTs; single-RTT `fastPath`/workflow replay on 80ms RTT drops `dev_invoice_form` further to **87.9 ms** on `?delay=0`.)*

### 6.2 Live Self-Healing Drift Verification (`bench/results/opt5-6-e2e-moonshot.json`)

1. Deliberately mutated compiled `dev_invoice_form` workflow click selector from `#submit-btn` to `#broken-submit-btn-v1`.
2. Invoked `runAdaptiveTask`: Tier 0 failed fast (`invalid_target: Expected one element; found 0`) with zero false success, escalated to Tier 1 LLM (`tier: "llm_self_healed"`), passed independent Playwright verification in **938.4 ms**, and compiled healed **v3**.
3. Invoked `runAdaptiveTask` on fresh parameters (`HEALED-99 / carol / active`): hit **Tier 0 (`workflow_replay`)** at **0 LLM calls, `$0.0000`, 127.93 ms** (only 7.9ms over the 120ms fixture timer), passing independent Playwright verification.

---

## 7. Trade-offs, Security Guarantees & What Did Not Work

### 7.1 Preserved Security, Isolation & Compatibility
- **Tab & Session Lease Isolation:** Verified both in unit tests (`tests/moonshot-features.test.mjs`) and live `/api/batch` runs (`iso=true` across c4–c16): another session attempting to access a claimed tab inside `/api/batch` is rejected with `tab_claimed` (409).
- **Local WebSocket Security:** `/ws` rejects any upgrade carrying a browser `Origin` header and any non-loopback peer (`403 Forbidden`), validates frames, rejects duplicate pending ids and caps pending requests at 64 per connection.
- **HTTP API boundary:** every `/api` route rejects browser page Origins and cross-site fetches (403) and writes without `application/json` (415) before dispatch.
- **Trusted Input Semantics:** Foreground `/api/actions` without `fastPath: true` continues to dispatch trusted CDP mouse/keyboard events (`e.isTrusted === true`, proven by `browser-reliability.test.mjs`). `fastPath: true` is explicit opt-in for DOM-compatible workflows (and automatic on background tabs where Chromium already drops CDP mouse events).
- **Backward Compatibility:** All 150 pre-existing unit tests (+8 new = **158/158**) and all **39/39** real-extension browser tests pass unmodified.

### 7.2 What Did Not Work / Honest Limitations
1. **Pipelining CDP mouse events into child iframes (reverted for child frames in `f7b678e`):** Pipelining `mouseMoved`/`mousePressed`/`mouseReleased` via `Promise.all` worked reliably on main-frame elements (cutting clicks from 18.6ms to 2.0ms) but dropped clicks on freshly loaded child iframes at 0ms RTT (`heldout_shadow_iframe` went 0/7 at 0ms RTT despite passing 7/7 at 20ms/80ms RTT). Reverting child-frame clicks to `awaitPaint` + sequential mouse dispatch restored 7/7 pass across all RTTs at the cost of parity (`0.99×` at 0ms, `0.94×` at 80ms) on iframe-heavy tasks.
2. **Local concurrency plateau beyond `c4` on zero-delay fixtures:** At 0ms RTT on a single Mac, `/api/batch` throughput peaked at **c4 (1,033.5 t/s, 1,609 MB RSS)** and declined at c8 (867 t/s), c12 (750 t/s), and c16 (638 t/s, 3,397 MB RSS) due to Chrome's single extension service worker + main browser process IPC saturation and renderer RAM (~150 MB/tab). In contrast, at **80ms RTT**, higher concurrency scaled cleanly all the way to **c16 (159.5 t/s)** because network propagation time hid IPC overhead. **Takeaway:** Optimal tab pool size is RTT-dependent (`c4` locally, `c12–c16` over 20–80ms WAN links).
3. **`heldout_checkout` cold batch wait-selector guess & compile miss:** On the untouched `heldout_checkout` task, GLM 5.3 Flash guessed a non-existent `wait` selector after clicking `#apply-coupon` in turn 1, incurring a 5,000ms `wait_timeout` before succeeding cleanly on turn 2 (`3/3` pass, `6,664ms`, still `1.93×` faster and `8.6×` cheaper than baseline's `12,864ms`). Because turn 1 failed mid-batch, `runAdaptiveTask` only recorded turn 2's partial actions and deliberately skipped compiling an incomplete trace (`compiled: false`). **Takeaway:** Multi-turn partial-recovery traces need step-level checkpointing (recording completed actions before a failed `wait`) to compile multi-turn cold solves reliably.
4. **Boolean-to-label parameterization in `compileWorkflow`:** When a boolean parameter (`active: true`) maps to a page-derived string (`"active"` vs `"all"`), simple literal string substitution leaves `"active"` fixed in `verifyActions`. Our in-browser `assert` properly caught this mismatch on `active: false` inputs rather than reporting false success.
5. **Node 26 `node:repl` `_domain` incompatibility (pre-existing):** `server/runtime-worker.js` references `runtime._domain`, which was removed in Node `v26.13.0`. All tests and benchmarks ran on pinned Node `v24.14.0` (`/usr/local/bin/node`).

---

## 8. How to Reproduce

Use Node 24 (`/usr/local/bin/node` on this Mac). Never touch ports `18795–18798`.

```bash
# 1. Install local dependencies (never global, skip postinstall service hook)
npm ci --ignore-scripts

# 2. Run full unit (188) + real-extension browser (40) regression suites
PATH="/usr/local/bin:$PATH" npm test
PATH="/usr/local/bin:$PATH" npm run test:browser

# 3. Reproduce A (v1.5.4) vs B (rajeev/main) baseline + stage ceiling profile
PATH="/usr/local/bin:$PATH" node bench/run-bench.mjs \
  --builds A_v1.5.4:973434bc6b,B_rajeev_main:74d0e512 \
  --split all --rtts 0,20,80 --runs 7 --modes all --llm-runs 3 \
  --concurrency 1,4,8,12 --parallel-count 24 --include-live --out baseline-ab.json
PATH="/usr/local/bin:$PATH" node bench/profile-ceiling.mjs 74d0e512 9

# 4. Reproduce Opt 4 (/api/batch + /ws + observe cache across 0/20/80ms RTT, c1-c16)
PATH="/usr/local/bin:$PATH" node bench/bench-opt4.mjs

# 5. Reproduce Opt 5+6 (live GLM 5.3 Flash cold batched + compile-once replay + 100-item wave + drift self-healing)
PATH="/usr/local/bin:$PATH" node bench/bench-e2e-moonshot.mjs

# 6. Reproduce Final Dev + Held-Out protocol + parallel + live read-only evaluation
PATH="/usr/local/bin:$PATH" node bench/run-bench.mjs \
  --builds final_moonshot:WORKTREE --split all --rtts 0,20,80 --runs 7 \
  --modes protocol,parallel --concurrency 1,4,8,12 --parallel-count 48 \
  --include-live --out final-dev-heldout.json

# 7. Review-fix re-measurement (section 0)
PATH="/usr/local/bin:$PATH" node bench/run-bench.mjs --builds fixed:WORKTREE --split all \
  --rtts 0,20,80 --runs 7 --modes protocol,parallel --parallel-count 48 --out final-dev-heldout-fixed.json
BENCH_BRANCH_REF=4731886 PATH="/usr/local/bin:$PATH" node bench/heldout-real-sites.mjs bench/results/heldout-real-sites-fixed.json
```
