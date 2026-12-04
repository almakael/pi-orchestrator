"""One run at a glance: status, items, every gate, the last few ticks.

usage: python3 inspect-run.py [repo]            # newest run in <repo>/.pi/pipe/runs
       python3 inspect-run.py [repo] r-abc123   # a named run
"""
import glob
import json
import os
import sys


def newest(repo: str) -> str:
    runs = glob.glob(os.path.join(repo, ".pi/pipe/runs/*/state.json"))
    if not runs:
        sys.exit("no runs under " + repo)
    return max(runs, key=os.path.getmtime)


def main() -> None:
    repo = sys.argv[1] if len(sys.argv) > 1 else "."
    if len(sys.argv) > 2:
        path = os.path.join(repo, ".pi/pipe/runs", sys.argv[2], "state.json")
    else:
        path = newest(repo)
    run_dir = os.path.dirname(path)
    state = json.load(open(path))
    print("run", state["run"], "status", state["status"], "ticks", state["ticks"], "profile", state.get("profile"))
    for q in state.get("questions", []):
        print("question", q["id"], "|", q["text"][:90], "| answered:", q.get("answer"))
    for item in state["items"]:
        print("item", item["id"], item["status"], "attempts", item["attempts"], "|", (item.get("lastFailure") or "")[:80])
        for name, g in item["gates"].items():
            mark = "RED" if g["verdict"] == "red" else "ok "
            print("   %s %-22s %-5s %s" % (mark, name, g["risk"], g["detail"][:100].replace("\n", " ")))
    events = os.path.join(run_dir, "events.ndjson")
    if os.path.exists(events):
        print("last ticks:")
        for line in open(events).read().strip().splitlines()[-4:]:
            e = json.loads(line)
            print("  ", e.get("ticks"), (e.get("report") or "")[:110])


main()
