"""Tables from the recorded runs: uv run python bench/pilot/report.py"""
import json, statistics as st
from pathlib import Path

HERE = Path(__file__).parent / "results"
TASKS = ["wizard40", "v2_page_wizard", "v2_direct_ticket"]
ARMS = ["A", "B", "B2", "C", "E", "E2", "F"]
LEAD_TURN = 4.5  # seconds per check-in with the big model


def load(arm):
    path = HERE / f"{arm}.jsonl"
    return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []


med = lambda xs: st.median(xs) if xs else None
fmt = lambda x, d=1: "-" if x is None else f"{x:.{d}f}"
A = {t: med([r["wallMs"] / 1000 for r in load("A") if r["task"] == t]) for t in TASKS}

print("arm task              correct  asks  med_s  med_s(correct)  A/arm  +checkins_s  A/arm+ci  steps  step_ms  model_ms  acts/turn")
for arm in ARMS:
    rows = load(arm)
    steps_all = []
    for t in TASKS:
        g = [r for r in rows if r["task"] == t]
        if not g:
            continue
        wall = med([r["wallMs"] / 1000 for r in g])
        good = med([r["wallMs"] / 1000 for r in g if r["correct"]])
        asks = sum(r["outcome"] == "ask" for r in g)
        ci = med([r["wallMs"] / 1000 + LEAD_TURN * (r["outcome"] == "ask") for r in g])
        s = [x for r in g for x in r.get("steps", [])]
        steps_all += s
        acts = sum(x.get("actions", 1) for x in s) / len(s) if s else None
        print(f"{arm:3} {t:17} {sum(r['correct'] for r in g):2}/{len(g):<4} {asks:4}  {fmt(wall):>5}  {fmt(good):>10}     {fmt(A[t] / wall if A[t] else None, 2):>5}  {fmt(ci):>8}     {fmt(A[t] / ci if A[t] else None, 2):>5}   {fmt(med([len(r['steps']) for r in g if 'steps' in r]), 0):>4}  {fmt(med([x.get('ms', 0) for x in s]), 0):>6}  {fmt(med([x['modelMs'] for x in s]), 0):>6}    {fmt(acts, 2)}")
    if rows:
        cost = sum(x.get("cost", 0) or 0 for r in rows for x in r.get("steps", [])) + sum(r.get("costUSD", 0) or 0 for r in rows)
        print(f"{arm:3} ALL: correct {sum(r['correct'] for r in rows)}/{len(rows)}; median step {fmt(med([x.get('ms', 0) for x in steps_all]), 0)} ms; median model {fmt(med([x['modelMs'] for x in steps_all]), 0)} ms; refused {sum(r.get('refused', 0) for r in rows)}; cost ${cost:.4f}; in/out tokens per run median {fmt(med([sum(x.get('inTok') or 0 for x in r['steps']) if 'steps' in r else r['inTok'] for r in rows]), 0)}/{fmt(med([sum(x.get('outTok') or 0 for x in r['steps']) if 'steps' in r else r['outTok'] for r in rows]), 0)}")
    for r in rows:
        if not r["correct"]:
            print(f"    FAIL {r['task']} #{r['run']} {r['outcome']}: {str(r.get('answer'))[:200]} | state {str(r.get('shown'))[:80]}")

for name in ["openrouter", "openai"]:
    p = HERE / f"{name}-cost.jsonl"
    if p.exists():
        print(name, "spent $%.4f" % json.loads(p.read_text().splitlines()[-1])["total"])
