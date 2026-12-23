# Speed measurements

Two separate comparisons. Do not multiply one by the other: they measure
different things on different builds. Neither compares against upstream 1.5.4
itself.

## 1. Whole jobs done by a model: previous build against the several-steps build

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

## 2. Single operations with no model: first fork build against a later build

Data: [single-operations.csv](single-operations.csv), medians in milliseconds.

- **Before:** 1.5.4-rg.2, the first build of this project: upstream 1.5.4 plus
  the tab-session features. It has no speed changes.
- **After:** an intermediate build from the speed work, before later fixes and
  security checks. Not the exact build that ships.
- 12 to 78 timed calls per operation, Chromium 153, one Apple silicon Mac.

These are thousandths of a second. A model takes seconds per turn, so most of
them are hard to notice in a whole job. Method and full tables:
[OPUS56.md](../moonshot/OPUS56.md).
