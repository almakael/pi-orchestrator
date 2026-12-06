# pi-orchestrator

A deterministic pipeline for [pi](https://pi.dev) + pi-fabric: one requirement goes in, and what comes
out is merged only if every gate below it is green.

```
requirement -> plan -> spec -> proof -> anti-tamper -> review -> merge -> post-merge
```

Models do exactly four jobs (plan, write the spec, write the proof, review the diff). Every decision
about whether a step succeeded is a shell command, a pure function, or a typed judgment with a
threshold in code. A model that "feels done" cannot merge anything.

## What that buys

- **A spec that proves nothing is rejected.** The spec stage runs the project's own test command
  before the implementation exists; tests that already pass are red (`spec_fails_before_proof`). A
  test file the project's build never compiles is flagged too (`files_compiled`).
- **A proof that assumes what it proves is rejected.** `no_tamper` scans every file the prover wrote
  for `sorry`, `axiom`, `admit`, `native_decide`, metaprogramming and stray `set_option`;
  `axioms` builds its own audit file and prints the axioms of every declared theorem; the prover's
  own check file is documentation, not evidence.
- **A review that dissents does not win.** A red build overrides any approval, and the pipeline
  restores the spec files from their commit and rebuilds before anything merges.
- **The state machine is proved, not asserted.** `lean/Pipe/Proofs.lean` proves seven parametric
  theorems over the transition table; `npm run conformance` walks 6664 rows of TypeScript against the
  Lean model on every `verify`, and the pipeline runs that same check as a hard gate on itself.

## Status

Measured, not claimed:

| what | result |
|---|---|
| eval batch (`eval/`): 10 tasks + 2 refusal controls | 10/10 tasks merged, 9 ticks, 60–90 s per task; both controls refused (the contradiction one at 1 tick, measured 3/3 after the quote check) |
| self-run (pipeline edits itself) | 9 ticks, 491 s: wrote a new gate, wired it, added 83 lines of tests, merged, `verify` green |
| unit tests | 134 |
| conformance | 6664 rows (1560 walks, 1248 item steps), TypeScript and Lean agree |

Failing runs are part of the record: `docs/eval.md` keeps the runs that found real bugs, including
the one where the pipeline merged a weakened spec and the fix that now forbids it.

## Install

Requires Node >= 22 and pi with pi-fabric.

```sh
git clone <this repo> && cd pi-orchestrator
npm ci && npm run build
```

Then point pi at the extension (`package.json` declares `pi.extensions`), or load it as a local
package. fabric needs long ticks: a stage is an agent call, so give the executor minutes, not seconds
(see `AGENTS.md`).

A tick is a program run; a run is many ticks; state lives in `<repo>/.pi/pipe/runs/<run>/state.json`,
so a crash costs one tick and never the run.

## Use

```
/pipe new [--profile ts-code] <requirement>   start a run
/pipe status [run]                            status, ticks, items, gates
/pipe runs                                    every run in the project
/pipe answer <id> <text>                      answer a parked question
/pipe retry [item] [hint]                     put an escalated item back on its stage
/pipe abort                                   stop the run
/pipe selftest                                check the gates can actually fail
```

Questions are real decisions: an item blocks on one, and `/pipe answer` releases it. A question that
reports a contradiction is never auto-answered — the run parks instead of merging a guess.

## Profiles

| profile | what it proves | notes |
|---|---|---|
| `lean-proof` | a Lean theorem, with probe, anchors, axioms and no `sorry` | needs `elan`, a toolchain, and `lean-fmt` |
| `lean-research` | a Lean result added to an existing project you do not control (Mathlib, a library you send patches to) | same correctness gates as `lean-proof`; the `lean-fmt` gate is off, because the project pins its own toolchain and its linter is the authority on style |
| `ts-code` | tests are the specification; the prover makes them pass | no probe, no Lean artifacts |
| `equivalence` | two implementations agree on generated cases | — |

## Config

`.pi/pipe/config.json` in the target project; `config.example.json` here is the full shape.
The defaults are safe on one machine: `leanHost: "local"` means the Lean toolchain is where pi runs.
Set `leanHost` to a host or `user@host` to build over ssh, key-based only (`BatchMode`, no password
prompt). `remoteRoot` is where that host keeps the bare mirror and the run worktrees: an absolute path
there, or a path relative to the project root (`".pi/pipe/remote"`, the default).

## Docs

- `AGENTS.md` — how it works, stage by stage, and what it refuses to become.
- `docs/running.md` — running the eval, one Lean task, a self-run, and how to read a run.
- `docs/eval.md` — every eval batch with its numbers and the bugs it found.
- `docs/limits.md` — tools that were measured and deliberately not adopted (ESLint, Pantograph, a
  mandatory formatter outside our fixtures), with the numbers that decided it.
- `docs/commits.md` — what every kind of commit in a run means.

## License

AGPL-3.0-only. Copyright (C) 2026 almakael.

The pipeline runs models through pi and pi-fabric; those are separate works under their own licenses.

## What this is not

No web UI, no daemon, no DAG engine, no checkbox workflow, no second structured-output layer. If a
change needs one of those, it is not this package.
