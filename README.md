# pi-orchestrator

[![CI](https://github.com/almakael/pi-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/almakael/pi-orchestrator/actions/workflows/ci.yml)
[![Lean model](https://github.com/almakael/pi-orchestrator/actions/workflows/lean.yml/badge.svg)](https://github.com/almakael/pi-orchestrator/actions/workflows/lean.yml)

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

## Install

What has to be on the machine:

| what | why | needed for |
|---|---|---|
| Node >= 22 | the extension and the bundled pipeline run on it | always |
| `pi` | the agent harness the pipeline is an extension of | always |
| `pi-fabric` | programs, agents, approvals | always |
| pi-fabric executor runtime quickjs | reviewers run confined, and pi-fabric refuses a native executor (CPython or node-process) inside a confined agent | always |
| `git` | every item lives in a worktree and merges through a branch | always |
| a POSIX shell | gates are shell commands | always |
| Lean via `elan` | the toolchain `lake` uses | `lean-proof`, `lean-research`, `equivalence` |
| `lean-fmt` for that toolchain | the formatting gate in `lean-proof` | `lean-proof` only |

Set executor.runtime to quickjs in fabric.json; on Windows the pipeline also uses junctions
instead of symlinks, because Git Bash ln -s copies the tree when the symlink privilege is missing.

```sh
git clone https://github.com/almakael/pi-orchestrator.git
cd pi-orchestrator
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
| `lean-proof` | a Lean theorem, with probe, anchors, axioms and no `sorry` | needs `elan` and a toolchain; `lean-fmt` is skipped when the project requires Mathlib or Physlib, because their style wins |
| `lean-research` | a Lean result added to an existing project you do not control (Mathlib, a library you send patches to) | same correctness gates as `lean-proof`; the `lean-fmt` gate is off, because the project pins its own toolchain and its linter is the authority on style |
| `ts-code` | tests are the specification; the prover makes them pass | no probe, no Lean artifacts |
| `equivalence` | two implementations agree on generated cases | — |


### What the target project must have

- a git repository with the branch named in `baseRef`; every item gets its own worktree and branch,
  and the run merges back into `baseRef` only after every gate is green;
- Lean items: `elan` and `lake` on `PATH`, a `lakefile.toml` (or `lakefile.lean`) and a
  `lean-toolchain`. The dependency oleans are built once in the checkout — worktrees share
  `.lake/packages` with it, so an item never rebuilds Mathlib;
- paper items: `latexmk` on `PATH` (TinyTeX in a user directory is enough).

The spec file under `Spec/` keeps its `sorry`: the prover may not edit it, so the proof goes into a
new file that restates the statement (in a `namespace` when the name already exists). That is what
makes `statements_proven` and `no_new_axiom` mean something — the statement that was checked is the
one the spec committed, not the one the prover happened to write.

## Paper

An item may ship a report next to its proof. Name it under `paper/`, cite proved names with
`\leanref{Name}`, and two hard gates in `antiTamper` take it from there:

- `paper_build` — `latexmk -pdf -halt-on-error` on every `.tex` the item owns;
- `paper_refs` — every `\leanref{Name}` resolves to a `theorem`, `lemma`, `def`, `abbrev`,
  `structure`, `class`, `instance` or `opaque` declared by this item's own Lean files
  (a dotted name resolves by its last component).

So the paper cannot cite a theorem that was never proved, and cannot quietly stop compiling.
An item with no `paper/` pays nothing: both gates are green by default.

## Config

`.pi/pipe/config.json` in the target project; `config.example.json` here is the full shape.
Everything runs on the machine where pi runs: the Lean toolchain, the project's own scripts and the
gates. There is no remote execution path to configure.

## Docs

- `AGENTS.md` — the invariants in one page, and what it refuses to become.
- `docs/running.md` — running the eval, one Lean task, a self-run, and how to read a run.
- `docs/runs.md` — the eval harness, and every batch with its numbers and the bugs it found.
- `docs/limits.md` — tools that were measured and deliberately not adopted (ESLint, Pantograph, a
  mandatory formatter outside our fixtures), with the numbers that decided it.
- `docs/commits.md` — what every kind of commit in a run means.

## License

AGPL-3.0-only. Copyright (C) 2026 almakael.

The pipeline runs models through pi and pi-fabric; those are separate works under their own licenses.

## What this is not

No web UI, no daemon, no DAG engine, no checkbox workflow, no second structured-output layer. If a
change needs one of those, it is not this package.
