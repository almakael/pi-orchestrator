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

## Commands

- `/pipe new <requirement text>` - create a run and start the chain. Returns immediately.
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

## Thales: measured, not adopted

Thales (`github.com/jessealama/thales`) compiles a pure subset of TypeScript to Lean. It was evaluated
against `src/shared/transitions.ts` and `src/shared/state-core.ts` with v0.6 (Lean 4.33.0). It parses
neither file as written and, once two constructs are removed, reports 30 distinct gaps:

- no `Set`, no destructuring declarations, no `keyof`, no `typeof`, no object-spread typing;
- no computed index access, no `for`/`while` loops, no mutation (`push`, `sort`);
- no `Array.find`/`.includes`/`.every` on our shapes, no string `slice`/`trim`/`replace`/`padStart`;
- TypeScript errors on `new Set`, `keyof Attempts`, and object spread produce `object`.

That is ordinary TypeScript, so fitting these modules would mean rewriting the proven core into a
dialect with no string methods and no loops, and keeping it that way. Not worth it: the conformance
grid already catches drift in two seconds, and the proofs are parametric.

Kept instead: `npm run -s subset` is a ratchet over those two files. It copies `src/shared` to a temp
dir, strips `.js` from import specifiers (Node needs them, Thales does not), and fails when a *new*
diagnostic key appears. `lean/subset-baseline.json` pins the current 30. An improvement prints a hint to
run `--update`. It says "we did not drift further", never "this is formalizable today".

Revisit if Thales gains `Set`, string methods and `Array.find`; then the same modules could be emitted
instead of mirrored, and the mirror in `lean/Pipe/Model.lean` could be deleted.

## What not to add

No openspec/tasks.md/checkboxes, no second structured-output layer, no web UI, no daemon, no
per-stage config overrides, no mutation testing on every commit, no DAG engine. If a change needs
one of these, it is not this package.
