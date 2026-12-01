# pi-orchestrator

Deterministic pipeline on pi-fabric: requirement -> Lean spec -> proof -> anti-tamper -> review -> merge.
The model works only inside four roles (plan, spec, prover, review). Every pass/fail decision is a
shell command, a pure function, or a typed Jev judgment with a threshold in code.

## Prerequisites (once)

1. ssh access to the Lean box as an alias, by key only:
   `ssh-keygen -t ed25519`, `ssh-copy-id`, then a `Host lean` block in `~/.ssh/config`.
2. Lean on the box: `elan`, a toolchain, `lake exe cache get` for Mathlib projects.
3. Node >= 22 where Pi runs.
4. fabric.json needs long ticks. Default program deadline is 120 s and a tick needs minutes:
   `{ "executor": { "runtime": "node-process", "timeoutMs": 900000, "maxTimeoutMs": 1800000,
      "hostCallTimeouts": { "agents.run": 900000 } } }`
   Without this, ticks are killed mid-stage; state stays consistent, nothing is lost.

## Mathlib projects

A project that depends on Mathlib is a normal project for the pipeline: pin `lean-toolchain` to
Mathlib's own version, `require mathlib` from git, run `lake exe cache get` once, then `lake build`.
Agent stages get slower there (imports, grep over a huge tree), so `agentTimeoutMs` should be at least
ten minutes and `tickBudgetMs` the largest value the config accepts.

## Gates that run before the others

The spec stage builds its own modules (`spec_build`) before the probe runs: a probe that imports the
spec module cannot work if that module is not a build target.

## Proofs that do not lean on their own author

The kernel rejects a false proof; it accepts one that assumes what it must prove. Three gates close
that gap, none of them reading the model's word:

- `no_tamper` scans every file the prover wrote for `axiom`, `sorry`, `admit`, `native_decide`
  (rejected unless a project sets `allowNativeDecide: true`, and then the audit shows
  `Lean.ofReduceBool`), metaprogramming (`elab`, `run_cmd`, `unsafe`, `macro`, `#eval`,
  `implemented_by`) and `set_option` other than `maxHeartbeats`.
- `statements_proven` requires every theorem the spec declared to appear by name in the prover's files.
- `axioms` writes its own `PipeAudit<Item>.lean` — imports of the prover's modules and `#print axioms`
  for every theorem it declared — and compares the answer with `config.axioms`. The agent's own
  `Check*.lean` is documentation, not evidence.

`files_owned` reverts whatever the spec stage wrote outside its declared three files: a Check file
belongs to the prover, and one left behind wedges every retry.

## Definitions, imports, and who owns lakefile.toml

The spec stage owns the objects: if a requirement introduces a function or a predicate, the spec file
declares it, and the proof imports `Spec.<Name>` to use it. Using the spec's `sorry` stub instead of
proving is caught by the axiom gate, so the import is safe to allow.

Each item writes its own check file (`Check<Item>.lean`): one shared root `Check.lean` was a file two items
could not both own, and the disjointness gate caught it. `lakefile.toml` is never edited by an agent. After a merge the pipeline derives the `Spec` library block
from what the tree actually imports, commits that change, and only then runs the post-merge build. Two
items editing one line of that file was a merge conflict nobody could act on; now the line is computed.

## Running the same requirement twice

A re-run over an already merged spec is normal: its files are tracked on the base branch, so git
reports them modified instead of new. The spec stage therefore keeps the declared probe and anchors
in `item.files` even when their content did not change, and `adds_only` forgives in-place edits of
the item's own spec artifacts. Everything else is still additions-only.

## Escalation, and getting out of it

An item that fails the same way twice stops with `escalated` and remembers `failedAt`, the stage that
ran out. Both `failedAt` and `hint` are fields of the Lean `Item` model, and `retryItem` is mirrored
there and proved: a retry lands on the recorded stage, clears it, and hands out the whole budget. `/pipe retry` clears the attempt counters, drops the stale gates, and sends the item back to
that stage; `state.json` keeps the hint, and the spec and proof prompts carry it to the model. Without
a hint the retry is a plain second chance with the same information - the usual result is the same
failure, which is why the command takes the hint.

## Parallel items

One run may hold several items, and items of one run advance in parallel up to `concurrency` (1-4,
default 2). Each item works in its own worktree on its own copy of the state; patches are applied in
plan order, so a run is reproducible regardless of which agent answered first. `merge` and
`postMerge` always run alone: they touch the shared `main`. Items that claim the same file are
repaired at plan time - the first item in plan order keeps the file, the loser gets a red
`claims_shared` gate, and the decision is written to the run assumptions.

## Commands

- `/pipe new <requirement text>` - create a run and start the chain. Returns immediately.
- `/pipe runs` - every run in the project with its live items (the swarm view).
- `/pipe retry [item] [hint]` - put an item that ran out of attempts back on the stage that escalated it,
  with a fresh budget. The hint is stored on the item and shown to the spec and proof agents.
- `/pipe status [run]` - one run: status, ticks, item states.
- `/pipe status [run]` - one line: run, status, ticks, items.
- `/pipe resume [run]` - continue after a stop, a crash or an answer.
- `/pipe answer <id> <text>` - answer a parked question without the dialog.
- `/pipe abort` - stop the chain and mark the run cancelled.
- `/pipe selftest` - run one host program without touching a stage.

## Layout

- `src/extension/` - commands, tick chain, questions. ~300 lines, no pipeline logic.
- `src/program/` - the pipeline. Bundled to `dist/program/pipeline.ts.txt`, <= 64 KiB, self-contained.
- `src/shared/` - types, transitions, gate declarations, Lean source checks. Pure.
- `src/node/` - state IO used by the extension only.
- `prompts/` - the four role prompts. Edit these before touching code.

## State

`<repo>/.pi/pipe/runs/<run>/state.json` is the only source of truth; `events.ndjson` is append-only.
Every tick: load, run at most one stage, save atomically. A crash costs one tick, never the run.
Stage keys are digests, so a resumed run never repeats an artifact that is already green.

## Stages

spec -> specReview -> proof -> antiTamper -> codeReview -> merge -> postMerge

- Gate red at any stage returns to the writing stage that owns it (spec or proof), never forward.
- The same failure string twice in a row escalates instead of retrying.
- A build red overrides any review approval.
- antiTamper restores the spec files from the spec commit and rebuilds before anything merges.
- Agents that write Lean run with `shell: "unconfined"` because they must call `lake` to iterate. Confinement is
  not the guarantee here; the restore-plus-rebuild gate is, and it holds regardless of what the agent ran.

## The deterministic core, checked in Lean

- `lean/Pipe/Model.lean` - `apply : Status -> Event -> Nat -> Bool -> Option Status -> Out`, mirroring
  `src/shared/transitions.ts` one-to-one, plus `isTerminal`, `retryTarget`, `nextStatus`.
- `lean/Pipe/Proofs.lean` - seven parametric theorems (every status, every event, every attempt count,
  proved by `cases` + `simp`): terminal states absorb everything but a targeted resume, a failure costs
  exactly one attempt for any count `n + 1`, zero attempts escalate, a repeated failure escalates,
  a new item enters at `spec`, failures return to the stage that owns them, and advancing never stays
  in place (so the stage chain cannot loop).
- `lean/Pipe/Item.lean` - `stepItem`, the item-level composition that `move()` in the program calls:
  which counter a stage charges, one attempt per failure, escalate at the limit, escalate on a repeated
  failure, clear `blockedBy` when advancing. The TypeScript side is `stepItem` in `src/shared/state-core.ts`.
- `lean/Pipe/Conformance.lean` + `scripts/conformance.mjs` - `npm run -s conformance` builds the Lean model,
  prints 2340 rows: single transitions, 12-step walks where the counter carries over, and item steps
  where attempts, escalation and `blockedBy` meet. Every row is diffed against TypeScript. Build first: `--run` imports the `.olean`, so a stale build would compare old code.
- `npm run verify` = build + unit tests + conformance. The `ts-code` profile runs `conformance` as a hard gate
  in `proof` and `postMerge`, so the pipeline cannot edit its own state machine into disagreement with the proofs.

The conformance harness earns its keep: the first run found a real divergence (a failure from `new` went to
`proof` in the model and to `spec` in TypeScript). Fix the TypeScript or the model, never the test.

The honest limit stays written down: the proofs cover the transition table, not the shell gates, the models, git
or the runtime, and the conformance grid is finite even though the theorems are not.

## Gate registry

`NO_SHELL_GATES` names the stages that deliberately have no shell gate per profile, with a reason. A test
demands, for every (profile, stage) pair, either a reason or a non-empty list containing a hard gate, and
unique gate names. It checks declarations, not effectiveness: a gate that always passes is still a gate.

## Every report carries the next step

`main()` appends `· next: <item>: <action>` to every tick report (`nextPlan` in
`state-core`): item by item, what the next tick will do, in words. It is derived from item statuses,
so it cannot drift from what the pipeline actually does. A finished run reads `next: nothing left`.

## What not to add

No openspec/tasks.md/checkboxes, no second structured-output layer, no web UI, no daemon, no
per-stage config overrides, no mutation testing on every commit, no DAG engine. If a change needs
one of these, it is not this package.
