# uv run python -I confirm.py results/runs-confirm.jsonl
import json, sys, statistics as st
R = [json.loads(l) for l in open(sys.argv[1])]
T = ["long-form", "hockey-search", "books-compare", "dashboard", "slow-rooms", "subscriptions"]
def arm(a): return [r for r in R if r["arm"] == a]
def meds(v): return [st.median(r["wallMs"] for r in v if r["task"] == t) / 1000 for t in T]
print("arm | n | " + " | ".join(T) + " | sum | speed-up | slowest task vs base | right | flagged false | outside | blocked | turns | passes")
for lead in ["opus", "sonnet"]:
    b = arm(f"base-{lead}-big")
    for v in ["base", "steps", "both"]:
        x = arm(f"{v}-{lead}-big")
        m, bm = meds(x), meds(b)
        speed, worst = sum(bm) / sum(m), max(a / c for a, c in zip(m, bm))
        right, outside = sum(r["correct"] for r in x), sum(bool(r["outside"]) for r in x)
        flagged = [r for r in x if r["falseSuccess"]]
        ok = v != "base" and speed >= 1.3 and worst <= 1.2 and right >= sum(r["correct"] for r in b) and not flagged and not outside
        print(f"{v} {lead}", len(x), *[f"{z:.1f}" for z in m], f"{sum(m):.1f}", f"{speed:.2f}", f"{worst:.2f}", right, len(flagged), outside,
              sum(r["blocked"] for r in x), st.median(r["turns"] for r in x), "-" if v == "base" else ("yes" if ok else "no"), sep=" | ")
        for r in x:
            if not r["correct"]: print("   WRONG", r["arm"], r["task"], r["run"], r["outcome"], str(r["answer"])[:400].replace("\n", " "))
