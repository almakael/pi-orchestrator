# Tools we looked at and did not adopt

Each entry says what was measured, so a later decision can be re-opened with new numbers instead of
memory.

## ESLint (2026-12-04)

Installed `eslint` + `typescript-eslint` with type-aware rules and ran it over `src`:

- `no-floating-promises`, `no-misused-promises`, `await-thenable`: **0 findings**. The code already
  awaits every agent and shell call; a gate would block nothing.
- 160 `no-unused-vars` findings, almost all from the bundle design: `src/program/main.ts` and
  `runtime.ts` import symbols that exist for the concatenated file's scope. `tsc --noUnusedLocals`
  reports the same 156 errors for the same reason, so this is not a linter's opinion but a property of
  how the bundle is built.

Decision: no. `tsc --noEmit` plus the 101 vitest tests plus the live eval catch what we care about, and
the live eval found four real bugs in one evening that no linter would have flagged. Re-open if the
codebase grows a browser or React surface, where the recommended rule set pays for itself.

## lean-fmt outside our own fixtures (2026-12-04)

The question was whether the formatter can be mandatory in `lean-research` too. It cannot, and the
reason is not a preference:

| project | toolchain | formatter |
|---|---|---|
| `fixtures/lean-demo` (ours) | `v4.36.0` | works: 4 s per file, fixes what it finds |
| Physlib | `v4.36.0` | runs, but rewrites files: one sampled 431-line file took 25 s and came back with its
  `structure` parameters and `∀` binders rewrapped, which is Mathlib's line-breaking, not lean-fmt's |
| Mathlib4 | `v4.37.0-rc1` | refuses outright — `does not match this lean-fmt build (Lean 4.36.0)`, and there is no
  release for 4.37 |

One more sampled Physlib file (117 lines) did not finish in 120 s, so the gate would also be
unpredictable against Mathlib-scale imports.

Decision: mandatory in `lean-proof` for projects that do not depend on Mathlib or Physlib, and
skipped by detection in both profiles when they do — the lakefile says so, and the formatter never
runs against their style or their file sizes. Re-open if lean-fmt grows a Mathlib style mode or a
build for the toolchain the project pins.

## Pantograph (2026-12-04)

The suggestion was to speed up Lean work with a goal-state server instead of one `lake` run per stage.
Measured on `fixtures/lean-demo`, `6 ∣ n³ − n`, 331 s total:

| stage | wall | what it waits on |
|---|---|---|
| spec | 174 s | the spec agent, then one build of the spec |
| proof | 105 s | the prover agent, then one typecheck |
| codeReview | 22 s | a model verdict |
| postMerge full build | 0.5 s | `lake build`, warm cache |
| merge, antiTamper, done | 4 s | git and gates |

Lean checking is not the cost: a warm full build is half a second, and each stage pays one typecheck.
Pantograph helps an agent that searches tactic by tactic and needs the goal state after every step; our
prover writes a file and asks for one check, which `lake env lean` already answers quickly.

Decision: not now. The lever is model latency (279 of 331 s are two agent calls), not the Lean server.
Re-open if a future prover needs interactive goal inspection, e.g. for search-heavy combinatorics where
the proof is found by trying steps rather than written in one pass.
