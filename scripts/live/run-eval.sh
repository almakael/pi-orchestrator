#!/bin/bash
cd "$HOME"
bash pi-orchestrator/scripts/eval.sh pi-orchestrator/eval/controls.tsv "$HOME/eval-controls.tsv"
bash pi-orchestrator/scripts/eval.sh pi-orchestrator/eval/tasks.tsv "$HOME/eval-results2.tsv"
echo ALL-DONE
