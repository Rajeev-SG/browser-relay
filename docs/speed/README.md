# Speed measurements

Section 1 compares this version with the original, for single commands and for
whole jobs. Section 2 is one later step inside that gain, measured separately.
Do not add or multiply any of these figures together.

## 1. Whole jobs: original 1.5.4 against 1.5.4-rg.8

Data: [cumulative-public.json](cumulative-public.json), recorded 23 December 2026.
`jobs.runs` holds the 36 model runs.

- **Original:** [reliefeai/browser-relay 1.5.4](https://github.com/reliefeai/browser-relay/commit/973434b)
  (973434b). **This version:** 1.5.4-rg.8 (ea6ab55). Neither was changed for the test.
- Claude Code, headless, with Claude Sonnet 5.6, on top of a conversation of
  about 152,000 tokens. Each build used its own relay, extension, command line
  and agent guide, so the figure covers all of them.
- A fresh relay and throwaway Chromium 153 for each run, one at a time, order
  alternated, Node 26, one Apple M5 Pro Mac.
- Six jobs: four local pages and two public scraping-practice sites. Three runs
  each. The figure is the median per job, summed over the six. What would be
  measured and how it would be scored was fixed before scoring.
- The test copy of the extension was added to rg.8's allowed list, and agents
  were blocked from install and service commands in both builds.

| Job | Original | This version | Faster by |
| --- | --- | --- | --- |
| Fill a five-step form | 67.5 s | 33.0 s | 2.05x |
| Search and page through results | 20.5 s | 18.2 s | 1.13x |
| Compare books across pages | 43.8 s | 15.8 s | 2.78x |
| Filter a dashboard | 60.9 s | 34.5 s | 1.77x |
| Slow and covered buttons | 48.8 s | 29.8 s | 1.64x |
| A surprise dialog, a long page | 32.8 s | 25.1 s | 1.31x |
| **All six** | **274.4 s** | **156.4 s** | **1.75x** |

All 36 runs gave the right answer. The 95% range for the gain is 1.6x to 2.0x.

Limits: one model and one machine; rg.8's final choices were made after seeing
results on these jobs, so they are not unseen tests for it.

Recompute it:

```bash
uv run python -c '
import json, statistics as st
R = json.load(open("docs/speed/cumulative-public.json"))["jobs"]["runs"]
for build in ("upstream", "rg8"):
    rows = [r for r in R if r["build"] == build]
    meds = [st.median(r["seconds"] for r in rows if r["task"] == t) for t in {r["task"] for r in rows}]
    print(build, len(rows), sum(r["right"] for r in rows), f"{sum(meds):.2f}")
'
```

### Single operations and held-out tasks, no model

**Browser commands run 3.7x faster on average than the original**: the geometric
mean of the speed-up over the 49 operations in `operationsWithFreshTabReruns`.
The median command is 2.06x faster. A few very large wins on tabs that are not
in front, where the original takes 1 to 2 seconds, raise the average. These are
single commands, not whole jobs. The file also holds `operations` (the first
run, before the re-timing) and `heldoutTasks`.

```bash
uv run python -c '
import json, math, statistics as st
I = json.load(open("docs/speed/cumulative-public.json"))["operationsWithFreshTabReruns"]["items"]
r = [i["upstream"]["medianMs"] / i["rg8"]["medianMs"] for i in I]
print(len(r), f"{math.exp(sum(map(math.log, r)) / len(r)):.2f}", f"{st.median(r):.2f}")
'
```

- Nine operations failed on the original only because it refuses simple commands
  on a tab an earlier step had read. They were timed again on a fresh tab, for
  both builds.
- Clicking inside a frame from another site is slower: 63.5 ms against 50.5.
- `type_clear_submit` is not like for like. The original pressed Enter without
  submitting the form. This version submits it (checked on both builds with a
  form that counts submits: 0 of 10 against 10 of 10). The benchmark only looked
  for the key press, on a page the submit then reloaded, hence 24 of 30.

## 2. The latest step: previous build against the several-steps build

Data: [agent-runs.csv](agent-runs.csv), 108 runs, recorded 23 December 2026.
Harness and tasks:
[bench/anyjob](https://github.com/Rajeev-SG/browser-relay/blob/a3bdf9bfce30a4560eeec3571fa9773bcc7ffc50/bench/anyjob/tasks.mjs).

- **Before:** 1.5.4-rg.6, this project's previous build, with its agent guide.
- **After:** the build that became 1.5.4-rg.8, with the new agent guide. Security
  checks and two fixes to `repeat` were added afterwards; the timings were not
  repeated. One unscored pass of the six tasks with each model on the near-final
  build got 12 of 12 right.
- A third build (`without-looking`) was also run and not shipped.
- Claude Code, headless, with Claude Opus 5.6 or Claude Sonnet 5.6, on top of a
  conversation of about 152,000 tokens. A fresh relay and throwaway browser for
  each run, one Apple silicon Mac, no permission prompts, no other tools.
- Six tasks: four local pages and two public scraping-practice sites.
- Three runs of each task. The figure is the median per task, summed over the six.

| Model | Previous | Several steps | Faster by | Model turns (median) |
| --- | --- | --- | --- | --- |
| Opus 5.6 | 220.1 s | 158.0 s | 1.39x | 11.5 → 7 |
| Sonnet 5.6 | 204.7 s | 142.1 s | 1.44x | 12 → 8 |

Recompute it:

```bash
uv run python -c '
import csv, statistics as st
R = list(csv.DictReader(open("docs/speed/agent-runs.csv")))
for model in ("Claude Opus 5.6", "Claude Sonnet 5.6"):
    for build in ("previous", "several-steps ("):
        rows = [r for r in R if r["model"] == model and r["build"].startswith(build)]
        meds = [st.median(float(r["seconds"]) for r in rows if r["task"] == t) for t in {r["task"] for r in rows}]
        print(model, build, len(rows), round(sum(meds), 1))
'
```
