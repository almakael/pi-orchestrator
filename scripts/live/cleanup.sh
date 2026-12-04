#!/bin/bash
# Remove what an experiment leaves behind. Run it on the box after a session, not during a run.
# Keeps: the harness base clone, the Lean fixture, the bare mirror, the run launcher in /tmp.
set -u
HOME_DIR="$HOME"
echo "before: $(df -h "$HOME_DIR" | tail -1 | awk '{print $3" used"}')"

# 1. Experiment projects. They were copies or throwaway clones; each one is reproducible, and the eval
#    harness keeps only its own base. Nothing in the repo references them, so they rot silently.
for d in phys phys2 phys3 ml-smoke mathlib4 physlib plausible smoke timeoutdemo tsdemo selfclone selfrun; do
  [ -d "$HOME_DIR/repos/$d" ] && { rm -rf "$HOME_DIR/repos/$d"; echo "removed repos/$d"; }
done

# 2. Task clones from the last eval run: eval.sh re-clones every task it is asked about.
if ! pgrep -f "eval[.]sh" >/dev/null; then
  for d in "$HOME_DIR"/repos/eval-*; do
    case "$d" in */repos/eval-base) continue ;; esac
    [ -d "$d" ] && { rm -rf "$d"; echo "removed $(basename "$d")"; }
  done
else
  echo "eval is running: task clones left alone"
fi

# 3. Build trees of tools that are already installed, and their caches.
rm -rf "$HOME_DIR/lean-fmt-src" "$HOME_DIR/fmt-test"
find "$HOME_DIR/repos" "$HOME_DIR/pi-orchestrator/fixtures" -maxdepth 4 -name .lean-fmt-cache -type d -exec rm -rf {} + 2>/dev/null

# 4. /tmp scratch from probing runs, keeping the eval launcher and the live log.
find /tmp -maxdepth 1 -name "*.py" -delete 2>/dev/null
find /tmp -maxdepth 1 -name "*.log" -not -name "eval*.log" -delete 2>/dev/null
find /tmp -maxdepth 1 -name "*.sh" -not -name "run-eval.sh" -delete 2>/dev/null

echo "after: $(df -h "$HOME_DIR" | tail -1 | awk '{print $3" used"}')"
