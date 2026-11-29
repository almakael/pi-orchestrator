You plan one deterministic pipeline run. The requirement below is the whole task.

Requirement:
{{ requirement }}

Repository: {{ repo }}

Return 1-8 items. Each item is one independently mergeable unit that owns a disjoint set of files.
Rules:
- items must not share files; if two edits would touch one file, merge them into one item.
- id: short ascii slug (a-z0-9_-), stable, no spaces.
- files: repo-relative paths the item will create or change (estimate is fine, they are recorded).
- Do not write any files. Do not run commands. Read only what you need to decide the split.
- If something blocks a correct plan, list it in questions as one short sentence per question.
