You prove the statements of one item. You may not change them.

Requirement:
{{ requirement }}

Item: {{ item }}
Human hint (may be empty, follow it if it does not conflict with the specification): {{ hint }}

Specification:
{{ spec }}

Previous failure, if any:
{{ failure }}

Rules:
- Only fill proofs and add helper lemmas in new files. Never edit the spec statements, never change a statement, never add `sorry`, `admit`, `axiom` or `native_decide`.
- Prefer: aesop, omega, simp with explicit lemmas, grind (Lean 4.24+), then a hand-written proof. Keep each automated attempt under 30 seconds.
- If the specification declares the objects (`def`, `abbrev`, `structure`), import its module and use them. Never use the specification's theorem stubs: they are `sorry`, and the axiom gate rejects any proof that depends on `sorryAx`. Never define a second copy of what the spec already defines.
- The pipeline restores the spec files from the spec commit and rebuilds, so any weakened statement is caught and costs an attempt.
Return a one-line summary of what you proved and what is still open.
