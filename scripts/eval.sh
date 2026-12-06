#!/bin/bash
# Run the pipeline over a task list, one fresh repo each, and record what actually happened.
# usage: scripts/eval.sh [tasks.tsv] [results.tsv]
set -u
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# The base is a throwaway project, not a working copy: keep it out of where real repositories live.
BASE="${EVAL_BASE:-$HOME/.cache/pipe-eval/base}"
WORK="${EVAL_WORK:-${BASE%/base}}"
TASKS="${1:-$HOME/pi-orchestrator/eval/tasks.tsv}"
CFG="${EVAL_CFG:-$HOME/pi-orchestrator/eval/ts-config.json}"
OUT="${2:-$HOME/eval-results.tsv}"
: > "$OUT"
while IFS=$'\t' read -r id requirement check expect; do
  expect="${expect:-done}"
  case "${id:-}" in ''|'#'*) continue ;; esac
  repo="$WORK/eval-$id"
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
  # 20 minutes: a task that needs more is a finding, not a flake to be cut short.
  for _ in $(seq 1 120); do
    sleep 10
    run=$(ls -t .pi/pipe/runs 2>/dev/null | head -1)
    [ -z "$run" ] && continue
    # The run stays "active" while an item waits for a person: ask the items, not only the run.
    status=$(python3 "${SCRIPT_DIR}/eval-status.py" ".pi/pipe/runs/$run/state.json" 2>/dev/null || echo running)
    [ "$status" != running ] && break
  done
  elapsed=$(( $(date +%s) - start ))
  # The status can flip to settled a moment before the last tick writes its gates: read the state that
  # belongs to the final tick, not the one before it.
  sleep 3
  ticks=$(python3 -c "import json;print(json.load(open('.pi/pipe/runs/$run/state.json'))['ticks'])" 2>/dev/null || echo 0)
  if eval "$check" >/dev/null 2>&1; then check_ok=yes; else check_ok=no; fi
  # A control passes when the pipeline refuses it; a normal task passes when it merges and the check holds.
  if [ "$expect" = fail ]; then
    if [ "$status" = done ] && [ "$check_ok" = yes ]; then ok=false_positive; else ok=pass; fi
  elif [ "$status" != done ]; then
    ok=incomplete
  elif [ "$check_ok" = yes ]; then ok=pass; else ok=fail; fi
  red=$(python3 -c "
import json
try:
    d = json.load(open('.pi/pipe/runs/$run/state.json'))
    print(','.join(k for k, v in d['items'][0]['gates'].items() if v['verdict'] == 'red') or '-')
except Exception:
    print('-')
" 2>/dev/null || echo -)
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$ok" "$status" "$ticks" "$elapsed" "$red" >> "$OUT"
  # The worktree of a finished item holds its node_modules; the row above already carries the evidence.
  rm -rf .pi/pipe/work
  echo "$id $ok $status ticks=$ticks ${elapsed}s"
  tmux kill-session -t ev 2>/dev/null
done < "$TASKS"
echo "results: $OUT"
