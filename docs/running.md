# Running it

Everything below runs on the Lean box (the `lean` ssh alias from the prerequisites); the editing
machine only writes code and reads logs.

## Prerequisites, once

- `elan` with the toolchain the fixture pins (`fixtures/lean-demo/lean-toolchain`).
- `lean-fmt` for that same toolchain, installed into `~/.local/bin`:
  `git clone --branch v4.36.0-fmt.2 https://github.com/jcreinhold/lean-fmt && make install`.
  The `lean-proof` profile treats a missing formatter as a failed gate, not a skip.
- `~/repos/eval-base`: `scripts/live/mk-eval-base.sh` builds it once.

## A batch of tasks

```sh
nohup setsid /tmp/run-eval.sh > /tmp/eval.log 2>&1 < /dev/null &
```

`run-eval.sh` runs the controls, then the ten tasks, writing `~/eval-controls.tsv` and
`~/eval-results2.tsv`. Expected on a healthy build: controls `pass`/`settled`, tasks `done` at
9–10 ticks, 80–115 s each.

## One Lean task

`scripts/live/run-lean2.sh` opens pi in `fixtures/lean-demo`, asks `/pipe new <requirement>` and waits
for a terminal status. Lean pays a `lake` build per stage, so a task takes 3–6 minutes.

## A self-run: the pipeline edits the orchestrator

```sh
scripts/live/selfrun3.sh      # fresh clone in ~/experiments/selfrun with the ts-code config
scripts/live/run-selfrun2.sh  # asks for the requirement and waits
```

A self-run cannot merge unless `npm run verify` passes inside the worktree: bundle, tests, the Lean
enums generated from the TypeScript tables, the Lean audit, and the conformance walk.

Self-runs of this repository use `--profile ts-code`, not `lean-proof`: that profile builds spec
modules from the worktree root (`Spec/X.lean` → `Spec.X`), while this repo keeps its Lean package
in `lean/` and has no `lean-toolchain` at the root. The engine notices and escalates instead of
merging, but the item cannot move. Lean work on a repository whose package root is not the repository
root needs a `leanPackageRoot` setting that does not exist yet.

## Looking at a run

```sh
python3 scripts/live/inspect-run.py ~/repos/eval-sum          # newest run there
python3 scripts/live/inspect-run.py ~/repos/eval-sum r-mx9…   # a named run
```

Prints status, every item, every gate with its verdict, and the last ticks.

## Cleaning up after a session

`ssh lean /tmp/cleanup.sh` (source: `scripts/live/cleanup.sh`) removes experiment projects, task
clones, formatter caches and `/tmp` scratch. It refuses to touch task clones while an eval is running.
Why the mess exists at all: each experiment cloned a project into `~/repos` and nothing ever removed
it, so the box accumulated 34 GB of throwaway Lean builds.

## Environment

- 500 responses are transport: `runAgent` retries them and does not charge the item an attempt.
- `--if-present` gates (`conformance`, `verify`) skip a project that does not define the script.
