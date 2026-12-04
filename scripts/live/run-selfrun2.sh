#!/bin/bash
# Self-run #2: the requirement touches the pipeline's own reporting, so verify must pass before merge.
cd "$HOME/experiments/selfrun" || exit 1
tmux kill-session -t sr 2>/dev/null
tmux new-session -d -s sr -x 220 -y 50
sleep 2
tmux send-keys -t sr "cd $HOME/experiments/selfrun && pi" Enter
sleep 16
start=$(date +%s)
tmux send-keys -t sr "/pipe new Add a pure function stallNote(state: RunState, now: number): string to src/program/runtime.ts. It returns an empty string when the run is fresh, and when stale(state, tickBudgetMs, now) is true it returns a short note of the form STALLED: no tick for <t>, where <t> is the gap in minutes rendered by formatMinutes. Cover it with tests in tests/config.test.ts." Enter
run=""
st=running
for i in $(seq 1 150); do
  sleep 10
  run=$(ls -t .pi/pipe/runs 2>/dev/null | head -1)
  [ -z "$run" ] && continue
  st=$(python3 "$HOME/pi-orchestrator/scripts/eval-status.py" ".pi/pipe/runs/$run/state.json" 2>/dev/null || echo running)
  [ "$st" != running ] && break
done
echo "status=$st elapsed=$(( $(date +%s) - start ))s run=$run"
