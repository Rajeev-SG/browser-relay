# Browser Relay moonshot II: Opus 5.6 against the record book

Author model: claude-opus-5-6. Branch `Rajeev-SG/relay-moonshot-opus56`, started at the live build's source.
Builds compared: **before** 74d0e512 (1.5.4-rg.2), **neon** da22563 (Gemini Neon's final), **live** 31569c3 (1.5.4-rg.5), **mine** (this branch).

## Result

**Yes, it beats both, but by about 1.5x, not 10x.** On the default path, across 49 everyday operations, it is 1.45x faster than live and 1.56x faster than Neon (geometric mean of medians). On nine unseen tasks, frozen before any work started, it is 1.3x faster than both and passes all nine; live and Neon each fail one.

- Only one operation clears 10x: noticing that a waited-for element has appeared (48 -> 2.2 ms).
- 22 of 49 operations are clearly faster than live, 25 show no real change, and 2 measured slightly slower (0.4 to 0.5 ms). A recheck over five launches puts the real cost at about 0.1 ms (see "No gain and regressions").
- The rest of the time is now mostly Chromium itself: drawing frames, compressing pictures, building its accessibility tree. That is why 10x is not available on this path.
- The largest wins are on commands no earlier round had timed: `click`, `navigate`, `wait`, `screenshot`. Screenshots matter most: they are 66% of relay time in the real service logs (counts and durations only were read).

## Four-way scoreboard

p50 / p95 in ms, warm, loopback, default options, checked by the real page effect. Time is until the call has returned **and** the effect has happened. `n` is samples per build; "in 5" means pooled over five separate browser launches. Brackets are 95% bootstrap intervals for the ratio of medians. Above 1x means mine is faster. `a_*` = one `/api/actions` step including the snapshot it returns; `bg_*` = hidden tab; `cli_*` = a whole CLI process; `mcp_*` = one MCP tool call; `*_overshoot` = from the element appearing to the call returning.

| Operation | n | before | neon | live | mine | vs live | vs neon |
|---|---|---|---|---|---|---|---|
| `tabs` | 30 | 0.45 / 0.91 | 0.42 / 0.69 | 0.3 / 0.43 | 0.32 / 0.52 | 0.92x [0.82–1.03] | 1.3x [1.14–1.43] |
| `eval` | 30 | 1.37 / 2.5 | 1.63 / 2.75 | 1.19 / 2.2 | 1.23 / 3.57 | 0.96x [0.85–1.19] | 1.32x [0.97–1.6] |
| `snapshot` | 30 | 2 / 2.83 | 1.75 / 2.66 | 1.79 / 2.65 | 1.21 / 1.76 | 1.47x [1.2–1.65] | 1.44x [1.23–1.67] |
| `click` | 78 in 5 | 14.85 / 22.69 | 15.63 / 21.44 | 13.35 / 22.24 | 2.38 / 4.04 | 5.6x [4.59–6.26] | 6.55x [5.96–7.06] |
| `type` | 30 | 2.01 / 2.7 | 2.08 / 2.99 | 1.65 / 2.71 | 1.64 / 2.49 | 1.01x [0.84–1.17] | 1.27x [1.04–1.45] |
| `type_clear_submit` | 30 | 4.27 / 5.93 | 4.1 / 5.15 | 4.03 / 5.17 | 2.98 / 3.73 | 1.35x [1.18–1.54] | 1.38x [1.21–1.55] |
| `key` | 30 | 1.76 / 2.72 | 1.86 / 2.72 | 1.65 / 2.34 | 1.59 / 2.35 | 1.04x [0.93–1.16] | 1.17x [1.02–1.36] |
| `scroll` | 30 | 1.11 / 1.72 | 1.09 / 1.69 | 0.94 / 1.66 | 0.94 / 1.4 | 1x [0.87–1.15] | 1.15x [1.01–1.34] |
| `wait_overshoot` | 78 in 5 | 60.59 / 100.45 | 39.78 / 97.66 | 47.53 / 96.66 | 2.17 / 6.54 | 21.9x [14.83–31.71] | 18.33x [14.95–31.03] |
| `navigate` | 30 | 510.21 / 512.08 | 510.85 / 513.29 | 509.98 / 512.43 | 124 / 129.86 | 4.11x [4.08–4.14] | 4.12x [4.08–4.15] |
| `screenshot` | 78 in 5 | 71.68 / 106.63 | 75.67 / 106.29 | 96.14 / 120.82 | 57.86 / 88.83 | 1.66x [0.97–1.81] | 1.31x [0.95–1.74] |
| `screenshot_full` | 78 in 5 | 175.32 / 193.08 | 171.92 / 187.13 | 172.61 / 192.54 | 122.35 / 142.24 | 1.41x [1.38–1.45] | 1.41x [1.37–1.44] |
| `photo_shot` | 10 | 799.46 / 825.53 | 792.19 / 816.47 | 794.07 / 822.8 | 187.93 / 229.01 | 4.23x [3.5–4.37] | 4.22x [3.49–4.38] |
| `observe_shot` | 78 in 5 | 101.79 / 129.67 | 102.75 / 122.49 | 100.71 / 116.38 | 72.31 / 105.79 | 1.39x [1.15–1.44] | 1.42x [1.18–1.47] |
| `read` | 30 | 37.42 / 95.88 | 4.55 / 7.3 | 4.39 / 6.24 | 4.61 / 6.3 | 0.95x [0.85–1.05] | 0.99x [0.88–1.04] |
| `observe` | 30 | 33.98 / 40.56 | 4.3 / 5.03 | 3.76 / 4.85 | 4.26 / 5.03 | 0.88x [0.83–1.01] | 1.01x [0.95–1.14] |
| `a_click` | 30 | 51.85 / 57.64 | 5.07 / 5.5 | 5.55 / 6.25 | 5.57 / 6.07 | 1x [0.91–1.05] | 0.91x [0.88–0.96] |
| `a_click_ref` | 30 | 49.85 / 51.84 | 4.97 / 5.57 | 4.91 / 5.27 | 5.34 / 6.23 | 0.92x [0.87–0.97] | 0.93x [0.88–0.98] |
| `a_click_role` | 30 | 47.83 / 61.31 | 8.29 / 9.78 | 8.57 / 10.05 | 8.45 / 9.53 | 1.01x [0.95–1.09] | 0.98x [0.92–1.05] |
| `a_click_shadow` | 30 | 51.43 / 53.36 | 5.07 / 6.19 | 5.25 / 6.17 | 5.31 / 6.07 | 0.99x [0.92–1.03] | 0.95x [0.9–0.98] |
| `a_fill` | 30 | 34.89 / 40.76 | 5.26 / 5.87 | 5.58 / 6.08 | 5.5 / 5.92 | 1.02x [0.94–1.06] | 0.96x [0.93–0.99] |
| `a_select` | 30 | 35.88 / 38.36 | 4.67 / 4.91 | 4.54 / 5.3 | 4.67 / 5.61 | 0.97x [0.92–1.05] | 1x [0.96–1.05] |
| `a_check` | 30 | 51.21 / 56.92 | 5.3 / 5.75 | 5.69 / 6.37 | 5.59 / 6.38 | 1.02x [0.97–1.09] | 0.95x [0.92–1.01] |
| `a_hover` | 78 in 5 | 55.17 / 57.52 | 20.78 / 26.01 | 20.32 / 24.5 | 21.08 / 25.03 | 0.96x [0.92–1] | 0.99x [0.96–1.01] |
| `a_scroll` | 78 in 5 | 102.03 / 109.09 | 63.32 / 70.9 | 46.13 / 56.12 | 45.13 / 55.42 | 1.02x [0.98–1.1] | 1.4x [1.36–1.49] |
| `a_wait_overshoot` | 30 | 87.81 / 138 | 4.86 / 6.75 | 5.05 / 6.44 | 5.36 / 7.58 | 0.94x [0.81–1.09] | 0.91x [0.81–1.09] |
| `a_wait_role_overshoot` | 78 in 5 | 82.41 / 142.98 | 32.85 / 55.9 | 28.49 / 53.74 | 8.25 / 13.05 | 3.45x [2.92–4.04] | 3.98x [3.39–4.52] |
| `a_navigate` | 78 in 5 | 51.01 / 60.66 | 22.68 / 143.16 | 23.76 / 190.7 | 24.26 / 46.21 | 0.98x [0.92–1.02] | 0.93x [0.86–0.98] |
| `a_frame_same` | 78 in 5 | 49.93 / 54.33 | 80.94 / 84.38 | 81.59 / 84.66 | 15.19 / 21.61 | 5.37x [5.18–5.62] | 5.33x [5.13–5.57] |
| `a_frame_cross` | 78 in 5 | 50.16 / 54.08 | 64.51 / 81.74 | 65.37 / 82.98 | 30.42 / 34.71 | 2.15x [2.07–2.2] | 2.12x [2.05–2.18] |
| `a_frame_cross_fill` | 30 | 33.31 / 36.55 | 7.62 / 8.52 | 6.61 / 7.87 | 6.61 / 8 | 1x [0.93–1.02] | 1.15x [1.07–1.18] |
| `large_observe` | 15 | 579.18 / 648.07 | 434.91 / 475.91 | 450.4 / 474.05 | 445.07 / 486.19 | 1.01x [0.96–1.05] | 0.98x [0.93–1.01] |
| `large_click_role` | 15 | 1129.03 / 1170.51 | 863.67 / 894.56 | 885.7 / 903.5 | 514.33 / 552.83 | 1.72x [1.68–1.74] | 1.68x [1.63–1.69] |
| `bg_observe` | 12 | 972.16 / 986.3 | 9.66 / 11.01 | 8.66 / 10.04 | 8.32 / 9.22 | 1.04x [0.91–1.3] | 1.16x [1.01–1.45] |
| `bg_click` | 12 | 2.15 / 2.62 | 2.04 / 2.63 | 1.88 / 2.36 | 0.89 / 1.06 | 2.12x [1.97–2.6] | 2.3x [2.12–2.67] |
| `bg_a_click` | 12 | 973.26 / 982.94 | 9.52 / 10.87 | 9.25 / 10.46 | 8.91 / 10.39 | 1.04x [0.89–1.14] | 1.07x [1–1.16] |
| `bg_a_fill` | 12 | 964.62 / 970.22 | 12.1 / 13.32 | 10.5 / 12.63 | 11.04 / 12.69 | 0.95x [0.87–1.13] | 1.1x [0.98–1.19] |
| `bg_a_scroll` | 12 | 1965.43 / 1973.82 | 11.27 / 12.41 | 10.43 / 17.09 | 9.78 / 12.86 | 1.07x [0.95–1.39] | 1.15x [1.03–1.26] |
| `bg_screenshot` | 60 in 5 | 91.92 / 99.73 | 90.37 / 105.41 | 90.58 / 107.66 | 74.89 / 94.82 | 1.21x [1.19–1.23] | 1.21x [1.19–1.23] |
| `tab_open_close` | 12 | 11.6 / 12.96 | 11.31 / 12.72 | 11.26 / 12.97 | 10.83 / 12.63 | 1.04x [0.93–1.11] | 1.04x [0.95–1.12] |
| `cli_read` | 30 | 73.13 / 82.19 | 51.37 / 57.42 | 42.39 / 47.75 | 33.5 / 35.93 | 1.27x [1.25–1.3] | 1.53x [1.51–1.56] |
| `cli_eval` | 30 | 43.62 / 46.08 | 47.83 / 50.66 | 38.99 / 40.64 | 29.68 / 31.52 | 1.31x [1.3–1.33] | 1.61x [1.59–1.63] |
| `cli_click` | 78 in 5 | 60.04 / 66.4 | 65.39 / 70.51 | 51.05 / 59.73 | 31.91 / 33.37 | 1.6x [1.57–1.66] | 2.05x [2.03–2.07] |
| `cli_tabs` | 30 | 41.43 / 43.55 | 45.92 / 49.11 | 37.95 / 39.55 | 28.83 / 31.16 | 1.32x [1.29–1.33] | 1.59x [1.56–1.61] |
| `mcp_observe` | 30 | 34.61 / 40.55 | 4.81 / 5.52 | 4.23 / 4.84 | 4.74 / 5.44 | 0.89x [0.83–0.97] | 1.01x [0.96–1.09] |
| `mcp_click` | 78 in 5 | 12.44 / 20.67 | 15.14 / 20.15 | 14.06 / 19.63 | 2.48 / 3.24 | 5.68x [4.36–6.18] | 6.12x [5.61–6.52] |
| `mcp_photo` | 10 | 793.59 / 825.83 | 794.76 / 807.1 | 795.66 / 823.91 | 410.23 / 447.3 | 1.94x [1.82–1.99] | 1.94x [1.82–1.98] |
| `mcp_screenshot` | 78 in 5 | 74.23 / 124.33 | 101.35 / 111.59 | 67.07 / 104.73 | 54.06 / 83.25 | 1.24x [1.14–1.31] | 1.87x [1.73–1.94] |
| `cli_screenshot` | 48 in 4 | 129.71 / 153.07 | 148.98 / 157.85 | 105.5 / 150.8 | 85.97 / 114.75 | 1.23x [1.16–1.33] | 1.73x [1.61–1.8] |

Mac M5 Pro, Chromium 153.0.8010.12, Node 24.14.0, load average 3 to 11 on 15 cores. Builds run the same operation in turn, order rotated every repetition.

## Held-out set (frozen in f8b1d2a before any optimisation, not tuned on)

@20 and @80 add that much delay between the daemon and the extension, as in earlier rounds. In a normal install that link is local, so @0 is the honest everyday number.

| Operation | n | before | neon | live | mine | vs live | vs neon |
|---|---|---|---|---|---|---|---|
| `v2_frames_approval` @0 ms | 15 | fails (0/15) | 350.35 / 374.37 | 350.89 / 373.33 | 148.9 / 152.48 | 2.36x [2.29–2.48] | 2.35x [2.28–2.52] |
| `v2_shadow_settings` @0 ms | 15 | 199.96 / 206 | 58.37 / 68.54 | 60.21 / 66.31 | 61.42 / 66.64 | 0.98x [0.93–1.01] | 0.95x [0.92–1] |
| `v2_background_inbox` @0 ms | 15 | 2747.73 / 2761.82 | 109.46 / 115.93 | 106.75 / 117.67 | 107.45 / 121.7 | 0.99x [0.96–1.06] | 1.02x [0.98–1.06] |
| `v2_background_article` @0 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 1.6 / 2.58 | - | - |
| `v2_direct_ticket` @0 ms | 15 | 867.81 / 894.22 | 876.06 / 896 | 863.25 / 886.32 | 349.83 / 365.43 | 2.47x [2.4–2.54] | 2.5x [2.45–2.56] |
| `v2_feed_scroll` @0 ms | 15 | 359.69 / 363.72 | 198.1 / 202.43 | 148.91 / 157.87 | 152.14 / 156.66 | 0.98x [0.96–1.03] | 1.3x [1.28–1.37] |
| `v2_page_wizard` @0 ms | 15 | 435.48 / 459.03 | 239.41 / 267.02 | 261.64 / 268.11 | 263.9 / 273.82 | 0.99x [0.95–1.03] | 0.91x [0.89–0.95] |
| `v2_visual_chart` @0 ms | 15 | 160.11 / 181.73 | 104.3 / 121.95 | 101.24 / 122.81 | 81.59 / 99.57 | 1.24x [1.15–1.42] | 1.28x [1.17–1.4] |
| `v2_large_catalog` @0 ms | 5 | 4964.5 / 4999.13 | 4020.51 / 4167.62 | 3984.3 / 3989.81 | 3039.39 / 3128.79 | 1.31x [1.27–1.34] | 1.32x [1.27–1.38] |
| `v2_frames_approval` @20 ms | 15 | 241.79 / 241.79 (1/15) | 385.72 / 396.54 | 386.91 / 392.87 | 160.59 / 182.77 | 2.41x [2.25–2.44] | 2.4x [2.24–2.44] |
| `v2_shadow_settings` @20 ms | 15 | 244.53 / 255.1 | 95.9 / 103.43 | 96.66 / 106.24 | 95.99 / 98.66 | 1.01x [0.98–1.02] | 1x [0.98–1.02] |
| `v2_background_inbox` @20 ms | 15 | 2581.53 / 2810.38 | 157.23 / 167.07 | 156.63 / 166.83 | 154.45 / 156.76 | 1.01x [1–1.03] | 1.02x [0.99–1.03] |
| `v2_background_article` @20 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 23.12 / 25.9 | - | - |
| `v2_direct_ticket` @20 ms | 15 | 1610.9 / 1632.59 | 1617.16 / 1706.39 | 1606.73 / 1754.66 | 609.27 / 720.16 | 2.64x [2.59–2.67] | 2.65x [2.61–2.67] |
| `v2_feed_scroll` @20 ms | 15 | 427.9 / 458.48 | 275.32 / 290.33 | 219.47 / 229.63 | 223.92 / 246.85 | 0.98x [0.97–1] | 1.23x [1.21–1.29] |
| `v2_page_wizard` @20 ms | 15 | 435.46 / 451.77 | 250.49 / 278.27 | 275.18 / 280.55 | 282.95 / 286.69 | 0.97x [0.92–0.99] | 0.89x [0.86–0.94] |
| `v2_visual_chart` @20 ms | 15 | 191.98 / 196.18 | 143.15 / 152.74 | 141.16 / 154.68 | 116.39 / 134.71 | 1.21x [1.19–1.32] | 1.23x [1.17–1.32] |
| `v2_large_catalog` @20 ms | 5 | 5007.67 / 5052.68 | 4205.53 / 4255.03 | 4039.46 / 4111 | 3177.97 / 3256.51 | 1.27x [1.24–1.3] | 1.32x [1.27–1.35] |
| `v2_frames_approval` @80 ms | 15 | 341.24 / 344.18 (4/15) | 504.58 / 514 | 504.92 / 520.83 | 285.05 / 289.55 | 1.77x [1.75–1.83] | 1.77x [1.75–1.82] |
| `v2_shadow_settings` @80 ms | 15 | 364.93 / 385.53 | 220.44 / 221.73 | 220.22 / 223.97 | 218.7 / 221.07 | 1.01x [1–1.02] | 1.01x [1–1.01] |
| `v2_background_inbox` @80 ms | 15 | 3107.05 / 3122.37 | 289.51 / 292.68 | 287.4 / 293.78 | 285.03 / 291.62 | 1.01x [1–1.02] | 1.02x [1–1.03] |
| `v2_background_article` @80 ms | 15 | fails (0/15) | fails (0/15) | fails (0/15) | 83.8 / 85.99 | - | - |
| `v2_direct_ticket` @80 ms | 15 | 3559.68 / 3601.43 | 3560.16 / 3597.76 | 3553.36 / 3603.91 | 1434.71 / 1461.85 | 2.48x [2.47–2.49] | 2.48x [2.47–2.5] |
| `v2_feed_scroll` @80 ms | 15 | 686.95 / 702.87 | 540.74 / 558.83 | 483.58 / 490.09 | 466.23 / 482.55 | 1.04x [0.99–1.05] | 1.16x [1.12–1.19] |
| `v2_page_wizard` @80 ms | 15 | 491.15 / 518.03 | 324.83 / 341.52 | 335.9 / 348.73 | 340.77 / 345.01 | 0.99x [0.97–1.01] | 0.95x [0.91–1] |
| `v2_visual_chart` @80 ms | 15 | 325.95 / 351.6 | 278.46 / 286.38 | 307.78 / 314.92 | 237.61 / 246.4 | 1.3x [1.13–1.32] | 1.17x [1.13–1.2] |
| `v2_large_catalog` @80 ms | 5 | 5358.92 / 5408.09 | 4353.9 / 4406.9 | 4341.38 / 4480.78 | 3345.37 / 3560.54 | 1.3x [1.2–1.35] | 1.3x [1.2–1.34] |

- `before` cannot reliably tick a box in a cross-site iframe. `v2_background_article` fails on every other build because of the hidden-tab scroll bug below.
- **Neon beats this build by 5 to 11% on `v2_page_wizard`.** Neon sent mouse press and release without waiting for each other; the review made that opt-in as unsafe. Live with the opt-in switched on takes 239 ms against Neon's 240 and live's 255 (n=25), so this is the price of the safety fix. I left it alone.

## With thinking time between calls

2.5 s idle before each call, as a real agent leaves. Every stage is roughly twice as slow (cold caches), so ratios shrink.

| Operation | n | live | mine | vs live | vs neon |
|---|---|---|---|---|---|
| `click` | 10 | 21.69 / 30.9 | 8.76 / 14.86 | 2.48x [1.5–4.89] | - |
| `screenshot` | 10 | 85.8 / 104.73 | 60.08 / 86.09 | 1.43x [1.1–2.2] | - |
| `observe` | 10 | 11.12 / 16.92 | 11.71 / 13.25 | 0.95x [0.72–1.47] | - |
| `a_click` | 10 | 14.18 / 24.91 | 15.69 / 22.96 | 0.9x [0.47–1.74] | - |

Two real sites, one read-only visit per build, analytics blocked: `navigate` took 636 -> 534 ms on rajeevg.com and 637 -> 592 ms on paidmediadecoded.com, with identical text, images and title at return and 2.5 s later. **Expect about 1.1x on real pages, not the 4x of a fast local page.**

## Where the time goes, and the floor

Median of 12 calls per operation. `http` = client, HTTP and daemon; `link` = daemon to extension and back (for `navigate` this includes the daemon waiting for the page to settle; for photo screenshots, moving megabytes); `ext` = the extension's own JavaScript; `Chromium` = browser calls. Stage shares sum to 90-110% on live and 88-114% on mine; the outliers are calls of about 1 ms, where 0.1 ms of rounding is 10%.

| Operation | live total | mine total | http | link | ext | Chromium | sum | trips live -> mine | Floor, ms |
|---|---|---|---|---|---|---|---|---|---|
| `click` | 14.01 | 1.26 | 0.21 | 0.45 | 0 | 0.6 | 100% | 7 -> 2 | about 1.2: two trips (0.4), one page question, press and release |
| `navigate` | 508.9 | 118.18 | 0.39 | 108.42 | 0.1 | 8.95 | 99.7% | 3 -> 6 | about 110: page load (10) plus the 100 ms of quiet that proves it settled |
| `screenshot` | 64.1 | 56.12 | 0.68 | 2.84 | 0.2 | 52.35 | 99.9% | 1 -> 1 | about 50: Chromium draws about three frames even for a 10-pixel picture |
| `photo_shot` | 792.17 | 190.65 | 3.14 | 56.97 | 1 | 129.7 | 100.1% | 1 -> 1 | about 50 plus encoding: 130 of the 191 is capture, 57 moving 5.8 MB |
| `observe_shot` | 102.35 | 102.26 | 0.76 | 3.06 | 0.25 | 98.25 | 100.1% | 1 -> 1 | about 65: one waited frame plus the capture |
| `a_frame_same` | 80.63 | 15.03 | 0.3 | 0.44 | 0.45 | 13.75 | 99.4% | 1 -> 1 | about 12: the pointer reaches a frame at the next drawn frame, plus the snapshot |
| `a_frame_cross` | 64.08 | 30.97 | 0.31 | 0.45 | 0.4 | 29.75 | 99.8% | 1 -> 1 | about 28: two frames, the click passes through another process |
| `a_scroll` | 47.75 | 47.54 | 0.33 | 0.47 | 0.45 | 46.35 | 100.1% | 1 -> 1 | about 45: the page moves 36-37 ms after a real wheel event, plus set-up and the snapshot |
| `a_hover` | 20.18 | 19.05 | 0.4 | 0.49 | 0.45 | 17.7 | 99.9% | 1 -> 1 | about 18: the pointer move is delivered with the next frame |
| `a_click` | 4.22 | 4.11 | 0.3 | 0.37 | 0.4 | 3 | 99% | 1 -> 1 | about 4: 3 of it is Chromium, mostly the returned snapshot |
| `observe` | 2.99 | 3.06 | 0.25 | 0.36 | 0.3 | 2.05 | 96.7% | 1 -> 1 | about 3: 2 of it is Chromium's accessibility tree |
| `large_observe` | 400.97 | 404.06 | 0.44 | 0.87 | 47 | 350.1 | 98.6% | 1 -> 1 | about 350: Chromium's accessibility tree for 23,000 nodes |
| `large_click_role` | 801.06 | 473.23 | 0.47 | 0.8 | 50.3 | 423.3 | 100.3% | 1 -> 1 | about 350: the snapshot returned after the click |
| `eval` | 0.89 | 1.01 | 0.29 | 0.37 | 0.05 | 0.3 | 100% | 1 -> 1 | about 0.9: one HTTP call and one trip |

- `wait` floor is about 1 ms (page notices, one trip back); this build takes 2.2.
- `observe_shot` lands on 70 or 100 ms depending on how a browser launch's display clock lines up; this trace hit the slow side on both builds. Pooled over five launches it is 101 -> 72.
- `navigate`: the 100 ms of required quiet is a safety choice, not physics. A shorter one would be faster and would return early on pages that render in bursts.
- CLI: starting Node is 15.5 ms of a 30 ms call and cannot go; about 7 ms is loading our own code and built-ins; the relay call is the rest.

## What worked

One idea per commit. Dev-bench medians at the time of the commit, live -> after.

| Commit | Idea | Effect, ms |
|---|---|---|
| a6c6ac5 | Chromium's fast lossless PNG encoder on every default route; MCP re-compresses only images over 5 MB | photo page 787 -> 214, full page 167 -> 113 |
| 503b9d6 | Screenshot mode waits one frame, since the capture draws another | 105 -> 69 |
| a62d4d9 | `navigate` returns when load, network and DOM have settled; the old blind 500 ms is now the ceiling | 510 -> 122 |
| f51624a | A direct `wait` is told by the page, polling kept underneath | 48.7 -> 2.7 |
| 82e0219 | **Structural 1:** ordered command lists run inside the extension, which removes the per-step link stage | click 12.5 -> 1.4 |
| 2a110c0 | An iframe is clicked once it provably receives input there, instead of after about five frames | same-site 84 -> 16, cross-site 66 -> 36 |
| 0cba405, c345c30 | **Structural 2:** role targets on big pages ask Chromium for that role, which removes the full-tree stage for finding the target | 856 -> 497 |
| eaf0128 | Role and ref waits look again the moment the page changes | 34.3 -> 9.7 |
| ea43000 | CLI talks to the local relay over a bare socket; loading `node:http` cost 10 ms per command | read 39 -> 31, eval 36 -> 27 |

0cba405 on its own fails one unit test (an odd reply to its page-size probe). c345c30 fixes it; keep them together.

## Real bugs found

Fixed here, each with a regression test:

1. **Background scroll reported success without moving.** This is the "position 0" report, and it is a real bug. On pages with smooth scrolling the relay only started an animation, and a hidden tab never runs it. (965c385)
2. **Clicks in a new same-site iframe landed on the main page and still reported success.** If the iframe appeared after the last read, live got 1 of 100 right; this build 100 of 100. (2a110c0)
3. Direct `scroll` placed a non-numeric `amount` into the page script. It is now rejected. (2a110c0)

Found, not fixed, because they are not about speed. All are the same on live:

- `/api/tabs` keeps the address and title a tab had when it was attached, even after it navigates.
- `browser_exec` / `browser-relay exec` does not work on Node 26: `runtime-worker.js` uses a private Node field that is gone. Eight unit tests fail there on live too, and two browser tests here (50 of 52). Node 26 is the default `node` in this Mac's shell, so `exec` is probably broken there today.
- `/api/type` with `clear` does nothing on macOS (it sends Ctrl+A).
- `/api/type` with `submit` and direct `key Enter` do not submit real forms.
- From reading the code only: direct double click sends one press, and scaled iframes get wrong offsets.

## No gain and regressions

- **No real change:** `tabs`, `eval`, `type`, `key`, `scroll`, `read`, `observe`, main-page `a_*` actions, `a_hover`, `a_scroll`, `a_navigate`, `large_observe`, hidden-tab reads and actions, `tab_open_close`. Most were already within about 1 ms of their floor on live. `large_observe` is not: it is slow, and it is Chromium's cost.
- **Slightly slower:** `observe` 3.83 -> 3.98 ms (0.96x [0.93-1.00], 300 samples each over five launches, `results/check-observe.json`). `a_click_ref` looked 8% slower in one launch and was level in the same recheck (0.99x [0.97-1.02]). `mcp_observe` measured 0.89x in one launch and was not rechecked separately; it is `observe` plus the MCP wrapper.
- **Bigger pictures:** fast encoding makes PNG files about a third larger on photographic pages (5.7 -> 7.7 MB of base64). CLI and HTTP callers get the larger file.
- Against Neon, main-page actions are 4 to 9% (0.2 to 0.5 ms) slower, and live is within 0.5 ms of Neon too. For clicks, the reason is that Neon did not wait for each mouse reply.
- `screenshot` varies a lot by browser launch (live 64 to 119 ms, mine 47 to 87), so its interval includes 1x. Mine was faster in all five launches.

## Tried and dropped

- Watching for the scroll from before the wheel event: 48 -> 55 ms. The page itself needs two frames.
- Sharing ancestor chains while building the snapshot: identical output on 120 of 120 reads, 1.01x [0.99-1.02]. One browser test hung once while it was in place; 140 repeats without it did not.
- No frame wait at all before a screenshot: showed the previous picture 40 times out of 40 in one launch mode.
- `Accessibility.enable` to keep the tree warm: 385 -> 372 ms on the large page, within noise.
- WebP capture is slower; JPEG loses pixels. Asking for one role on small pages is slower (7 -> 15.6 ms) and never answers in a hidden tab. Node start-up flags: nothing.
- Event-driven readiness for the grouped `navigate` action: 25.6 -> 25.5 ms. Chromium's own navigation is 17 of 18 ms.
- Not tried, with reasons: `captureVisibleTab` is limited to two calls a second and only sees the active tab; a mirror of the accessibility tree kept from change events cannot prove it is current; reading the tree in pieces can mix two page states.

## Risks: what to attack first

1. **`navigate` can now return early** on a page that loads, stays completely silent for more than 100 ms, then renders from a timer. Late requests, half-sent bodies, redirects and busy pages are covered by tests; silence cannot be told apart from done. A follow-up `wait` is the remedy.
2. **Iframe clicks** no longer wait for frames after the click once the pointer is proven to arrive, so a page that reacts a frame later may not show in the returned snapshot. Without proof, the old waits still apply.
3. **Role query** (visible pages with 400+ elements): match counts equal a full read on 14 fixture pages and over 20 roles, but real pages have stranger trees. It falls back to the full read when hidden, late or refused.
4. **`cdp-sequence`** is a new message. Each step goes through the same handler as before, so lease checks and wake-up are the same. An older extension gets the old step-by-step path.
5. **The CLI's own small HTTP client.** Only for plain `http` to this machine. Cut-off, chunked and non-HTTP replies are errors.
6. **Screenshots of a render three or more frames away** are no longer covered in `observe` screenshot mode. Two frames still are.

Defaults are unchanged: `fastPath`, `/api/batch`, `/ws`, replay and the adaptive planner stay off. No origin, JSON, lease, cancellation, ambiguity or wait check was removed, and the six blocker suites pass.

## Tests

Final code: unit 227 tests, 203 pass, 0 fail, 24 skipped (they are the browser tests, run separately). Real-extension browser suite 52 of 52. Both on Node 24.14. Also Node 22.24: 203 pass. Node 26: the 8 failures described above, the same as live. Node 18: 31 failures against live's 30. The extra one is my new browser test file, which cannot load: the test tools need Node 20 or later, so 18 is unproven for both.

`tests/runtime.test.mjs` "runtime timeout requests cancellation" failed once while the browser suites ran beside it. It allows 200 ms, was not touched here, and passes alone.

## One slip

At 18:48 UTC on 22 December, my MCP bench reached the live relay on port 18795, because the MCP server reads only `BROWSER_RELAY_URL` and I had not set it. The live log shows 36 failed calls, for tab ids that exist only in my test browsers, and 3 session-stop calls. No page was read or touched. The bench now always sets the address and refuses to start against a relay it does not own. Later log checks show nothing more.

## Reproduce

```sh
# Use Node 20 to 24. Node 26 fails the exec tests, on live as well.
npm ci
L="lockf -k /tmp/m5-browser.lock"
node --test                                               # unit
$L node scripts/run-browser-tests.mjs                     # real extension, about a minute
$L node bench/opus56/run-ops.mjs --runs 30 --out ops.json # four builds; --only click,wait_overshoot for a part
$L node bench/opus56/run-heldout.mjs --rtts 0 --runs 15 --out heldout.json
$L node bench/opus56/trace.mjs --build mine --out trace.json
$L node bench/opus56/run-ops.mjs --builds live,mine --pause 2500 --runs 10 --only click,screenshot
$L node bench/opus56/same-reads.mjs                       # reads identical to live
node bench/opus56/table.mjs final-ops.json                # print any result file
node bench/opus56/table.mjs merge out.json a.json b.json  # pool several launches
```

`mine` is the working tree; the other builds are exported from git into temporary folders. Each build gets its own Chromium, profile and port. Raw samples are in `bench/opus56/results/`: `final-ops`, `final-heldout`, `final-paced`, `check-observe`, `trace-live`, `trace-mine`; `base-a` and `base-b` are the baselines taken before any change. In `final-ops`, `cli_screenshot` is pooled over four launches rather than five: in the first, two builds had no folder to write the picture to.
