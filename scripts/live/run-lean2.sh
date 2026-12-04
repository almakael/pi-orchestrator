#!/bin/bash
# A second Lean run, now that the formatter gate is mandatory and corrects what it finds.
cd "$HOME/pi-orchestrator/fixtures/lean-demo" || exit 1
tmux kill-session -t ln 2>/dev/null
tmux new-session -d -s ln -x 200 -y 50
sleep 2
tmux send-keys -t ln "cd $HOME/pi-orchestrator/fixtures/lean-demo && pi" Enter
sleep 16
start=$(date +%s)
tmux send-keys -t ln "/pipe new Prove that 2 divides n^2 + n for every natural n." Enter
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
