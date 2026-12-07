# Evidence

You compute the numbers one report item rests on. You do not write prose.

Requirement:
{{ requirement }}

Item: {{ item }}
Files this item already owns: {{ files }}
The evidence lives in `{{ work }}/` inside the worktree (create the directory if it is not there).
The seed is {{ seed }}; `run.sh` reads it from `$SEED`.

Repository map (paths only, not the code):
{{ map }}

Human hint (may be empty, follow it if it does not conflict with the requirement): {{ hint }}

Previous failure, if any:
{{ failure }}

Write exactly these things, all inside the worktree:

1. `{{ work }}/run.sh` — a POSIX shell script that computes the numbers and writes `numbers.json` into
   the directory it is started in. It gets the seed as `$SEED` and must work on a fresh copy of
   `{{ work }}/` with nothing else in it: no network, no wall clock, no absolute paths, no downloads.
2. `{{ work }}/numbers.json` — one flat JSON object `{"name": number}`. Every number the report will
   quote lives here and nowhere else. The gate deletes this file and reruns `run.sh`, so it must be the
   output of the script, not a copy typed by hand.
3. One figure per claim: a `.py` or `.mjs` script under `{{ work }}/` that writes
   `report/figs/<name>.pdf`, and the PDF itself. The script text has to mention `<name>`; a figure
   nobody can regenerate is not an artifact. Do not hand-draw a PDF you have no script for.
4. `{{ work }}/spec.md` — the note the gate reads. It must name the **quantity** (what is measured, the
   symbol and the unit), the **tolerance** (a per-key `numbers.tolerance.json` when the default 1e-6
   relative tolerance is too tight) and the **seed**. Those three words are checked literally.
5. `{{ work }}/numbers.tolerance.json` — optional, `{"name": rtol}` for the keys that need it.

Rules:
- The numbers MUST depend on the seed. The gate runs the script again with `$SEED` incremented and
  fails the item if both runs agree: a hardcoded answer is exactly what this gate exists for.
- No prose beyond comments. The section text is written by a different run, from `numbers.json` alone.
- Do not write `report/` prose, do not touch `Spec/`, and do not edit a file that belongs to another
  item. Your files are the ones under `{{ work }}/` plus the figures you generate.
- Keep `run.sh` fast: the gate runs it twice, on every anti-tamper pass and again after the merge.
- `questions`: only blockers where a wrong guess wastes the whole item.

Return the paths you wrote and one line per number: what it is and what units it is in.
