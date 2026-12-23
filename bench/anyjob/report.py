# uv run python -I report.py results/runs.jsonl
import json, sys, statistics as st, collections, re
rows = [json.loads(l) for l in open(sys.argv[1])]
by = collections.defaultdict(list)
for r in rows: by[r["arm"]].append(r)
tasks = ["long-form","hockey-search","books-compare","dashboard","slow-rooms","subscriptions"]
med = lambda v: st.median(v) if v else float("nan")
print("arm | n | median s | right | false | outside | turns | worker turns | cmds | looks | s/turn | delegated | errors")
for a, v in by.items():
    print(a, len(v), round(med([r["wallMs"]/1000 for r in v]),1), sum(r["correct"] for r in v), sum(r["falseSuccess"] for r in v), sum(bool(r["outside"]) for r in v),
      med([r["turns"] for r in v]), med([r["workerTurns"] for r in v]), med([r["commands"] for r in v]), round(st.mean([r["looks"] for r in v]),1),
      round(sum(r["apiMs"] or 0 for r in v)/1000/max(1,sum(r["turns"] for r in v)),2), sum(r["delegated"] for r in v), sum(r["outcome"]!="done" for r in v), sep=" | ")
print("\ntask medians (s)")
for a, v in by.items():
    print(a, [round(med([r["wallMs"]/1000 for r in v if r["task"]==t]),1) for t in tasks])
print("\nspeed-up, median and per task")
for arm in by:
    model = arm.split("-")[1]
    for size in ["big","small"]:
        b = by.get(f"base-{model}-{size}")
        if not b or arm.startswith("base"): continue
        per = [round(med([r["wallMs"] for r in b if r["task"]==t])/med([r["wallMs"] for r in by[arm] if r["task"]==t]),2) for t in tasks]
        print(arm, "vs", size, round(med([r["wallMs"] for r in b])/med([r["wallMs"] for r in by[arm]]),2), per)
for m in ["opus","sonnet"]:
    print("conversation size", m, round(med([r["wallMs"] for r in by[f"base-{m}-big"]])/med([r["wallMs"] for r in by[f"base-{m}-small"]]),2))
# Time shares: model, waiting on tools
print("\nmean wall s, model api s, turns")
for a, v in by.items():
    print(a, round(st.mean(r["wallMs"] for r in v)/1000,1), round(st.mean(r["apiMs"] or 0 for r in v)/1000,1), round(st.mean(r["turns"] for r in v),1), "blocked", sum(r["blocked"] for r in v), "models", sorted({m for r in v for m in r["models"]}))
for r in rows:
    if not r["correct"]: print("BAD", r["arm"], r["task"], r["run"], r["outcome"], r["wallMs"]/1000, str(r["answer"])[:300])
