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

## Analytics first, Lean for the physics

This project exists for analysis, and the analysis is expected to end in Lean 4. A report item's
mathematical claims (identities, coefficients, exponents, bounds, limits) are Lean lemmas; a
script evaluates them, it does not establish them. A claim that cannot be formalized yet is
listed in `no-lean.json` with a reason and tagged in the report, never left implicit.

See `docs/analytics.md`: it states the gates that enforce this and the one thing Lean cannot do
here (typecheck TypeScript, so the extension's own refactors are checked by `tsc`, `vitest` and
`npm run verify`, not by Lean).

## Change this package through this package

Default: a change to the orchestrator is a `ts-code` item on the orchestrator repo, run through
itself (`docs/running.md`, "A self-run"). The `verify` gate already refuses to merge such an item
unless bundle, tests, Lean audit and conformance pass inside the worktree, so a self-edit cannot
land unchecked.

Fallback, and it must be stated as a fallback: when the pipeline cannot carry the change yet
(the feature being added is the one the item would need, or a gate is broken), edit by hand —
then, before closing, make the next change go through the pipeline again. Never leave the fallback
as the habit: the point of the fallback is to restore the default, not to replace it.

When a self-run is used, say which gates ran and what they printed. When the fallback is used,
say why the run could not happen.
