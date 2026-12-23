# Where the time goes, from each run's events: command time (call to result) and
# the rest, plus the delegation overhead.
import json, sys, statistics as st, collections
rows = [json.loads(l) for l in open(sys.argv[1])]
by = collections.defaultdict(list)
for r in rows:
    ev = r["events"]; tool = 0; open_ = None
    for e in ev:
        if e.get("call") == "Bash": open_ = e["at"]
        elif "result" in e and open_ is not None: tool += e["at"] - open_; open_ = None
    w = [e for e in ev if e["worker"]]
    before = w[0]["at"] if w else None
    after = r["wallMs"] - w[-1]["at"] if w else None
    by[r["arm"]].append((r["wallMs"], tool, before, after))
for a, v in by.items():
    out = [a, "wall", round(st.mean(x[0] for x in v)/1000,1), "commands", round(st.mean(x[1] for x in v)/1000,1)]
    if v[0][2] is not None: out += ["to first worker call", round(st.mean(x[2] for x in v if x[2] is not None)/1000,1), "after worker's last", round(st.mean(x[3] for x in v if x[3] is not None)/1000,1)]
    print(*out)
blocked = collections.Counter()
for r in rows:
    prev = ""
    for e in r["events"]:
        if "call" in e: prev = e.get("input","")
        if e.get("error") and "bench guard" in e.get("result",""): print("BLOCKED", r["arm"], r["task"], prev[:200].replace("\n"," "))
print("session_expired runs", [(r["arm"], r["task"], r["run"], r["correct"]) for r in rows if any("session_expired" in e.get("result","") for e in r["events"])][:30])
