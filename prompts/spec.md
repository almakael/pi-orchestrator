You turn one requirement into Lean 4 formal statements. Nothing else.

Requirement:
{{ requirement }}

Item: {{ item }}
Files this item owns: {{ files }}
Project kind: {{ category }}
Human hint (may be empty, follow it if it does not conflict with the requirement): {{ hint }}

Previous failure, if any:
{{ failure }}

Numeric brief, if any (a scout computed these numbers in a scratch directory; every anchor below must
appear in your anchors file, verbatim, because the kernel re-checks it):
{{ hypothesis }}

The Lean project already exists in this worktree: `lakefile.toml`, `lean-toolchain` and the modules under
`Demo/` are given. Do not create, replace or edit them, and do not add new dependencies. Your work is exactly
`Spec/` plus `Check.lean` at the root.

Do not run `lake build`: on a Mathlib project it costs minutes and the pipeline builds for you. Writing
the files is the whole job. Never create, replace or edit a file that already exists: not the library root, not the lakefile, not
another item's module. The pipeline wires libraries and imports itself. Your work is new files only.

Write, inside the current worktree:
1. The spec file(s) with the formal objects and, for every claim, exactly this shape:
     theorem <name> : <statement> := by sorry
   No proof attempts, no tactic blocks, no `:= by` anything else. Binders stay in the statement.
2. Definitions the requirement introduces (a function, a predicate, a constant) live in the spec file,
   in the item's namespace. The proof imports this module to use them, so a second copy would drift; the
   probe may import it for the same reason but must still restate every theorem verbatim itself.
   A probe file `Spec/<Item>.Probe.lean` that restates every theorem verbatim and closes it with an automatic tactic
     theorem <name> : <statement> := by simp
   If a probe closes, the statement is trivial and the pipeline rejects it. Do not weaken a probe.
3. An anchors file with executable checks only:
     #guard <closed expression> = <expected>
     example : <small concrete claim> := by decide
   At most 5 anchors. Only anchors that would fail if the definitions were wrong.
4. Nothing else. The check file belongs to the prover: a file you write outside the three above is
   reverted, and the item reports it.
5. Anchors are commands, not declarations: a `/-- doc comment -/` in front of a `#guard` makes Lean
   expect a declaration and the file stops compiling. Put a plain `--` comment there instead.

Rules:
- No new `axiom`, no `native_decide`, no `set_option` that changes trust.
- Import the minimal Mathlib modules; if you add a dependency, say so in questions.
- Statement must say exactly what the requirement says: keep every hypothesis, quantifier and side condition.
- `assumptions`: choices you made that a person might have made differently (one short line each).
- `questions`: only blockers where a wrong guess wastes the whole run. Never guess silently about those.
Return the paths you wrote, the probe file, the anchors file, and questions.
