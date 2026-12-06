# pi-orchestrator

A deterministic pipeline on pi + pi-fabric. The model does four jobs — plan, spec, proof, review — and
every decision about whether a step succeeded is a shell command, a pure function, or a typed judgment
with a threshold in code. Long version of the why: `docs/`.

## Invariants

- **State is one file.** `<repo>/.pi/pipe/runs/<run>/state.json`; `events.ndjson` is append-only. Every
  tick loads, runs at most one stage, saves atomically. A crash costs one tick, never the run.
- **Stages:** spec → specReview → proof → antiTamper → codeReview → merge → postMerge. A red gate returns
  the item to the writing stage that owns it, never forward. The same failure twice in a row escalates
  instead of retrying; `/pipe retry <item> <hint>` gives it back its budget with new information.
- **A build red overrides any review approval.** antiTamper restores the spec files from their commit and
  rebuilds before anything merges, so an agent that edited the tests cannot win by arguing.
- **Parallel items keep disjoint files.** Items advance up to `concurrency` in their own worktrees; merge
  and postMerge always run alone. Two items claiming one file are repaired at plan time, visibly.
- **Agents write files, gates decide.** No stage trusts a model's statement about its own work: the spec
  must be red before the implementation exists, the prover's check file is documentation, and the axiom
  audit is built from the prover's modules by the pipeline itself.

## Commands

`/pipe new [--profile ts-code] <requirement>`, `/pipe status`, `/pipe runs`, `/pipe answer <id> <text>`,
`/pipe retry [item] [hint]`, `/pipe abort`, `/pipe selftest`.

## Layout

`src/extension/` commands and the tick chain; `src/program/` the pipeline (bundled to one file ≤ 64 KiB);
`src/shared/` pure types, transitions, gate declarations, Lean source checks; `src/node/` state IO;
`prompts/` the role prompts — edit those before touching code; `lean/` the model and its proofs.

## What not to add

No web UI, no daemon, no DAG engine, no checkbox workflow, no second structured-output layer, no
per-stage config overrides. If a change needs one of those, it is not this package.
