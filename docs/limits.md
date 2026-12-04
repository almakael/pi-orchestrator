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
