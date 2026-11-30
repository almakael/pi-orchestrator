You plan one deterministic pipeline run. The requirement below is the whole task.

Requirement:
{{ requirement }}

Repository: {{ repo }}

Return 1-8 items. Each item is one independently mergeable unit that owns a disjoint set of files.
Rules:
- items must not share files; if two edits would touch one file, merge them into one item.
- one claim is one item: a definition, its statement, its proof, its check file and the import wiring
  belong to the same item. Splitting them gives several items that own Spec/<Name>.lean and fight each other.
- id: short ascii slug (a-z0-9_-), stable, no spaces.
- files: repo-relative paths the item will create or change (estimate is fine, they are recorded).
- Do not write any files. Do not run commands. Read only what you need to decide the split.
- Put acceptable choices in `assumptions` (one short line each) and proceed. Use `questions` only when
a wrong assumption would make the whole run useless.
