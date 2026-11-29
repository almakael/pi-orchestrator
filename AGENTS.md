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

## Roadmap that is deliberately deferred

After the first green end-to-end run on `fixtures/lean-demo`, formalize the deterministic core in Lean and wire it in:

- `lean/Pipe/Core.lean` - `step : State -> Event -> State`, `ORDER`, `retryTarget`, mirroring `src/shared/transitions.ts`.
- `lean/Pipe/Theorems.lean` - no forward move on failure, attempts strictly decrease, terminal states absorb advance,
  resume never returns past the current stage, the same failure twice escalates.
- `lean/Pipe/Emit.lean` - `#eval` writes `transitions.json` for every status x event x attempts.
- `tests/conformance.test.ts` - exhaustive: the TS `apply()` equals `transitions.json`.

The honest limit stays written down: the proofs cover the transition table, not the shell gates, the models, git or the runtime.

## What not to add

No openspec/tasks.md/checkboxes, no second structured-output layer, no web UI, no daemon, no
per-stage config overrides, no mutation testing on every commit, no DAG engine. If a change needs
one of these, it is not this package.
