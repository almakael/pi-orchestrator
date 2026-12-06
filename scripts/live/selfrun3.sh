#!/bin/bash
# A self-run: the orchestrator proves a change to itself, in a throwaway clone under ~/experiments.
set -e
rm -rf "$HOME/experiments/selfrun"
mkdir -p "$HOME/experiments"
# The server's own clone is the source: the github remote is private and needs a key on the box.
git clone -q "$HOME/pi-orchestrator" "$HOME/experiments/selfrun"
cd "$HOME/experiments/selfrun"
npm install --silent >/dev/null 2>&1
mkdir -p .pi/pipe
# The self-run config, not the eval one: a change to the transition table may touch the Lean proofs too.
cp "$HOME/pi-orchestrator/eval/selfrun-config.json" .pi/pipe/config.json
grep -qx 'node_modules/' .gitignore 2>/dev/null || printf 'node_modules/\ndist/\n.pi/\n' >> .gitignore
git add -A
git -c user.name=pi-orchestrator -c user.email=pipe@localhost commit -qm "selfrun: ts-code config"
echo "ready $(git log --oneline -1)"
