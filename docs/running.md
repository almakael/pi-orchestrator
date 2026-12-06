# Running it

Everything below runs on the machine that has the toolchain; the pipeline never leaves it.

## Prerequisites, once

- `elan` with the toolchain the fixture pins (`fixtures/lean-demo/lean-toolchain`).
- `lean-fmt` for that same toolchain, installed into `~/.local/bin`:
  `git clone --branch v4.36.0-fmt.2 https://github.com/jcreinhold/lean-fmt && make install`.
  The `lean-proof` profile treats a missing formatter as a failed gate, not a skip.
- A base project for the eval batch: `scripts/live/mk-eval-base.sh` writes a throwaway repo with
  `npm test` into `$EVAL_BASE`, by default `$HOME/.cache/pipe-eval/base`.

## A batch of tasks

```sh
scripts/live/mk-eval-base.sh                              # once: the throwaway base project
scripts/eval.sh eval/controls.tsv controls.tsv            # the two refusal controls first
scripts/eval.sh eval/tasks.tsv results.tsv                # then the ten tasks
```

Each line of a batch is `id, requirement, check, expect`. The harness clones the base into a fresh
directory per task, starts a run, waits for a terminal status, then runs `check` in that clone and
records what happened: `pass`, `fail`, `incomplete` or `false_positive`. Expected on a healthy build:
controls `pass`/`settled`, tasks `done` at 9–10 ticks, 60–115 s each.

## One Lean task

`scripts/live/run-lean2.sh` opens pi in `fixtures/lean-demo`, asks `/pipe new <requirement>` and waits
for a terminal status. Lean pays a `lake` build per stage, so a task takes 3–6 minutes.

## A self-run: the pipeline edits the orchestrator

```sh
scripts/live/selfrun3.sh      # a fresh clone under ~/experiments with the ts-code config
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
python3 scripts/live/inspect-run.py <project>          # its newest run
python3 scripts/live/inspect-run.py <project> r-mx9…   # a named run
```

Prints status, every item, every gate with its verdict, and the last ticks.

## Environment

- 500 responses are transport: `runAgent` retries them and does not charge the item an attempt.
- `--if-present` gates (`conformance`, `verify`) skip a project that does not define the script.
