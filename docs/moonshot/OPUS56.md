# Browser Relay moonshot II: Opus 5.6 against the record book

Author model: claude-opus-5-6. Branch `Rajeev-SG/relay-moonshot-opus56`, started at the live build's source.
Builds compared: **before** 74d0e512 (1.5.4-rg.2), **neon** da22563 (Gemini Neon's final), **live** 31569c3 (1.5.4-rg.5), **mine** (this branch, product code at cb7554b).

An independent review of the first version (28adcb0) confirmed its speed and asked for five fixes. I reproduced all five findings and dispute none. The fixes are in, and every table below was measured again after them.

## Result

**Yes, it still beats both, but by about 1.1x on whole tasks, not 10x.** On nine unseen tasks, frozen before any work started, it is 1.11x faster than live and 1.13x faster than Neon at 0 ms (geometric mean over the eight tasks that all three finish). It passes all nine; live and Neon each fail one. The first version measured 1.31x and 1.36x: most of that gain came from two shortcuts the review showed to be unsafe.

- **The median everyday operation is 1.1x faster than live.** 21 of 49 operations are clearly faster, 26 show no real change, 2 measured slower in one launch and were level when rechecked over five. The first version's median was 1.04x. None of the fixes makes anything faster, so I read the difference as noise between launches.
- The average over the 49 operations is 1.38x live and 1.44x Neon (geometric mean of medians; 1.46x and 1.56x before the fixes). It overstates everyday gain: a few large wins carry it. Without the three "how soon is it noticed" rows it is 1.28x.
- What you will notice: `click` 14.8 -> 2.4 ms, a waited-for element noticed after 1.8 ms instead of 49, screenshots 1.2x to 2x faster, CLI commands 1.3x to 1.8x.
- What you will not: reading, observing and ordinary page actions are the same, and `navigate` is back to live's speed.
- **One open question:** Chromium crashed three times in 20,262 rapid test navigations with this work and never in 26,806 on live. See "Open" below.
- The rest of the time is mostly Chromium itself: drawing frames, compressing pictures, building its accessibility tree. That is why 10x is not available on this path. Only one operation clears it.

## Held-out set (frozen in f8b1d2a before any optimisation, not tuned on)

p50 / p95 in ms. @20 and @80 add that much delay between the daemon and the extension, as in earlier rounds. In a normal install that link is local, so @0 is the honest everyday number. Brackets are 95% bootstrap intervals for the ratio of medians. Above 1x means mine is faster.

| Operation | n | before | neon | live | mine | vs live | vs neon |
|---|---|---|---|---|---|---|---|
| `v2_frames_approval` @0 ms | 15 | 171.41 / 171.41 (1/15) | 348.83 / 371.44 | 345.59 / 367.93 | 284.34 / 291.24 | 1.22x [1.2–1.24] | 1.23x [1.2–1.25] |
| `v2_shadow_settings` @0 ms | 15 | 198.05 / 212.62 | 58.84 / 63.17 | 58.12 / 64.39 | 59.63 / 66.55 | 0.97x [0.92–1.06] | 0.99x [0.94–1.03] |
| `v2_large_catalog` @0 ms | 15 | 4942.4 / 5124.9 | 4028.25 / 4184.03 | 3996.26 / 4293.97 | 2999.16 / 3307.83 | 1.33x [1.26–1.36] | 1.34x [1.28–1.37] |
| `v2_background_inbox` @0 ms | 15 | 2742.59 / 2865.84 | 106.42 / 120.93 | 107.09 / 113.88 | 112.15 / 120.75 | 0.95x [0.93–1.04] | 0.95x [0.92–1.05] |
| `v2_background_article` @0 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 1.58 / 2.3 | - | - |
| `v2_direct_ticket` @0 ms | 15 | 849.06 / 885.12 | 874.6 / 898.21 | 858.63 / 884.31 | 759.95 / 786.33 | 1.13x [1.1–1.16] | 1.15x [1.11–1.17] |
| `v2_feed_scroll` @0 ms | 15 | 361.6 / 364.21 | 204.48 / 212.25 | 153.24 / 165.95 | 146.35 / 161.73 | 1.05x [0.96–1.06] | 1.4x [1.28–1.41] |
| `v2_page_wizard` @0 ms | 15 | 444.29 / 467.54 | 238.82 / 249.23 | 263.16 / 269.29 | 255.86 / 267.55 | 1.03x [1.01–1.04] | 0.93x [0.9–0.95] |
| `v2_visual_chart` @0 ms | 15 | 151.93 / 163.41 | 102.24 / 129.54 | 109.36 / 134.11 | 87.81 / 97.71 | 1.25x [1.12–1.34] | 1.16x [1.07–1.37] |
| `v2_frames_approval` @20 ms | 15 | fails (0/15) | 385.75 / 398 | 390.38 / 395.41 | 285.99 / 295.86 | 1.37x [1.33–1.41] | 1.35x [1.31–1.39] |
| `v2_shadow_settings` @20 ms | 15 | 240.22 / 260.93 | 95.25 / 99.08 | 95.51 / 98.67 | 96.31 / 99.57 | 0.99x [0.98–1.02] | 0.99x [0.97–1.04] |
| `v2_large_catalog` @20 ms | 15 | 4951.65 / 5206.62 | 4074.26 / 4291.61 | 4128.98 / 4274.33 | 3083.88 / 3265.09 | 1.34x [1.29–1.37] | 1.32x [1.27–1.37] |
| `v2_background_inbox` @20 ms | 15 | 2591.12 / 2799.9 | 154.48 / 177.21 | 148.79 / 165.52 | 153.01 / 164.39 | 0.97x [0.93–1.03] | 1.01x [0.96–1.05] |
| `v2_background_article` @20 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 23.76 / 25.27 | - | - |
| `v2_direct_ticket` @20 ms | 15 | 1677.01 / 1700.3 | 1679.77 / 1708.67 | 1671.39 / 1690.9 | 1047.14 / 1060.1 | 1.6x [1.59–1.61] | 1.6x [1.59–1.61] |
| `v2_feed_scroll` @20 ms | 15 | 427.21 / 450.21 | 279.33 / 290.62 | 220.38 / 250.67 | 221.91 / 231.81 | 0.99x [0.98–1.03] | 1.26x [1.22–1.28] |
| `v2_page_wizard` @20 ms | 15 | 445.91 / 464.86 | 259.45 / 284.85 | 277.24 / 282.14 | 283.26 / 288.24 | 0.98x [0.97–0.99] | 0.92x [0.91–0.95] |
| `v2_visual_chart` @20 ms | 15 | 190.25 / 199.77 | 154.21 / 158.62 | 155.5 / 161.08 | 128.96 / 143.03 | 1.21x [1.17–1.24] | 1.2x [1.15–1.23] |
| `v2_frames_approval` @80 ms | 15 | fails (0/15) | 502.35 / 525.48 | 505.81 / 524.41 | 402.96 / 419.2 | 1.26x [1.21–1.29] | 1.25x [1.2–1.27] |
| `v2_shadow_settings` @80 ms | 15 | 344.45 / 365.97 | 215.61 / 219.77 | 215.11 / 217.66 | 215.83 / 218.5 | 1x [0.99–1.01] | 1x [0.99–1.01] |
| `v2_large_catalog` @80 ms | 15 | 5026.29 / 5434.39 | 4305.63 / 4479.94 | 4192.07 / 4495.95 | 3234.02 / 3403.04 | 1.3x [1.25–1.36] | 1.33x [1.3–1.38] |
| `v2_background_inbox` @80 ms | 15 | 3131.44 / 3156.06 | 278.8 / 301.47 | 280.31 / 291.63 | 274.32 / 288.69 | 1.02x [1–1.04] | 1.02x [0.99–1.04] |
| `v2_background_article` @80 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 84.33 / 85.1 | - | - |
| `v2_direct_ticket` @80 ms | 15 | 3604.08 / 3624.92 | 3604.32 / 3616.62 | 3586.06 / 3615.01 | 1845.65 / 1865.11 | 1.94x [1.93–1.95] | 1.95x [1.94–1.96] |
| `v2_feed_scroll` @80 ms | 15 | 672.15 / 706.82 | 524.31 / 547.47 | 480.98 / 487.39 | 475.94 / 484.15 | 1.01x [0.98–1.03] | 1.1x [1.06–1.13] |
| `v2_page_wizard` @80 ms | 15 | 496.17 / 528.91 | 326.22 / 341.8 | 343.49 / 359.44 | 336.92 / 343.59 | 1.02x [0.98–1.05] | 0.97x [0.93–0.99] |
| `v2_visual_chart` @80 ms | 15 | 317.74 / 342.49 | 268.33 / 281.64 | 269.18 / 309.85 | 256.6 / 290.28 | 1.05x [0.93–1.13] | 1.05x [0.93–1.08] |

| Geometric mean, 8 shared tasks | vs live | vs Neon | first version (28adcb0) |
|---|---|---|---|
| @0 ms | 1.11x | 1.13x | 1.31x / 1.36x |
| @20 ms | 1.16x | 1.19x | 1.33x / 1.36x |
| @80 ms | 1.17x | 1.18x | 1.29x / 1.29x |

- Four tasks carry the gain at 0 ms: `v2_large_catalog` 1.33x, `v2_visual_chart` 1.25x, `v2_frames_approval` 1.22x and `v2_direct_ticket` 1.13x. The other four are within 5% of live.
- `before` cannot reliably tick a box in a cross-site iframe. `v2_background_article` fails on every other build because of the hidden-tab scroll bug below.
- **Neon beats this build by 3 to 8% on `v2_page_wizard`.** Neon sent mouse press and release without waiting for each other; an earlier review made that opt-in as unsafe. Live with the opt-in switched on takes 239 ms against Neon's 240 and live's 255 (n=25), so this is the price of that safety fix. I left it alone.

## What each review fix cost

| Fix | Commit | Cost |
|---|---|---|
| Lease checked before an idle tab is woken; a missing or unknown tab session is refused | 3878554 | None measurable: `click` 2.4 -> 2.4 ms |
| After an iframe click, wait until the page has painted again | 11910ce | Same-site iframe click 15 -> 48 ms (live 82). Cross-site 30 -> 64 (live 65), so no gain is left there |
| `navigate` gives the page its 500 ms again | 7d8f348 | 124 -> 511 ms (live 511): no gain by default |
| Screenshot mode waits two frames again | 76b7cc9 | `observe_shot` 72 -> 89 ms (live 103); the interval now includes 1x |
| Pictures that would pass 5 MB are packed again, on every local route | 17d687b | Photo page 188 -> 517 ms (live 822); over MCP 410 -> 484 (live 806) |

- On the held-out set the iframe fix takes `v2_frames_approval` from 149 to 284 ms (live 346), and the `navigate` fix takes `v2_direct_ticket` from 350 to 760 (live 859).
- "5 MB" means the base64 text a model API counts, so 3.75 MB of PNG. Below that the fast picture is sent as it is. The reviewer's photo is 4.40 MB of PNG now, 4.81 on live and 5.89 in the first version, with no pixel changed.
- `/api/screenshot` at 2880x1800, median of five, live / first version / now: light grain 777 / 153 / 456 ms, natural photos 534 / 175 / 399, text on a gradient 444 / 196 / 360. **Pure noise is slower than live: 481 / 313 / 582 ms.** Repacked sizes are 0.96x to 1.02x of live's on seven kinds of page and 1.07x on photos beside text.
- The remote hub keeps Chromium's own slower encoder, as on live, because nothing on that route can pack a picture again.

## Four-way scoreboard

p50 / p95 in ms, warm, loopback, default options, checked by the real page effect. Time is until the call has returned **and** the effect has happened. `n` is samples per build; "in 5" means pooled over five separate browser launches. `a_*` = one `/api/actions` step including the snapshot it returns; `bg_*` = hidden tab; `cli_*` = a whole CLI process; `mcp_*` = one MCP tool call; `*_overshoot` = from the element appearing to the call returning.

| Operation | n | before | neon | live | mine | vs live | vs neon |
|---|---|---|---|---|---|---|---|
| `tabs` | 30 | 0.47 / 0.77 | 0.39 / 0.83 | 0.29 / 0.42 | 0.33 / 0.6 | 0.86x [0.76–1.05] | 1.18x [1.06–1.47] |
| `eval` | 30 | 1.49 / 2.71 | 1.46 / 2.91 | 1.3 / 3.26 | 1.17 / 2.44 | 1.12x [0.79–1.44] | 1.25x [0.95–1.67] |
| `snapshot` | 30 | 1.88 / 3.38 | 1.96 / 3.19 | 1.84 / 2.8 | 1.21 / 2.06 | 1.52x [1.34–1.79] | 1.62x [1.43–1.78] |
| `click` | 78 in 5 | 12.02 / 20.61 | 15.04 / 22.55 | 14.81 / 22.67 | 2.38 / 3.9 | 6.23x [5.4–6.6] | 6.33x [5.74–7.26] |
| `type` | 30 | 1.69 / 3.04 | 1.6 / 2.36 | 1.42 / 2.63 | 1.28 / 2.26 | 1.11x [0.92–1.34] | 1.25x [1.04–1.54] |
| `type_clear_submit` | 30 | 3.37 / 4.28 | 3.4 / 4.82 | 3.37 / 4.22 | 2.26 / 4.01 | 1.49x [1.21–1.69] | 1.51x [1.21–1.79] |
| `key` | 30 | 1.73 / 2.73 | 1.61 / 2.34 | 1.38 / 2.27 | 1.35 / 2.23 | 1.02x [0.86–1.2] | 1.19x [0.98–1.36] |
| `scroll` | 30 | 0.97 / 1.61 | 0.94 / 1.56 | 0.82 / 1.39 | 0.85 / 1.62 | 0.96x [0.87–1.22] | 1.11x [0.98–1.49] |
| `wait_overshoot` | 78 in 5 | 47.42 / 97.38 | 55.91 / 99.46 | 49.2 / 97.78 | 1.83 / 11.09 | 26.88x [17.85–35.22] | 30.55x [18.68–36.16] |
| `navigate` | 30 | 510.96 / 512.98 | 511.16 / 514.02 | 511.08 / 513.3 | 510.8 / 516.27 | 1x [1–1] | 1x [1–1] |
| `screenshot` | 78 in 5 | 71.94 / 103.49 | 72.83 / 103 | 94.52 / 107.56 | 49.79 / 62.49 | 1.9x [1.79–2.07] | 1.46x [1.38–1.76] |
| `screenshot_full` | 78 in 5 | 174.01 / 193.38 | 177.36 / 192.62 | 175.58 / 191.48 | 124.28 / 142.81 | 1.41x [1.37–1.44] | 1.43x [1.38–1.45] |
| `photo_shot` | 10 | 810.19 / 885.59 | 827.39 / 841.26 | 822.39 / 844.11 | 516.8 / 531.11 | 1.59x [1.56–1.64] | 1.6x [1.57–1.64] |
| `read` | 30 | 38.19 / 41.31 | 4.14 / 4.41 | 3.87 / 5.08 | 4.8 / 6.64 | 0.81x [0.73–0.95] | 0.86x [0.78–0.99] |
| `observe` | 30 | 38.78 / 40.54 | 4.11 / 4.46 | 3.83 / 4.54 | 4.27 / 5.33 | 0.9x [0.8–1.06] | 0.96x [0.86–1.1] |
| `observe_shot` | 78 in 5 | 104.44 / 122.75 | 102.69 / 123.46 | 103.04 / 121.04 | 88.94 / 123.75 | 1.16x [0.97–1.19] | 1.15x [0.96–1.19] |
| `a_click` | 30 | 50.97 / 57.3 | 5.02 / 6.2 | 5.86 / 7.11 | 5.75 / 7.35 | 1.02x [0.92–1.2] | 0.87x [0.81–1.01] |
| `a_click_ref` | 30 | 50.23 / 51.2 | 5.24 / 6.18 | 4.49 / 5.42 | 5.15 / 6.1 | 0.87x [0.8–0.95] | 1.02x [0.91–1.11] |
| `a_click_role` | 30 | 46.8 / 59.87 | 7.59 / 8.07 | 8.44 / 9.55 | 8.11 / 9.14 | 1.04x [0.93–1.21] | 0.94x [0.86–1.01] |
| `a_click_shadow` | 30 | 51.71 / 54.93 | 4.97 / 5.82 | 5.59 / 6.19 | 5.38 / 6.2 | 1.04x [0.95–1.21] | 0.92x [0.88–1.07] |
| `a_fill` | 30 | 36.07 / 40.62 | 5.04 / 5.43 | 5.31 / 6.32 | 4.8 / 6.24 | 1.11x [1.01–1.23] | 1.05x [0.97–1.1] |
| `a_select` | 30 | 35.42 / 42.37 | 4.5 / 4.85 | 5.16 / 5.94 | 4.58 / 5.39 | 1.13x [1–1.19] | 0.98x [0.93–1.03] |
| `a_check` | 30 | 50.84 / 57.51 | 5.31 / 5.76 | 5.75 / 6.51 | 5.62 / 6.59 | 1.02x [0.91–1.17] | 0.95x [0.85–1.04] |
| `a_hover` | 78 in 5 | 56.04 / 61.66 | 20.87 / 24.75 | 21.17 / 25.25 | 21.88 / 25.9 | 0.97x [0.95–1] | 0.95x [0.93–0.99] |
| `a_scroll` | 78 in 5 | 99.18 / 113.6 | 65.17 / 69.77 | 48.11 / 55.17 | 47.89 / 56.74 | 1x [0.93–1.06] | 1.36x [1.28–1.4] |
| `a_wait_overshoot` | 30 | 75.44 / 128.06 | 7.07 / 7.86 | 7.06 / 9.57 | 7.15 / 9.1 | 0.99x [0.91–1.05] | 0.99x [0.89–1.06] |
| `a_wait_role_overshoot` | 78 in 5 | 79.61 / 144.43 | 31.88 / 59.81 | 28.67 / 54.3 | 8.84 / 13.01 | 3.24x [2.81–3.67] | 3.61x [2.91–4.13] |
| `a_navigate` | 78 in 5 | 49.96 / 61.89 | 22.37 / 134.3 | 24.14 / 188.58 | 25.11 / 36.9 | 0.96x [0.9–1.01] | 0.89x [0.83–0.98] |
| `a_frame_same` | 78 in 5 | 49.72 / 54.21 | 81.98 / 85.98 | 81.65 / 92.53 | 47.57 / 56.43 | 1.72x [1.69–1.76] | 1.72x [1.7–1.77] |
| `a_frame_cross` | 78 in 5 | 49.71 / 54.61 | 65.1 / 81.66 | 64.83 / 83.56 | 64.11 / 68.77 | 1.01x [1–1.03] | 1.02x [1–1.04] |
| `a_frame_cross_fill` | 30 | 33.21 / 34.59 | 7.22 / 8.21 | 5.62 / 7.37 | 5.43 / 6.46 | 1.03x [0.98–1.07] | 1.33x [1.28–1.38] |
| `large_observe` | 15 | 581.34 / 604.07 | 453.29 / 489.37 | 435.81 / 458.56 | 443.58 / 466.6 | 0.98x [0.94–1.02] | 1.02x [0.97–1.07] |
| `large_click_role` | 15 | 1130.63 / 1182.86 | 882.38 / 952.9 | 873 / 891.53 | 518.32 / 552.38 | 1.68x [1.65–1.73] | 1.7x [1.68–1.74] |
| `bg_observe` | 12 | 983.03 / 990.55 | 6.03 / 7.83 | 5.5 / 7.7 | 4.82 / 6.16 | 1.14x [0.94–1.38] | 1.25x [1.11–1.46] |
| `bg_click` | 12 | 2.13 / 2.59 | 2.13 / 4.46 | 2.02 / 4.26 | 0.91 / 2.25 | 2.23x [1.81–2.95] | 2.36x [1.87–2.91] |
| `bg_a_click` | 12 | 979.3 / 987.91 | 7.6 / 8.6 | 6.08 / 7.14 | 6.22 / 7.53 | 0.98x [0.87–1.13] | 1.22x [1.03–1.37] |
| `bg_a_fill` | 12 | 975.52 / 981.93 | 7.16 / 9.89 | 7.2 / 9.26 | 6.53 / 7.7 | 1.1x [0.88–1.4] | 1.1x [0.92–1.52] |
| `bg_a_scroll` | 12 | 1976.9 / 1984.64 | 7.48 / 10.68 | 6.81 / 11.84 | 6.7 / 9.86 | 1.02x [0.79–1.29] | 1.12x [0.95–1.3] |
| `bg_screenshot` | 60 in 5 | 91.1 / 96.04 | 91.83 / 102.48 | 91.04 / 101.61 | 75.05 / 84.78 | 1.21x [1.18–1.25] | 1.22x [1.21–1.25] |
| `tab_open_close` | 12 | 12.13 / 13.69 | 11.65 / 14.38 | 11.21 / 13.04 | 11.68 / 13.18 | 0.96x [0.9–1.06] | 1x [0.93–1.08] |
| `cli_read` | 30 | 77.26 / 85.74 | 54.97 / 65.87 | 44.75 / 48.43 | 34.98 / 38.3 | 1.28x [1.24–1.32] | 1.57x [1.53–1.6] |
| `cli_eval` | 30 | 45.09 / 46.47 | 50.02 / 50.88 | 40.66 / 42 | 30.65 / 31.84 | 1.33x [1.31–1.34] | 1.63x [1.62–1.64] |
| `cli_click` | 78 in 5 | 54.98 / 67.1 | 60.83 / 70.59 | 56.97 / 63.32 | 32.32 / 34.07 | 1.76x [1.67–1.81] | 1.88x [1.84–1.92] |
| `cli_tabs` | 30 | 43.33 / 45.72 | 47.85 / 50.17 | 39.49 / 42.32 | 29.68 / 31.75 | 1.33x [1.29–1.36] | 1.61x [1.58–1.65] |
| `cli_screenshot` | 78 in 5 | 138.05 / 153.92 | 139.48 / 158.08 | 131.7 / 150.76 | 77.91 / 95.9 | 1.69x [1.59–1.76] | 1.79x [1.7–1.87] |
| `mcp_observe` | 30 | 34.7 / 38.19 | 4.66 / 5.88 | 4.93 / 5.53 | 4.61 / 5.38 | 1.07x [0.99–1.14] | 1.01x [0.92–1.08] |
| `mcp_click` | 78 in 5 | 15.13 / 21.03 | 12.15 / 22.14 | 12.47 / 18.67 | 2.32 / 3.17 | 5.37x [4.65–6.45] | 5.23x [4.82–5.54] |
| `mcp_photo` | 10 | 795.73 / 831.95 | 802.68 / 836.22 | 806.28 / 836.25 | 483.5 / 523.72 | 1.67x [1.56–1.73] | 1.66x [1.54–1.72] |
| `mcp_screenshot` | 78 in 5 | 101.57 / 108.77 | 94.02 / 110.23 | 103.16 / 108.18 | 52.18 / 71.96 | 1.98x [1.94–2.04] | 1.8x [1.68–1.9] |

Mac M5 Pro, Chromium 153.0.8010.12, Node 24.14.0, load average 3 to 6 on 15 cores. Builds run the same operation in turn, order rotated every repetition.

## With thinking time between calls

2.5 s idle before each call, as a real agent leaves. Every stage is slower with cold caches, so ratios shrink.

| Operation | n | live | mine | vs live |
|---|---|---|---|---|
| `click` | 10 | 19.24 / 27.01 | 8.32 / 14.84 | 2.31x [1.53–4.36] |
| `screenshot` | 10 | 72.05 / 97.23 | 52.79 / 81.4 | 1.36x [1.06–1.65] |
| `observe` | 10 | 11.65 / 17.94 | 11.73 / 16.26 | 0.99x [0.7–1.52] |
| `a_click` | 10 | 14.93 / 22.27 | 16.25 / 22.16 | 0.92x [0.56–1.62] |

## Where the time goes, and the floor

Median of 12 calls per operation, one browser launch per build. `http` = client, HTTP and daemon; `link` = daemon to extension and back (for `navigate` this includes the daemon waiting for the page to settle; for photo screenshots, moving megabytes and packing them again); `ext` = the extension's own JavaScript; `Chromium` = browser calls. Stage shares sum to 97-108% on live and 94-107% on mine; the outliers are calls of about 1 ms, where 0.1 ms of rounding is 10%.

| Operation | live total | mine total | http | link | ext | Chromium | sum | trips live -> mine | Floor, ms |
|---|---|---|---|---|---|---|---|---|---|
| `click` | 14.25 | 1.2 | 0.2 | 0.39 | 0 | 0.6 | 99.2% | 7 -> 2 | about 1.2: two trips (0.4), one page question, press and release |
| `navigate` | 507.87 | 509.41 | 0.49 | 502.59 | 0.2 | 5.95 | 100% | 3 -> 3 | page load (10) plus the 500 ms the relay waits because nothing proves a page is done |
| `screenshot` | 96.86 | 85.47 | 0.66 | 2.94 | 0.2 | 81.65 | 100% | 1 -> 1 | about 50: Chromium draws about three frames even for a 10-pixel picture |
| `photo_shot` | 792.9 | 473.09 | 2.52 | 332.97 | 1.2 | 134.8 | 99.7% | 1 -> 1 | about 50 plus encoding: 135 is capture, the rest is moving 5.8 MB and packing it to 4.4 |
| `observe_shot` | 135.49 | 79.23 | 0.81 | 2.98 | 0.25 | 75.15 | 99.9% | 1 -> 1 | about 75: two waited frames plus the capture |
| `a_frame_same` | 81.37 | 48.21 | 0.33 | 0.45 | 0.5 | 46.95 | 100% | 1 -> 1 | about 45: the pointer reaches the frame at the next drawn frame, then two frames for the page to react |
| `a_frame_cross` | 64.04 | 63.62 | 0.35 | 0.47 | 0.6 | 62.25 | 100.1% | 1 -> 1 | about 60: the same, through another process |
| `a_scroll` | 47.75 | 46.42 | 0.41 | 0.59 | 0.4 | 45.1 | 100.2% | 1 -> 1 | about 45: the page moves 36-37 ms after a real wheel event, plus set-up and the snapshot |
| `a_hover` | 20.51 | 19.57 | 0.39 | 0.49 | 0.5 | 18.2 | 100.1% | 1 -> 1 | about 18: the pointer move is delivered with the next frame |
| `a_click` | 4.23 | 4.13 | 0.29 | 0.41 | 0.4 | 3 | 99.3% | 1 -> 1 | about 4: 3 of it is Chromium, mostly the returned snapshot |
| `observe` | 3.23 | 3.1 | 0.24 | 0.32 | 0.25 | 2.35 | 101.9% | 1 -> 1 | about 3: 2 of it is Chromium's accessibility tree |
| `large_observe` | 415.46 | 403.61 | 0.45 | 0.81 | 50.6 | 350.8 | 99.8% | 1 -> 1 | about 350: Chromium's accessibility tree for 23,000 nodes |
| `large_click_role` | 808.2 | 490.5 | 0.52 | 0.95 | 51.4 | 435.1 | 99.5% | 1 -> 1 | about 350: the snapshot returned after the click |
| `eval` | 0.86 | 0.79 | 0.24 | 0.28 | 0.05 | 0.2 | 97.5% | 1 -> 1 | about 0.8: one HTTP call and one trip |

- `wait` floor is about 1 ms (page notices, one trip back); this build takes 1.8.
- `screenshot`, `observe_shot` and the iframe rows depend on how a browser launch's display clock lines up, so one launch can be 30 ms off either way. The scoreboard pools five.
- CLI: starting Node is 15.5 ms of a 30 ms call and cannot go; about 7 ms is loading our own code and built-ins; the relay call is the rest.

## What worked

One idea per commit. Dev-bench medians at the time of the commit, live -> after.

| Commit | Idea | Effect, ms |
|---|---|---|
| a6c6ac5, 17d687b | Chromium's fast lossless PNG encoder on every default route; pictures that would pass 5 MB of base64 are packed again in the daemon | full page 167 -> 113, photo page now 822 -> 517 |
| f51624a | A direct `wait` is told by the page, polling kept underneath | 48.7 -> 2.7 |
| 82e0219, 3878554 | **Structural 1:** ordered command lists run inside the extension, which removes the per-step link stage | click 12.5 -> 1.4 |
| 2a110c0, 11910ce | An iframe is clicked once it provably receives input there, instead of after a fixed wait; the wait after the click stays | same-site now 82 -> 48, cross-site no gain |
| 0cba405, c345c30 | **Structural 2:** role targets on big pages ask Chromium for that role, which removes the full-tree stage for finding the target | 856 -> 497 |
| eaf0128 | Role and ref waits look again the moment the page changes | 34.3 -> 9.7 |
| ea43000 | CLI talks to the local relay over a bare socket; loading `node:http` cost 10 ms per command | read 39 -> 31, eval 36 -> 27 |

0cba405 on its own fails one unit test (an odd reply to its page-size probe). c345c30 fixes it; keep them together.

Opt-in only: `returnWhenQuiet: true` on `/api/navigate`, or `--return-when-quiet` in the CLI, returns once load, network and DOM have been silent for 100 ms. 512 -> 118 ms on a fast local page (30 each, interleaved); about 1.1x on two real sites when it was still the default. It can return before a page that works from a timer has finished, so follow it with a `wait`.

## Real bugs found

Fixed here, each with a regression test:

1. **Background scroll reported success without moving.** This is the "position 0" report, and it is a real bug. On pages with smooth scrolling the relay only started an animation, and a hidden tab never runs it. (965c385)
2. **Clicks in a new same-site iframe landed on the main page and still reported success.** If the iframe appeared after the last read, live got 1 of 100 right; this build 100 of 100. (2a110c0)
3. Direct `scroll` placed a non-numeric `amount` into the page script. It is now rejected. (2a110c0)

Also in live, and fixed in a separate pull request on top of this one, so speed and bug fixes can be judged apart:

- `browser_exec` / `browser-relay exec` does not work on Node 26, which the services run.
- `/api/type` with `clear` does nothing on macOS.
- `/api/type` with `submit` and direct `key Enter` do not submit real forms.
- `/api/tabs` keeps the address and title a tab had when it was attached.

Also in live, left alone: direct double click sends one press, scaled iframes get wrong offsets, iframes nested three deep across sites are missing from snapshots, and iframe buttons that move on hover are missed.

## No gain and regressions

- **No real change:** `tabs`, `eval`, `type`, `key`, `scroll`, `navigate`, `read`, `observe`, `observe_shot`, main-page `a_*` actions, `a_hover`, `a_scroll`, `a_navigate`, cross-site iframe clicks, `large_observe`, hidden-tab reads and actions, `tab_open_close`. Most were already within about 1 ms of their floor on live. `large_observe` is not: it is slow, and it is Chromium's cost.
- **Slower: `mcp_observe`,** 3.62 -> 3.83 ms over five launches of 60 (0.95x [0.93-0.96]). `observe` itself is level, so the 0.2 ms is in the MCP and SDK layer. Not traced further.
- `read` looked 19% slower and `a_click_ref` 13% slower in one launch. Over five launches they are 1.02x [0.98-1.04] and 0.99x [0.97-1.01]; `observe` is 0.99x [0.97-1.01], `a_hover` 1x [0.99-1], and `tabs` 0.02 ms slower (`results/check-small.json`).
- **Bigger pictures, under the limit only:** a fast PNG that fits in 5 MB is sent as it is, and can be about a third larger than live's.
- Against Neon, `a_navigate` is 11% slower (2.7 ms) and `a_hover` 5% (1 ms); live is about the same as mine on both.
- Cross-site iframe clicks take 64 ms against 50 in `before`, as on live. `before` does not wait for the frame and often misses.
- `screenshot` varies a lot by browser launch (live 73 to 104 ms, mine 42 to 53). Mine was faster in all five launches.

## Tried and dropped

- **Returning early from `navigate` by default.** The first version did, once the page had been silent for 100 ms. Silence does not prove a page is done: timers, workers and sockets cannot be seen without rewriting the page's own functions. Renders, redirects and fetches 150 to 250 ms after load were missed. It is opt-in now.
- **One frame instead of two before a picture in `observe` screenshot mode.** It saved about 17 ms and missed a render four frames after an action, which live catches 8 times out of 8.
- Watching for the scroll from before the wheel event: 48 -> 55 ms. The page itself needs two frames.
- Sharing ancestor chains while building the snapshot: identical output on 120 of 120 reads, 1.01x [0.99-1.02]. One browser test hung once while it was in place; 140 repeats without it did not.
- No frame wait at all before a screenshot: showed the previous picture 40 times out of 40 in one launch mode.
- `Accessibility.enable` to keep the tree warm: 385 -> 372 ms on the large page, within noise.
- WebP capture is slower; JPEG loses pixels. Asking for one role on small pages is slower (7 -> 15.6 ms) and never answers in a hidden tab. Node start-up flags: nothing.
- Event-driven readiness for the grouped `navigate` action: 25.6 -> 25.5 ms. Chromium's own navigation is 17 of 18 ms.
- Not tried, with reasons: `captureVisibleTab` is limited to two calls a second and only sees the active tab; a mirror of the accessibility tree kept from change events cannot prove it is current; reading the tree in pieces can mix two page states.

## Open: a rare Chromium crash under rapid navigation

Chromium 153 itself crashed four times while I tested. Each time it was the whole browser, in its main process, with the same stack. In the two test runs a page load had just been asked for; the loops did not record the step. **Live has not shown it. The cause is not settled, and I cannot say it is unrelated to this work.**

Counts on mac-m5. Each navigation is a page with an iframe, read by the relay and left within about 100 ms, over and over. "This work" was the bug-fix branch on top of this one, not this branch alone.

| What ran | This work: navigations, crashes | Live: navigations, crashes |
|---|---|---|
| The iframe-click test, repeated | 7,320, 1 | 2,640, 0 |
| Loop: read, click in the iframe, navigate | 9,155, 1 | 7,611, 0 |
| Loop: read, navigate, no click | 3,787, 1 | 7,531, 0 |
| Loop: navigate only, no relay command | not run | 9,024, 0 |
| **Total** | **20,262, 3** | **26,806, 0** |

- The fourth crash was the first one seen, in an ordinary run of the browser suite. One more repeat of the test failed for a reason I lost; no crash report was written for it.
- If both builds crashed equally often, all three landing on this work would happen about 1 time in 12 (1 in 7 leaving out the row without relay commands). That leans towards this work but does not show it.
- Against that: one crash came with no click at all. There the relay's only command is `observe`, for which both builds send the browser the same commands in the same order (`trace-live`, `trace-mine`).
- The last two live rows ran partly at background priority, so their timing differs from the rest.
- On mac-intel nothing crashed in 2,820 navigations on live, 2,876 on this branch and 2,900 on the bug-fix branch. That Mac cannot run Chromium 153, so this was 150, and it is too few runs for a crash this rare.
- This branch alone was not in the mac-m5 loops. Its benchmarks and suites show no crash report.

To settle it: 40,000 navigations per build or more, on a spare machine that runs Chromium 153, live against this branch.

## Risks: what to attack first

1. **The crash above.** Real use does not leave pages every 100 ms, but a browser crash costs far more than a slow click.
2. **Role query** (visible pages with 400+ elements): match counts equal a full read on 14 fixture pages and over 20 roles, but real pages have stranger trees. It falls back to the full read when hidden, late or refused.
3. **`cdp-sequence`** is a new message. The lease is checked before anything else, a missing or unknown tab session is refused, and each step still goes through the same handler as before. An older extension gets the old step-by-step path.
4. **Packing big pictures again** is new code in the daemon (`server/png.js`). It runs only above 5 MB of base64. Pixels are identical on every test picture; if anything in the file is unexpected, the original picture is returned.
5. **The CLI's own small HTTP client.** Only for plain `http` to this machine. Cut-off, chunked and non-HTTP replies are errors. Our daemon never sends a chunked reply; a local proxy that does would need `node:http` back.
6. **Iframe click proof.** The pointer is checked inside the frame before the click; without proof the old wait applies. The wait after the click is live's.

Defaults are unchanged: `fastPath`, `/api/batch`, `/ws`, replay and the adaptive planner stay off, and so does `returnWhenQuiet`. No origin, JSON, lease, cancellation, ambiguity or wait check was removed, and the six blocker suites pass.

## Tests

| Product code at cb7554b | Unit | Real-extension browser suite |
|---|---|---|
| Node 24.14 | 205 pass, 0 fail, 29 skipped | 57 of 57 |
| Node 26.13 | 197 pass, 8 fail, 29 skipped | 55 of 57 |

The skipped unit tests are the browser tests, which run separately. Every Node 26 failure is the `exec` fault above, the same as on live; the second pull request fixes it. The reviewer's reproduction scripts now give live's result on every finding, and `same-reads.mjs` finds 0 of 120 page reads different from live's.

`tests/runtime.test.mjs` "runtime timeout requests cancellation" can miss its 200 ms when the machine is busy. It was not touched here and passes alone. Do not run the browser suite at background priority: the wait for a paint gives up after 40 ms, as on live, and four timing tests then fail.

## Two slips

**A live relay reached.** At 18:48 UTC on 22 December, my MCP bench reached the live relay on port 18795, because the MCP server reads only `BROWSER_RELAY_URL` and I had not set it. The live log shows 36 failed calls, for tab ids that exist only in my test browsers, and 3 session-stop calls. No page was read or touched. The bench now always sets the address and refuses to start against a relay it does not own.

**A live log overwritten.** Between 22:29 and 22:40 UTC the same day, my crash loop started its own relays without setting `BROWSER_RELAY_LOG_DIR`, so they wrote about 31,000 lines into the default relay's log on mac-m5 and made it rotate until its older lines were deleted. Everything in `browser-relay.log` before 22:32 is gone, and I found no copy. The nightly metrics had already read it up to 03:30. The three other profiles' logs were not touched and show only routine status checks. No live relay was called. A relay started outside the test runner needs that variable set; the bench and the test suites are not affected.

## Reproduce

```sh
# Use Node 20 to 24. On this branch Node 26 fails the exec tests, on live as well.
npm ci
L="lockf -k /tmp/m5-browser.lock"
node --test                                               # unit
$L node scripts/run-browser-tests.mjs                     # real extension, about two minutes
$L node bench/opus56/run-ops.mjs --runs 30 --out ops.json # four builds; --only click,wait_overshoot for a part
$L node bench/opus56/run-heldout.mjs --rtts 0 --runs 15 --out heldout.json
$L node bench/opus56/trace.mjs --build mine --out trace.json
$L node bench/opus56/run-ops.mjs --builds live,mine --pause 2500 --runs 10 --only click,screenshot
$L node bench/opus56/same-reads.mjs                       # reads identical to live
node bench/opus56/table.mjs final-ops.json                # print any result file
node bench/opus56/table.mjs merge out.json a.json b.json  # pool several launches
```

`mine` is the working tree; the other builds are exported from git into temporary folders. Each build gets its own Chromium, profile and port. Raw samples are in `bench/opus56/results/`: `final-ops`, `final-heldout`, `final-paced`, `check-small`, `trace-live`, `trace-mine`; `base-a` and `base-b` are the baselines taken before any change. The figures for 28adcb0 are in that commit.
