"""One word for the harness: done, failed, cancelled, settled (every item parked) or running."""
import json
import sys

TERMINAL = {"done", "failed", "cancelled", "escalated", "blocked"}
try:
    state = json.load(open(sys.argv[1]))
except Exception:
    print("running")
    raise SystemExit

status = state.get("status")
items = state.get("items") or []
if status in ("done", "failed", "cancelled"):
    print(status)
elif items and all(i.get("status") in TERMINAL or i.get("blockedBy") for i in items):
    # The run stays "active" while an item waits for a person; the item is what decided. An item parked
    # on a question keeps its stage name in "status", so the question is the parked signal, not the stage.
    print("settled")
else:
    print("running")
