#!/bin/bash
# Run the pipeline over a task list, one fresh repo each, and record what actually happened.
# usage: scripts/eval.sh [tasks.tsv] [results.tsv]
set -u
BASE="${EVAL_BASE:-$HOME/repos/eval-base}"
TASKS="${1:-$HOME/pi-orchestrator/eval/tasks.tsv}"
CFG="${EVAL_CFG:-$HOME/pi-orchestrator/eval/ts-config.json}"
OUT="${2:-$HOME/eval-results.tsv}"
: > "$OUT"
while IFS=$'\t' read -r id requirement check; do
  case "${id:-}" in ''|'#'*) continue ;; esac
  repo="$HOME/repos/eval-$id"
  rm -rf "$repo"
  git clone -q "$BASE" "$repo" || { echo "$id clone-failed"; continue; }
  cd "$repo" || exit 1
  # .pi is ignored in the base repo: the profile and the project scripts must be copied in by hand.
  mkdir -p .pi/pipe
  cp "$CFG" .pi/pipe/config.json
  npm install --silent >/dev/null 2>&1
  tmux kill-session -t ev 2>/dev/null
  tmux new-session -d -s ev -x 200 -y 50
  sleep 2
  tmux send-keys -t ev "cd $repo && pi" Enter
  sleep 16
  start=$(date +%s)
  tmux send-keys -t ev "/pipe new $requirement" Enter
  run=""
  status=running
  for _ in $(seq 1 60); do
    sleep 10
    run=$(ls -t .pi/pipe/runs 2>/dev/null | head -1)
    [ -z "$run" ] && continue
    status=$(python3 -c "import json;print(json.load(open('.pi/pipe/runs/$run/state.json'))['status'])" 2>/dev/null || echo running)
    case "$status" in done|failed|cancelled) break ;; esac
  done
  elapsed=$(( $(date +%s) - start ))
  ticks=$(python3 -c "import json;print(json.load(open('.pi/pipe/runs/$run/state.json'))['ticks'])" 2>/dev/null || echo 0)
  if eval "$check" >/dev/null 2>&1; then ok=pass; else ok=fail; fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$ok" "$status" "$ticks" "$elapsed" >> "$OUT"
  echo "$id $ok $status ticks=$ticks ${elapsed}s"
  tmux kill-session -t ev 2>/dev/null
done < "$TASKS"
echo "results: $OUT"
