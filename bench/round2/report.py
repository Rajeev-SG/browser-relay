"""Tables for ROUND2-RESULT.md from results/runs.jsonl. uv run python report.py"""
import json
from pathlib import Path
from statistics import median

here = Path(__file__).parent / "results"
rows = [json.loads(line) for line in (here / "runs.jsonl").read_text().splitlines()]
tasks = ["govuk-search", "datagov-paging", "python-docs", "arduino-compare", "alpine-filter"]
of = lambda arm, task=None: [r for r in rows if r["arm"] == arm and (task is None or r["task"] == task)]
secs = lambda rs: median(r["wallMs"] for r in rs) / 1000 if rs else float("nan")

print("runs", len(rows), "max load", max(r["load"] for r in rows))
for arm in ["A", "G1", "G2", "G3"]:
    rs = of(arm)
    print(arm, "right", sum(r["correct"] for r in rs), "/", len(rs),
          "false success", sum(r["falseSuccess"] for r in rs),
          "runs with false done", sum(r["falseDone"] for r in rs),
          "violations", sum(len(r.get("violations", [])) for r in rs),
          "refused", sum(r.get("refused", 0) for r in rs),
          "outcomes", {o: sum(r["outcome"] == o for r in rs) for o in {r["outcome"] for r in rs}})
print("\ntask | A | A at 4.5 s/turn (est) | G1 | G2 | G3   (median s, right/n, speed-up)")
for t in tasks:
    a = of("A", t)
    cells = [f"{secs(a):.1f} ({sum(r['correct'] for r in a)}/{len(a)}, {median(r.get('turns') or 0 for r in a):.0f} turns)",
             f"{median(r.get('turns') or 0 for r in a) * 4.5:.0f}"]
    for arm in ["G1", "G2", "G3"]:
        rs = of(arm, t)
        if rs:
            cells.append(f"{secs(rs):.1f} ({sum(r['correct'] for r in rs)}/{len(rs)}) x{secs(a) / secs(rs):.2f} "
                         f"[lead {median(r['leadMs'] for r in rs) / 1000:.1f}, steps {median(len(r['steps']) for r in rs):.0f}]")
    print(t, "|", " | ".join(cells))

steps = {arm: [s for r in of(arm) for s in r["steps"] if "decisionMs" in s] for arm in ["G1", "G2", "G3"]}
for arm, s in steps.items():
    if s:
        print(arm, "median decision ms", round(median(x["decisionMs"] for x in s)), "hosts", {x.get("provider") for x in s})
print("A median ms per turn", round(median(r["wallMs"] / r["turns"] for r in of("A") if r.get("turns"))))
cost = [json.loads(line) for line in (here / "openrouter-cost.jsonl").read_text().splitlines()]
print("OpenRouter total $", round(sum(c["cost"] for c in cost), 4))
