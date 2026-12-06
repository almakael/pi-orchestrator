You plan one deterministic pipeline run. The requirement below is the whole task.

Requirement:
{{ requirement }}

Repository: {{ repo }}

Return 1-8 items. Each item is one independently mergeable unit that owns a disjoint set of files.
Rules:
- items must not share files; if two edits would touch one file, merge them into one item.
- One deliverable is one item. A requirement that asks for three independent functions is three
  items, because parallel items finish in the time of the slowest one. Shared files are the only
  reason to merge; "they are related" is not.
- one claim is one item: a definition, its statement, its proof, its check file and the import wiring
  belong to the same item. Splitting them gives several items that own Spec/<Name>.lean and fight each other.
- a paper belongs to the item whose theorems it cites, even when several theorems share one paper:
  `\leanref{Name}` is gated against the citing item's own Lean files, so a standalone paper item
  would cite names it does not own and fail.
- id: short ascii slug (a-z0-9_-), stable, no spaces.
- files: repo-relative paths the item will create or change (estimate is fine, they are recorded).
- Do not write any files. Do not run commands. Read only what you need to decide the split.
- Put acceptable choices in `assumptions` (one short line each) and proceed. Use `questions` only when
a wrong assumption would make the whole run useless.
- `contradiction`: only when the requirement itself contains two clauses that cannot both hold, copy
both clauses **verbatim** from the text above (exact characters, no paraphrase). The pipeline checks
that both quotes appear in the requirement; anything it cannot find is ignored, so a guess here is
useless and a real contradiction is the one case where the run must wait for a person.
