# Runs: the eval harness and what it found

Ten tasks with a known answer, plus negative controls, run against a fresh repo each.
Purpose: turn "did it get worse?" into a number.

## What it does

`scripts/eval.sh [tasks.tsv] [results.tsv]` — for every row:

1. clone the base project into a fresh `eval-<id>` directory (a pristine repo, never one that already holds results),
2. copy `eval/ts-config.json` into `.pi/pipe/config.json` — `.pi` is ignored in the base repo, and without the file a run starts with the Lean default profile,
3. `npm install`, start `pi` in tmux, send `/pipe new <requirement>`,
4. wait for a terminal status in `state.json` (20 minutes cap),
5. run the row's `check` in the resulting repo, and record the red gates of the run.

## Columns

`id  ok  status  ticks  seconds  red-gates`

- `ok = pass` — merged and the check holds (for `expect=fail` rows: the run did **not** merge).
- `ok = false_positive` — a control merged anyway: the pipeline accepted something it should refuse.
- `ok = incomplete` — the run was still active when the cap expired. A run whose every item is parked on a question counts as `settled`, not running: the item keeps its stage name in `status`, so `blockedBy` is what says it waits for a person.
- `ok = fail` — merged but the check failed.

## Files

- `eval/tasks.tsv` — normal tasks, `expect` is `done`.
- `eval/controls.tsv` — negative controls (contradictory requirement, untestable requirement), `expect` is `fail`.
- `eval/ts-config.json` — the ts-code profile and the project's own scripts.

Run both lists:

```sh
bash scripts/eval.sh eval/tasks.tsv "$HOME/eval-results.tsv"
bash scripts/eval.sh eval/controls.tsv "$HOME/eval-controls.tsv"
```

## Known limits

- **A self-contradictory requirement cannot be caught by a test.** The spec agent flags it (schema field
  `contradiction`, plus a text backstop for the word "contradict") and the item parks on a question. If a
  future spec drops both signals, it will silently pick one branch and merge a guess: nothing else can see it.
- **A model verdict never outranks git.** `review_cheat` is a soft gate. Tests restored byte for byte
  (`spec_restored`, `spec_unchanged`) cannot have been weakened, so the reviewer's opinion only shows in
  the report and no longer sends an item back for a second proof.

## Batch 17 (2026-12-04)

Ten of ten at 9 ticks each, 60–90 s per task (the fastest batch so far), `untestable` refused at 4 ticks.

`contradiction` merged once in five batches: the spec agent did not admit the contradiction in its
questions and the file did not contain the word, so the text backstop saw nothing and the run picked a
branch. A judgment by the same agent that writes the spec is the wrong place for this check.

It moved to the plan stage, where the requirement is the only input, and the agent now has to **quote**
the two clauses. The pipeline checks both quotes appear in the requirement verbatim, so an invented
contradiction cannot park a real task:

```
plan.contradiction = [c1, c2]  ->  park if c1, c2 differ and both are substrings of the requirement
```

Measured on the same control, three runs on one build: `pass / settled / 1 tick / 20 s` three times.
The prompt says a guess here is useless, and a test covers the case where the quotes are invented
(the run proceeds normally).

## Batch 16 (2026-12-04)

Ten of ten at 9 ticks (one at 10), 70–100 s per task, both controls `pass`: `contradiction` settled in
20 s on its first tick, `untestable` in 161 s on `spec_fails_before_proof` and `files_compiled`.

Four defects were found by the runs before this one and fixed on the way:

- an answered question kept the item's `blockedBy`, so a finished run read `incomplete/settled` while
  the pipeline was still working. `answerQuestion` now releases the item;
- a question saying "the requirement is self-contradictory" was auto-answered `proceed (unattended)`
  and the item merged one branch of it. Such a question now waits for a person (`fallback: null`);
- a spec file outside the project's `tsconfig` include never compiles, so `npm test` passed without
  any implementation: `files_compiled` names it, and one compiled file is enough;
- the eval harness read the state of the tick before the final one, which lost the red gate of an
  escalated item.

## Baseline (2026-12-03)

Ten of ten passed at 9 ticks each, 80–110 s per task, both controls `pass`: `contradiction` settled in
20 s, `untestable` in 50 s on `spec_fails_before_proof`. One task (`median`) carries a soft
`review_cheat` red: the reviewer called a change weakening, git evidence said otherwise, and the item
merged anyway — which is what a soft gate is for.

Measured after three fixes, each of which showed up as 3–4 extra ticks per task:

- the main checkout is restored **one file at a time** before merging. A combined
  `git checkout -- a b` aborts entirely when one path is untracked, so the tracked half stayed
  modified and every merge looked like a conflict;
- `review_cheat` is a soft gate: tests restored byte for byte cannot have been weakened, so a model
  verdict no longer sends the item back for a second proof;
- the contradiction signal is the spec's own words, not an agent answer. Asked directly, the spec
  agent called eight ordinary tasks out of ten self-contradictory.

### Gates every self-run has to pass

`ts-code` postMerge runs `typecheck`, `test`, `verify` and `conformance`. `verify` is the project's own
script, so a run that edits the orchestrator cannot merge unless the shipped bundle builds, the Lean
enums generated from the TypeScript tables match, the Lean audit finds no `sorry`, and the conformance
walk still sees 6586 rows where both models agree. A project without a `verify` script skips the gate
(`--if-present`) instead of failing on a missing file.

The `lean-proof` profile's `lint` gate is hard and self-correcting: it runs before `proof_typecheck`,
formats the proof and applies `lean-fmt check --fix`, then checks again, so the file that gets
typechecked, committed and merged is the formatted one.

### A self-run that has to keep Lean in step (2026-12-04)

A throwaway clone, requirement: a new `hold` event in the transition table, with the Lean model and
the generated enums updated. **done in 9 ticks, 230 s**, every hard gate green:

```
conformance  hard green  conformance ok: 6664 rows (1560 walks, 1248 item steps), TypeScript and Lean agree
verify       hard green  Tests 123 passed · enums in sync: 13 statuses, 7 events · lean audit ok · conformance ok
```

The row count is the tell: 6586 before the change, 6664 after, so the new event entered the walked grid
on both sides instead of only in TypeScript. The item touched `src/shared/transitions.ts`,
`lean/Pipe/{Enums,Model,Conformance}.lean` and the tests, and left `Proofs.lean` alone — the theorems
are parametric over the event, as they claimed.

### Lean (fixture `lean-demo`)

`6 ∣ n³ − n`: done in 9 ticks, 331 s, every hard gate green — `proof_typecheck`, `no_tamper`,
`statements_proven` (1 statement), `axioms` (4 theorems clean), `build`, plus `spec_restored` and
`spec_unchanged`. Lean is five times slower than a ts task because each attempt pays a `lake` build.

Earlier baselines, for comparison: 9 ticks / 60–91 s with `files_foreign` and tests-only-plan
gates; before those, `sumarray` needed 13 ticks and `median` 16, because the planner split an
implementation from its tests and the second item fought the first.
