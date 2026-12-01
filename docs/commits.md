# Commit style

Every commit the pipeline makes has one of four shapes. A human commit that does not fit is fine;
a *generated* one is not allowed to invent a fifth.

| Shape | Who writes it | Example |
|---|---|---|
| `spec(<item>): <title>` | spec stage, one commit per item | `spec(height-deriv): free-fall height derivative` |
| `proof(<item>): <title>` | proof stage | `proof(height-deriv): Phys.height_deriv` |
| `wire: <what>` | derived lakefile wiring, no agent | `wire: spec library from imports` |
| `merge <branch> (<item>)` | merge stage | `merge pipe/r-9/height-deriv (height-deriv)` |

Rules that keep the history readable:

- The item id is the same string as the branch suffix, so `git log --grep` finds a whole item.
- The title comes from the plan, not from the model that wrote the code: it is stable across retries.
- A retry re-commits with the same message; a fix that changes the statement goes through the spec stage again.
- `merge` is written by the pipeline with `--no-ff`, so an item is one visible unit in `git log --graph`.

The test `tests/program-dry.test.ts` asserts this: every generated message matches
`^(spec|proof)\(<id>\): <title>|^merge <branch>|^wire: <what>`.
