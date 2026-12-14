# Browser Relay moonshot independent review

**Verdict — not yet.** Six blockers remain, including two that affect the default path. Against deployed source `74d0e512`, `da22563` made uncached observe and read faster on all four public sites. Each configuration passed 57 of 64 attempts (89.1%). Turning off `fastPath` leaves background compound execution and the new transport behavior active.

## Findings

| Severity | Location | Evidence and impact |
|---|---|---|
| Blocker | [server/relay-server.js:1168](../../server/relay-server.js#L1168), [server/relay-server.js:1205](../../server/relay-server.js#L1205) | The new HTTP batch route dispatches requests without checking browser Origin or enforcing JSON media type. CORS can hide a response from a page while the relay still executes the actions. This extends a pre-existing HTTP boundary weakness to multi-operation requests. Reject untrusted browser requests before dispatch and apply the same policy to all automation writes. |
| Blocker | [extension/automation.js:2213](../../extension/automation.js#L2213), [extension/automation.js:2285](../../extension/automation.js#L2285), [extension/automation.js:2393](../../extension/automation.js#L2393), [extension/automation.js:2408](../../extension/automation.js#L2408) | One page-side program carries on through its wait and subsequent actions after the extension rejects its CDP promise on task cancellation or timeout. The queue can release the tab while the old program can still dispatch input. Hidden tabs enter this path by default. Keep action boundaries cancellable and hold the tab until the old program can no longer act. |
| Blocker | [extension/protocol.js:2](../../extension/protocol.js#L2), [server/relay-server.js:1214](../../server/relay-server.js#L1214), [server/relay-server.js:1324](../../server/relay-server.js#L1324), [server/sdk.js:160](../../server/sdk.js#L160) | Batch requests have no transport-level cancellation mapping to their child jobs. The WS SDK also drops its local waiter on timeout or abort while the socket stays open and the server keeps executing. An already aborted signal reaches cleanup before `timer` is initialized. Track child jobs and forward cancellation on abort, timeout and disconnect. Preserve partial progress so callers can avoid repeating actions. |
| Blocker | [extension/automation.js:2357](../../extension/automation.js#L2357), [server/adaptive-agent.js:192](../../server/adaptive-agent.js#L192), [server/workflow.js:168](../../server/workflow.js#L168) | Verification can report success without verifying the outcome. Compound expression assertions treat unresolved promises as truthy. The planner accepts an empty `done` turn and skips even supplied verification, and replay marks a response successful unless it explicitly says `ok:false`. Require a completed task and confirmed, typed outcomes before reporting verified completion. |
| Blocker | [server/workflow.js:68](../../server/workflow.js#L68), [server/workflow.js:155](../../server/workflow.js#L155), [server/workflow.js:221](../../server/workflow.js#L221) | `urlPattern` is stored and ignored on both replay paths. A reused workflow ID can act on any supplied tab where the selectors happen to match, including a different site or account. Check the intended origin and page preconditions before any mutating step, and apply those checks to every batch item. |
| Blocker | [server/adaptive-agent.js:101](../../server/adaptive-agent.js#L101), [server/adaptive-agent.js:214](../../server/adaptive-agent.js#L214), [server/adaptive-agent.js:238](../../server/adaptive-agent.js#L238), [server/adaptive-agent.js:251](../../server/adaptive-agent.js#L251) | Drift fallback can continue after a partially applied replay, including after a write followed by a failed assertion. It discards the completed prefix, so a retry can duplicate a write and a healed template can depend on effects absent from a fresh page. The compile gate checks only the surviving actions and their refs. Require a safe checkpoint or idempotency before continuing, and compile only from a complete verified trace. |
| Should-fix | [server/relay-server.js:22](../../server/relay-server.js#L22), [server/relay-server.js:1286](../../server/relay-server.js#L1286), [server/relay-server.js:1370](../../server/relay-server.js#L1370) | `/ws` defaults to a loopback listener and rejects browser Origins. Its upgrade does not independently enforce loopback, and any reachable originless client can use the route without authentication when the bind host is widened. Keep the new endpoint loopback-only or authenticate it. Existing leases distinguish session labels for cooperating callers. They do not authenticate a process or prevent it using a known session label. |
| Should-fix | [server/relay-server.js:1291](../../server/relay-server.js#L1291), [server/relay-server.js:1306](../../server/relay-server.js#L1306), [extension/automation.js:2120](../../extension/automation.js#L2120), [extension/tasks.js:62](../../extension/tasks.js#L62) | HTTP batches have a 512 KiB body cap, WS frames a 4 MiB cap, batches 64 children and the executor 100 queued/running jobs. WS lacks a per-connection pending RPC cap and accepts duplicate IDs that overwrite cancellation entries. Field coercion also runs before the exception handler. Validate envelopes before dispatch, reject duplicate IDs, and cap pending requests consistently. |
| Should-fix | [extension/automation.js:123](../../extension/automation.js#L123), [extension/automation.js:1348](../../extension/automation.js#L1348), [extension/automation.js:1825](../../extension/automation.js#L1825), [extension/automation.js:2315](../../extension/automation.js#L2315) | Fused selector and ref paths retain visibility, enabled and hit-test checks. Main-frame mouse/key pipelining nevertheless dispatches later input before the earlier command's result is known. The compound path also uses synthetic click and keyboard events. A handler can ignore them and a synthetic Enter does not perform native implicit form submission, while Relay reports success. Preserve tracked dispatch for ordered input and gate synthetic actions on explicit compatibility. |
| Should-fix | [extension/automation.js:985](../../extension/automation.js#L985), [extension/automation.js:1011](../../extension/automation.js#L1011), [extension/automation.js:2275](../../extension/automation.js#L2275) | The observer is installed on the main document. Shadow-tree and geometry-only changes depend on the interval fallback. Both CSS wait implementations rescan the entire document and its open shadow roots after each observed mutation delivery, in addition to interval scans. Busy pages can make a pending wait perform substantially more work than the prior polling. Coalesce scans and observe relevant shadow roots directly. |
| Should-fix | [extension/automation.js:614](../../extension/automation.js#L614), [extension/automation.js:634](../../extension/automation.js#L634), [extension/automation.js:1798](../../extension/automation.js#L1798) | Child-frame mouse clicks retain sequential dispatch and a paint wait, and existing same- and cross-origin tests passed. Nested frame scope linking runs concurrently, so a grandchild can copy its parent's ancestry before the parent acquires the outer scope. Fetch owner nodes in parallel, then link ancestry in parent-first order. |
| Should-fix | [extension/automation.js:688](../../extension/automation.js#L688), [extension/automation.js:721](../../extension/automation.js#L721), [extension/automation.js:833](../../extension/automation.js#L833), [extension/automation.js:2436](../../extension/automation.js#L2436) | TTL hits can return stale state after DOM changes, evaluation or a partially failed action. Cache lookup also ignores `includeNodes`, a cached cursor can outlive its saved continuation, and the ETag covers URL and text only, so it misses viewport/metadata changes. Keep the uncached default and define cache validity against the requested representation and a live generation. |
| Should-fix | [server/adaptive-agent.js:55](../../server/adaptive-agent.js#L55), [server/adaptive-agent.js:135](../../server/adaptive-agent.js#L135), [server/adaptive-agent.js:163](../../server/adaptive-agent.js#L163), [bench/lib/llm.mjs:12](../../bench/lib/llm.mjs#L12) | Adaptive mode sends current AX content, selectors, link data and statuses to the supplied model callback, and accepts model-generated expression assertions as executable JavaScript. Limit model-facing data and use a declarative action/verification allowlist. The benchmark client can read a key from the environment or Keychain and place it in an Authorization header. The protocol-only review never imports it or accesses that key. |
| Should-fix | [server/workflow.js:37](../../server/workflow.js#L37), [server/workflow.js:55](../../server/workflow.js#L55), [server/workflow.js:90](../../server/workflow.js#L90) | Parameterization rewrites every string, including selectors and assertion expressions, and binds booleans to the first sample parameter with the same value. Two equal sample parameters can silently collapse into a single binding. Bind explicitly to typed fields and escape for each destination context. |
| Should-fix | [server/sdk.js:384](../../server/sdk.js#L384), [extension/automation.js:1949](../../extension/automation.js#L1949), [extension/protocol.js:1](../../extension/protocol.js#L1) | SDK batch sets the session in each child body while GET children read it from the query. A GET child can lose the caller's lease context and fail on its own tab. Existing CLI/MCP routes and schemas are unchanged. With protocol version still 2, clients of the new methods also need explicit endpoint/feature checks during a mixed daemon/extension rollout. |
| Nit | [server/relay-server.js:677](../../server/relay-server.js#L677), [server/relay-server.js:1312](../../server/relay-server.js#L1312) | WS duplicates the tab-list handler and drops its extension upgrade error. Use the same response logic for both transports. |

The local fixture smoke used normal WS debug, capability and batch observation calls. The owner could read its fixture and a different session received `tab_claimed`. The static findings above are separate from that smoke and from the live-site measurements.

## Held-out real-site results

Each cell shows **passed / attempted · p50 / p95 ms**. Latency percentiles use successful attempts. Observe, read and scroll each have five measurements on the same already loaded homepage. Click is one observed public content link per site and mode, so its two percentiles are the same single sample. Click timing includes the destination navigation. Scroll timing covers the Relay call. An independent browser check verified movement afterward. Both branch modes use the same HTTP SDK as the deployed baseline. Fast mode supplies `fastPath:true` to the action calls. In this workload only the eligible wait + click group takes the compound path.

| Site | Task | Deployed source | Branch, fastPath off | Branch, fastPath on |
|---|---|---:|---:|---:|
| rajeevg.com | Observe | 5/5 · 41.74 / 145.22 | 5/5 · 9.53 / 55.06 | 5/5 · 10.73 / 21.48 |
| rajeevg.com | Read | 5/5 · 36.15 / 44.24 | 5/5 · 8.95 / 9.73 | 5/5 · 9.22 / 9.57 |
| rajeevg.com | Scroll | 5/5 · 64.88 / 67.54 | 5/5 · 65.36 / 66.32 | 5/5 · 64.86 / 65.41 |
| rajeevg.com | Click to navigate (/blog) | 1/1 · 226.96 / 226.96 | 1/1 · 126.95 / 126.95 | 1/1 · 198.59 / 198.59 |
| paidmediadecoded.com | Observe | 5/5 · 74.90 / 87.40 | 5/5 · 40.03 / 47.95 | 5/5 · 36.59 / 53.52 |
| paidmediadecoded.com | Read | 5/5 · 84.48 / 87.92 | 5/5 · 40.41 / 43.53 | 5/5 · 44.06 / 45.33 |
| paidmediadecoded.com | Scroll | 5/5 · 64.84 / 159.12 | 5/5 · 65.02 / 78.61 | 5/5 · 64.37 / 67.71 |
| paidmediadecoded.com | Click to navigate (/learn/where-your-ad-money-goes) | 1/1 · 313.50 / 313.50 | 1/1 · 226.96 / 226.96 | 1/1 · 274.09 / 274.09 |
| thetradehero.com | Observe | 5/5 · 49.37 / 188.35 | 5/5 · 29.91 / 36.00 | 5/5 · 29.72 / 38.79 |
| thetradehero.com | Read | 5/5 · 48.73 / 64.43 | 5/5 · 25.66 / 26.49 | 5/5 · 26.90 / 28.36 |
| thetradehero.com | Scroll | 5/5 · 65.31 / 66.74 | 5/5 · 64.04 / 68.52 | 5/5 · 64.77 / 67.04 |
| thetradehero.com | Click to navigate | 0/1 · — | 0/1 · — | 0/1 · — |
| singulyr.com | Observe | 5/5 · 38.40 / 38.93 | 5/5 · 8.48 / 14.47 | 5/5 · 7.82 / 11.72 |
| singulyr.com | Read | 5/5 · 32.91 / 36.37 | 5/5 · 5.19 / 5.52 | 5/5 · 4.93 / 6.82 |
| singulyr.com | Scroll | 0/5 · — | 0/5 · — | 0/5 · — |
| singulyr.com | Click to navigate | 0/1 · — | 0/1 · — | 0/1 · — |

TradeHero and Singulyr exposed no unique visible link that met the holdout's public-content rule. No click was dispatched on those sites. Singulyr failed the independent vertical scroll check in all three configurations. The completed run fetched each listed document three times across both builds. An earlier run stopped during route cleanup after the first two baseline sites, adding one visit each to those homepages and their two destinations. The completed run aborted 10 analytics requests and 95 other disallowed requests, recorded 15 fetch or interception errors, and reached no document request cap. The routing guard blocked non-GET page traffic, third-party hosts, WebSockets, service workers and API traffic. The four sites were tested anonymously. No model calls were made.

With `fastPath` off, the branch improved median uncached observe latency by 1.65–4.53× and read latency by 1.90–6.34×. Median scroll latency stayed around 64–65 ms on the three scrolling sites. Fast clicks were slower than default branch clicks in both single samples. The tests independently verify the plain HTTP observation speedup and existing browser regression counts. They provide no measurement of the report's model throughput, cost, workflow replay or simulated RTT claims. The report's ordinary actions, bundled actions and model-driven baseline have different work and denominators, so the headline multipliers do not describe the improvement a normal Relay client should expect.

## Commands and evidence

Run `bench/heldout-real-sites.mjs` to regenerate the holdout results.

```sh
git diff 74d0e512..da22563 -- . ':!bench/results'
/usr/local/bin/node bench/heldout-real-sites.mjs
BROWSER_RELAY_E2E=0 /usr/local/bin/node --test
/usr/local/bin/node scripts/run-browser-tests.mjs
/usr/local/bin/node --test tests/moonshot-features.test.mjs tests/workflow.test.mjs tests/adaptive-agent.test.mjs
```

Node v24.14.0 and Playwright Chromium 153.0.8010.12 via the existing isolated harness. The full unit invocation had 174 passes, zero failures and nine skips. The real-extension browser suite had 39 passes and zero failures. The focused feature tests had eight passes and use a stub for the planner. Both builds were materialized from the pinned git trees. Raw attempts and request counts are in [heldout-real-sites.json](../../bench/results/heldout-real-sites.json).

## Re-review

**Verdict — not yet.** Reviewed `af76bff..d2f38f2`. Four of the original blocker areas still have release-blocking gaps. In particular, batch cancellation can cross session boundaries even with `fastPath` and workflow replay off.

| Original blocker | Re-review and parent evidence |
|---|---|
| 1. Browser Origin and JSON gates | **Closed for ordinary web pages.** At `d2f38f2`, the HTTP regression rejected the tested browser Origins and non-JSON writes before any fake-executor dispatch. The source at `8c081ea^` proceeds from CORS handling to body parsing and dispatch without those checks. Parent security behavior was reviewed from source only. The extension-origin rule still trusts any extension Origin while the runtime ID is unknown, then waits for an executor without rechecking. Pin the request to the executor after reconnect too. [server/relay-server.js:1157](../../server/relay-server.js#L1157), [server/relay-server.js:1240](../../server/relay-server.js#L1240) |
| 2. Compound cancellation | **Closed for the delayed-action regression.** Both cancellation tests failed on `bdd6836^`, and isolated Chromium recorded one late click on the parent and zero at the reviewed head. The follow-up stores the flag in a closure, but still installs a new permanent property in the page's main world for every batch. Long-lived tabs retain those closures until navigation. The current browser test covers timeout and orderly continuation, and does not establish isolation from page-modified JavaScript built-ins. [extension/automation.js:2312](../../extension/automation.js#L2312), [extension/automation.js:2513](../../extension/automation.js#L2513) |
| 3. Batch and WS cancellation | **Blocker.** Both parent tests failed on `575de6c^` and passed at head. The new batch path accepts caller-supplied child task IDs and cancels them through the internal queue. The queue aborts an existing job without checking its session. Standalone task cancellation has an ownership check that batch-child cancellation skips. Separately, WS work can dispatch after the socket closes during `ensureExtension()`, before the request reaches the in-flight map. Bind cancellation to server-owned child jobs, enforce session ownership, and reject dispatch on a socket that closed while waiting for the executor. [extension/automation.js:218](../../extension/automation.js#L218), [extension/automation.js:2208](../../extension/automation.js#L2208), [extension/tasks.js:137](../../extension/tasks.js#L137), [server/relay-server.js:1383](../../server/relay-server.js#L1383) |
| 4. False verification | **Blocker.** Both tests failed on `73f2ad3^` and passed at head. Boolean assertions and the planner's empty completion case are fixed. Direct replay still returns `ok:true` and counts a success when a required verification is unconfirmed. Batch replay does the same and reports `fallbackRequired:false`. A transport stub returning a completed wait with no assertion confirmed `ok:true, verified:false`. Verification counts any assertion in the task, so it should also check the result slots corresponding to the required assertions. [server/workflow.js:136](../../server/workflow.js#L136), [server/workflow.js:209](../../server/workflow.js#L209), [server/workflow.js:305](../../server/workflow.js#L305) |
| 5. Workflow URL preconditions | **Blocker.** The parent test failed on `a203148^` because URL binding was optional. At head, the matching daemon/executor fixtures reject a wrong-page compiled workflow and allow the matching batch item. Direct `register()` still accepts an unbound template, and replay silently omits `expectUrl` for it. The updated daemon also accepts older protocol-2 executors that ignore `expectUrl`. A transport stub confirmed that a directly registered unbound workflow sends no precondition. Validate registration and require explicit executor support before replay. [server/workflow.js:151](../../server/workflow.js#L151), [server/workflow.js:202](../../server/workflow.js#L202), [server/relay-server.js:1240](../../server/relay-server.js#L1240) |
| 6. Fallback after partial writes | **Blocker.** The two tests failed on `1a54fe5^` and `a2a551c^` respectively and passed at head. The mutation estimator still treats `assertion_failed` as proof that the interrupted action did nothing, even when the failing expression already ran JavaScript. The current regression explicitly expects an interrupted expression assertion to be excluded from the count. On compound timeout the executor can also report zero completed actions even when earlier operations ran, because results are copied only when the page program returns. In both cases fallback can repeat a write. Treat uncertain progress as possibly mutated and halt automatic fallback. [server/workflow.js:112](../../server/workflow.js#L112), [server/adaptive-agent.js:136](../../server/adaptive-agent.js#L136), [extension/automation.js:2527](../../extension/automation.js#L2527), [extension/automation.js:2560](../../extension/automation.js#L2560) |

The opted-in observe cache now respects `includeNodes`, drops invalid continuations, and invalidates after evaluation and failed actions. It can still return old data within the requested TTL after page-side changes. The narrower WS peer policy, envelope validation and pending cap passed their isolated tests. GET batch children now receive the session in the query. The observe-cache and GET-session tests also failed on `5391d98^` and `4731886^` respectively. One additional batch concern is that malformed child handling can exit before finalizing the outer batch, leaving a running entry at the front of the pruning queue. [extension/automation.js:2184](../../extension/automation.js#L2184), [extension/automation.js:2197](../../extension/automation.js#L2197)

Two known open items matter for rollout. Switching off `fastPath` still allows synthetic compound execution on hidden tabs and input pipelining on visible tabs. Keep synthetic execution explicitly opt-in before claiming legacy action semantics. Mixed-version checks are release-critical for the new URL precondition, as described above. Adaptive planner expression execution and model-facing data are release concerns for any deployment that enables the adaptive planner. CSS wait rescans, nested-frame scope ordering, typed parameter binding and the duplicate WS tab list remain follow-ups. The stricter assertion errors can also echo the returned value into task errors and the adaptive planner's next message. Return the type or a generic assertion failure instead. [extension/automation.js:1437](../../extension/automation.js#L1437), [extension/automation.js:2310](../../extension/automation.js#L2310), [server/adaptive-agent.js:253](../../server/adaptive-agent.js#L253)

### Verification and test counts

| Node 24 command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `/usr/local/bin/node --test` | 172 | 0 | 12 |
| `BROWSER_RELAY_E2E=0 /usr/local/bin/node --test` | 188 | 0 | 10 |
| `/usr/local/bin/node scripts/run-browser-tests.mjs` | 40 | 0 | 0 |

Both reported counts are reproducible. The environment string `0` is truthy in the parity and review suites, so those two browser suites run and add 16 passes. The standard Node 24 run skips eight gated browser tests and four platform-specific tests on macOS. An initial invocation of npm by absolute path still resolved its lifecycle `node` to Node 26 on `PATH` and returned eight runtime-related failures. The pinned Node 24 commands above produced the reported results.

For parent checks, I copied the reviewed regression files into temporary archives of the named parent commits and ran `/usr/local/bin/node --test --test-name-pattern='<blocker label>' tests/moonshot-blockers.test.mjs`. The parent browser check used `BROWSER_RELAY_E2E=1 /usr/local/bin/node --test tests/browser-blockers.test.mjs` at `bdd6836^`. This review used local fixtures and stubs for model responses. The prior public-site samples were left as recorded in the original review.

## Third review

**Default path — not yet. Opt-in features — keep off.** Reviewed `4df5e82..346bdf5` and compared the default executor with deployed source `74d0e512`. The opt-in switches work. A default role/name locator still loses scope across nested frames and can silently choose one of two matching controls. That changes which control an existing client can act on.

### Default path

**Blocker — a scoped locator can select the wrong control.** On a deterministic CDP fixture, a top-level region contained a button and a nested iframe with another identically named button. The grandchild frame's owner lookup completed before its parent frame's lookup. With no opt-ins, `74d0e512` returned `ambiguous_target` without resolving an element. `346bdf5` reported a successful wait and resolved the outer button. The parallel joins let a grandchild copy the parent's ancestry before it contains the outer scope, and a later join never repairs the grandchild. The same resolver supplies click targets. Keep the lookups parallel if desired, then join scopes in parent-first order. This proof used a simulated CDP completion order and did not dispatch a click. [extension/automation.js:641](../../extension/automation.js#L641), [extension/automation.js:660](../../extension/automation.js#L660), [extension/automation.js:1090](../../extension/automation.js#L1090)

The default regression tests confirm that the daemon refuses `/api/batch` and `/ws`, workflow and adaptive helpers require opt-in, compound execution stays off on hidden tabs, and keyboard events dispatch sequentially. All four tests failed on `a815d3b^` and passed on `346bdf5`. The current extension also refuses remote batch requests. Source review confirmed the sequential default mouse path and the separate child-frame paint wait after `870deca`. Existing CLI and MCP callers still send JSON. Legacy POST callers without a JSON content type now get 415. Browser-origin requests are checked against the connected executor after hello. The check still precedes the asynchronous body read, so the daemon should recheck executor identity immediately before dispatch. I reviewed that Origin change on the parent from source. [tests/moonshot-defaults.test.mjs:31](../../tests/moonshot-defaults.test.mjs#L31), [extension/automation.js:1846](../../extension/automation.js#L1846), [server/relay-server.js:1265](../../server/relay-server.js#L1265)

### Opt-in fixes and remaining gaps

| Area | Result at `346bdf5` and parent evidence |
|---|---|
| Batch and WS cancellation | Server-generated child IDs, queue ownership checks, child-level validation failures and the post-hello socket check close the reviewed cancellation paths. The current defensive regressions passed. On `c846df9^` the WS test failed at the still-connected request's positive assertion, so it proves the hello regression and does not independently isolate the closed-peer assertion on that parent. I checked parent session ownership from source. [extension/automation.js:2208](../../extension/automation.js#L2208), [extension/tasks.js:163](../../extension/tasks.js#L163), [server/relay-server.js:1424](../../server/relay-server.js#L1424) |
| Required verification | Direct and batch replay reject a missing required assertion result even if an earlier assertion passed. That test failed on `f03afc2^` and passed at head. [server/workflow.js:140](../../server/workflow.js#L140), [server/workflow.js:265](../../server/workflow.js#L265) |
| URL binding | Registration requires a valid pattern. The SDK and daemon require executor support before sending an `expectUrl` action. The combined test failed on `46a9679^` at the unbound-registration assertion. At head it also passed the older-executor checks. [server/workflow.js:180](../../server/workflow.js#L180), [server/workflow.js:198](../../server/workflow.js#L198), [server/relay-server.js:1361](../../server/relay-server.js#L1361) |
| Uncertain progress | Compound aborts report unknown progress, failed expression assertions count as possible writes, and non-idempotent replay stops. The combined test failed on `cd5a459^` at the mutation count. The assertion-error value redaction test also failed on that parent. Both pass at head. The separate cold adaptive planner still continues after a partly applied batch and can repeat writes. The regression test explicitly permits that continuation and checks only that its incomplete trace is excluded from compilation. [extension/automation.js:2568](../../extension/automation.js#L2568), [server/workflow.js:128](../../server/workflow.js#L128), [server/adaptive-agent.js:253](../../server/adaptive-agent.js#L253), [tests/moonshot-blockers.test.mjs:298](../../tests/moonshot-blockers.test.mjs#L298) |

Keep `fastPath` off for general use. Synthetic clicks and key events still differ from trusted input, and the page retains a permanent callback for each compound run until navigation. Keep adaptive planning off until it stops on uncertain writes and limits the page data and executable expressions sent through the planner. These opt-in concerns are independent of the default frame-scope blocker. [extension/automation.js:2355](../../extension/automation.js#L2355), [extension/automation.js:2497](../../extension/automation.js#L2497), [server/adaptive-agent.js:172](../../server/adaptive-agent.js#L172)

### Default public-site holdout

Each cell is **passed / attempted · p50 / p95 ms**. This run used uncached plain HTTP calls with both builds at default settings. Click rows contain one sample each and include navigation.

| Site | Task | Deployed source | Candidate defaults |
|---|---|---:|---:|
| rajeevg.com | Observe | 5/5 · 47.95 / 87.55 | 5/5 · 13.01 / 22.90 |
| rajeevg.com | Read | 5/5 · 34.74 / 48.68 | 5/5 · 10.34 / 12.13 |
| rajeevg.com | Scroll | 5/5 · 62.82 / 66.65 | 5/5 · 65.27 / 66.02 |
| rajeevg.com | Click to navigate | 1/1 · 289.78 / 289.78 | 1/1 · 140.34 / 140.34 |
| paidmediadecoded.com | Observe | 5/5 · 86.11 / 103.99 | 5/5 · 42.15 / 53.84 |
| paidmediadecoded.com | Read | 5/5 · 82.76 / 85.23 | 5/5 · 43.56 / 53.99 |
| paidmediadecoded.com | Scroll | 5/5 · 64.43 / 67.00 | 5/5 · 65.13 / 65.22 |
| paidmediadecoded.com | Click to navigate | 1/1 · 268.52 / 268.52 | 1/1 · 299.75 / 299.75 |
| thetradehero.com | Observe | 5/5 · 51.64 / 265.48 | 5/5 · 32.03 / 44.81 |
| thetradehero.com | Read | 5/5 · 64.94 / 92.96 | 5/5 · 27.68 / 29.86 |
| thetradehero.com | Scroll | 5/5 · 66.66 / 85.85 | 5/5 · 63.80 / 65.68 |
| thetradehero.com | Click to navigate | 0/1 · — | 0/1 · — |
| singulyr.com | Observe | 5/5 · 34.19 / 57.54 | 5/5 · 6.96 / 12.88 |
| singulyr.com | Read | 5/5 · 33.80 / 35.17 | 5/5 · 5.08 / 6.72 |
| singulyr.com | Scroll | 0/5 · — | 0/5 · — |
| singulyr.com | Click to navigate | 0/1 · — | 0/1 · — |

Both builds passed 57/64 (89.1%). The candidate improved median observe by 1.61–4.91× and read by 1.90–6.65×. TradeHero and Singulyr had no eligible public link. Singulyr failed the vertical movement check on both builds. Each document was fetched twice across both builds. The isolated browser aborted seven analytics requests and 68 other disallowed requests, with eight fetch or interception errors and no document cap reached. No production state changes or model calls were made. [Raw default-path results](../../bench/results/heldout-real-sites-defaults.json)

Node 24 ran 185 tests successfully with 12 skips and no failures. The isolated Chromium suite passed 40/40. Parent checks used temporary git archives and the current regression files filtered by test name. The public run used the existing guard and runner with just the `branch-fast` variant removed in memory.

```sh
/usr/local/bin/node --test
/usr/local/bin/node scripts/run-browser-tests.mjs
BENCH_BRANCH_REF=346bdf5 BROWSER_RELAY_EXPERIMENTAL= /usr/local/bin/node \
  --input-type=module - bench/results/heldout-real-sites-defaults.json \
  < <(sed -e 's|"./lib/|"./bench/lib/|' -e '/name: "branch-fast"/d' bench/heldout-real-sites.mjs)
```

## Fourth check

**Yes — the default path at `4ce784b` is safe to install over `74d0e512`. No remaining blocker in the reviewed range.** Opt-in features stayed off for the holdout and compatibility checks.

- The frame resolver fetches owners concurrently and joins their scopes in depth order. Grandchildren inherit the completed parent scope regardless of response order. The same test failed on `346bdf5`, which accepted an ambiguous choice, and passed on `4ce784b`, which returned `ambiguous_target`. [extension/automation.js:641](../../extension/automation.js#L641), [tests/frame-scope.test.mjs:42](../../tests/frame-scope.test.mjs#L42)
- The daemon compares the executor after reading the body. If it changed, the daemon waits for the current executor and rechecks Origin and protocol before any dispatch. There is no asynchronous gap between that final check and the socket selection. The isolated reconnect regression rejected the request from the prior extension and sent nothing to either executor. [server/relay-server.js:1265](../../server/relay-server.js#L1265), [tests/moonshot-blockers.test.mjs:626](../../tests/moonshot-blockers.test.mjs#L626)
- The deployed CLI's `read` and MCP's `browser_observe` both returned invoice fixture content through the candidate daemon and extension using their normal JSON transport. Node 24 passed 187 tests with 12 skips and no failures. Isolated Chromium passed 40/40. The live installation was outside this check.

### Default-only public holdout

Both builds passed **57/64**. Median observe was **1.69–4.73× faster** and read was **1.86–6.49× faster**. TradeHero and Singulyr had no eligible navigation link, and the Singulyr scroll check failed in both builds. This run fetched each document twice across both builds and blocked seven analytics requests and 59 other disallowed requests. It recorded seven fetch or interception errors. All observations were uncached.

Each cell is **passed/attempted · p50/p95 ms**. Navigation timings each come from one sample.

| Site | Task | Deployed source | Candidate defaults |
|---|---|---:|---:|
| rajeevg.com | Observe | 5/5 · 48.33 / 60.63 | 5/5 · 10.22 / 23.14 |
| rajeevg.com | Read | 5/5 · 36.11 / 50.25 | 5/5 · 10.02 / 10.71 |
| rajeevg.com | Scroll | 5/5 · 64.82 / 68.17 | 5/5 · 64.65 / 66.03 |
| rajeevg.com | Click to navigate | 1/1 · 202.65 / 202.65 | 1/1 · 164.25 / 164.25 |
| paidmediadecoded.com | Observe | 5/5 · 78.71 / 98.56 | 5/5 · 46.70 / 64.07 |
| paidmediadecoded.com | Read | 5/5 · 82.80 / 86.16 | 5/5 · 44.61 / 45.89 |
| paidmediadecoded.com | Scroll | 5/5 · 64.16 / 68.61 | 5/5 · 64.73 / 65.64 |
| paidmediadecoded.com | Click to navigate | 1/1 · 236.11 / 236.11 | 1/1 · 293.42 / 293.42 |
| thetradehero.com | Observe | 5/5 · 62.14 / 69.62 | 5/5 · 31.21 / 44.08 |
| thetradehero.com | Read | 5/5 · 54.41 / 65.89 | 5/5 · 28.62 / 31.64 |
| thetradehero.com | Scroll | 5/5 · 66.30 / 74.49 | 5/5 · 62.64 / 66.62 |
| thetradehero.com | Click to navigate | 0/1 · — | 0/1 · — |
| singulyr.com | Observe | 5/5 · 35.80 / 40.42 | 5/5 · 9.94 / 13.92 |
| singulyr.com | Read | 5/5 · 33.82 / 36.74 | 5/5 · 5.21 / 5.74 |
| singulyr.com | Scroll | 0/5 · — | 0/5 · — |
| singulyr.com | Click to navigate | 0/1 · — | 0/1 · — |

```sh
/usr/local/bin/node --test
/usr/local/bin/node scripts/run-browser-tests.mjs
BENCH_BRANCH_REF=4ce784b BROWSER_RELAY_EXPERIMENTAL= /usr/local/bin/node \
  --input-type=module - /tmp/relay-fourth-holdout.json \
  < <(sed -e 's|"./lib/|"./bench/lib/|' -e '/name: "branch-fast"/d' bench/heldout-real-sites.mjs)
```
