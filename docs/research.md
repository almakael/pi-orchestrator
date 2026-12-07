# Research items

Design notes for pipeline items whose product is a *report*: numbers, figures and prose,
not a Lean declaration and not a code change. Status: the `report` profile is implemented — see
"What is implemented" below for exactly which parts, and Open questions for the gaps. The rest of this
file is the design it was built against, kept as written so the distance is visible.

## Why today's pipeline stops at the door

A stage closes an item only through `shellGates(profile, stage)` — a command that returns a
verdict — plus a review pass that rejects items with nothing to prove (`too_weak`). Both
assume the item's product is *checkable*: a Lean declaration that compiles, a test that runs.

A report has one checkable core and one unverifiable shell:

- checkable: the numbers, the figures regenerated from them, the LaTeX build;
- unverifiable: the claim that the prose explains those numbers correctly.

The first is what a pipeline can own. The second is what a human signs off on. The whole
design below is about keeping the second from hiding inside the first.

## What is implemented

The profile is called `report` (the design below calls it `py`; the machine is the same, the name
covers the whole item). What runs today:

| design piece | built | where |
|---|---|---|
| profile `report` in every exhaustive `Record` | yes | `PROFILES`, `GATES`, `NO_SHELL_GATES`, config validation, `/pipe new --profile report` |
| `numbers.json` is a flat `{key: number}` and a run that leaves none is red | yes | `scripts/report-gate.mjs spec`, declared as `report_spec` in the spec stage |
| rerun compares to the recorded copy within a tolerance, per-key override | yes | `... evidence`, default `rtol = 1e-6`, override in `work/<item>/numbers.tolerance.json` |
| a different seed must *not* reproduce | yes | `... evidence` runs twice, `SEED=<cfg.report.seed>` then `SEED+1`; identical numbers are red |
| every figure has a producer | yes, by name | every `report/figs/<x>.pdf` needs a `.py`/`.mjs` under `work/<item>/` that mentions `<x>` |
| a figure's *content* is reviewed by a vision model, and the review is recorded | yes, as a record the gate enforces | `... figures <item>` (`report_figures`, post-merge) reads `work/<item>/figures.review.json`; `scripts/figure-review.mjs` writes it, `--call` asks `pi` headless |
| `latexmk` exits 0, `\includegraphics` targets exist, `\num{key}` lint | yes | `... proof`, `report_proof` in the proof and post-merge stages; `latexmk` absent = skipped with a note |
| numbers in prose that are not `\num{key}` | counted, not gated | the verdict detail says how many were seen |
| computing run and writing run are separate | yes | spec stage uses `prompts/evidence.md` with a shell; proof stage uses `prompts/report.md` with no shell |
| the writing run may not edit the artifacts | yes, by digest | `run.sh` + `numbers.json` digest taken at the end of `spec`, compared before the restore |
| `too_weak` does not apply to a report | yes | the spec review is two deterministic gates instead: `evidence_numbers`, `report_cites` |

Not built, and not hidden behind a green gate:

- **no `ItemKind`**: the profile decides, so a run is all-report or all-Lean; a mixed run is not possible.
- **figures are regenerated, not compared**: the producer runs in a copy of the item with `FIG_OUT`
  and must write more than 1024 bytes; byte equality is not checked, because a PDF carries its own
  timestamps. A producer that draws a different plot from the same figure name still passes this gate.
  What can see it is the recorded vision review, and the gate only enforces that the review exists,
  names a model and explains a `mismatch` — not that the model was right.
- **empty `numbers.json`** (the explicitly qualitative item) is red: `spec` requires at least one number.
- **the seed lives in config** (`config.report.seed`), not in the spec note; `spec.seed` is not a field.
- **no artifacts manifest**: only `run.sh` and `numbers.json` are digested; figure files can be swapped
  by the writing run without the gate noticing.
- **no `atol`** and no variance: a stochastic estimator that reproduces within `rtol` is accepted, one
  that does not is red, whatever its variance.

## Shape of a research item

```
item.report
  spec      -> question, the quantity to compute, acceptance in numbers
  evidence  -> scripts + recorded artifacts (numbers.json, figs/*.pdf), reproduced
  proof     -> the section text cites the artifacts; LaTeX builds clean
  merge     -> section lands in report/ and the manifest is updated
```

The new stage is `evidence`. It exists so that prose and numbers are produced by *different*
runs with a hard border between them: the writing run never computes, the computing run never
writes prose.

## Changes

### 1. Profile `py`

A third profile next to `lean` and `sh`. Same gate machinery, different detection:

- a run must leave `work/<item>/numbers.json` — a flat map `{name: number}`;
- the gate reruns `work/<item>/run.sh` from a clean worktree and compares `numbers.json`
to the recorded copy within a tolerance (default `rtol=1e-6`, per-key override);
- a run that leaves no `numbers.json` fails the gate, not the review.

Determinism is the point: a seed is a spec field (`spec.seed`), the gate injects it, and a
second run with a different seed must *not* match — that catches hardcoded numbers.

### 2. Gate list for `evidence`

```
evidence:  run.sh reruns clean          (py)
           numbers.json == recorded     (py, tolerance)
           every figure has a producer  (figs/*.pdf has a .py that writes it)
           no network, no wall clock    (run.sh sandboxed as for `sh`)
```

Figure provenance is a regeneration: the `work/<item>/` script that names `report/figs/x.pdf`
runs in a copy of the item with `FIG_OUT` pointing at a temp dir, and must write a file larger than
1024 bytes there. A figure nobody can regenerate is not an artifact.

That still says nothing about the picture. The content check is a vision review, recorded rather than
computed: `report/figs/*.pdf` is rendered (first page, ~1100 px wide, `pdftoppm` else `magick`, choice
cached in `work/<item>/figures.render.json`) and a model is asked whether the page shows what its
`\caption` claims. The gate enforces the record in `work/<item>/figures.review.json` — no entry or
`unreviewed` is red, `mismatch` needs a `why` — because a non-deterministic judgement inside a
deterministic gate would be a coin flip with a green face.

### 3. Gate list for `proof` (report flavour)

```
proof:     latexmk exits 0, no undefined refs
           every \includegraphics target exists and is a known artifact
           every number quoted in the text appears in numbers.json when written as \num{...}
```

The third check is the honest part: it does not prove the sentence is true, it proves the
sentence is not invented. Numbers in prose go through `\num{k}` and a linter maps them to
`numbers.json` keys; a mismatch blocks the merge.

### 4. Item kind and reviewer

`ItemKind = "proof" | "code" | "report"`. The reviewer rule is per kind:

- `proof`: unchanged, `too_weak` rejects one-line identities;
- `code`: unchanged;
- `report`: `too_weak` does not apply (a report always has something to say). Instead the
  reviewer rejects an item whose `evidence` produced no artifact, or whose text cites a
  number that is not in `numbers.json`. The reviewer is told the report kind exists; it is
  not asked to judge the physics.

### 5. Prompts

Three prompt files instead of two:

- `prompts/plan.md` — for a report item, the plan must name the quantity, the estimator, the
  tolerance and the seed; "compute the DOS" is not a plan;
- `prompts/evidence.md` (new) — computing agent: write `run.sh`, emit `numbers.json`, one
  figure per claim, no prose beyond comments;
- `prompts/report.md` (new) — writing agent: sections only from `numbers.json`, `\num{}` for
  every quoted value, no new numbers, no reinterpretation of an artifact it did not read.

The writing agent gets the artifacts as a read-only input; the gate checks it did not edit
them (sha256 recorded at the end of `evidence`).

### 6. What the pipeline deliberately does not do

- It does not judge whether the physics is right. It guarantees the numbers reproduce and the
  prose does not invent them.
- It does not split a report into "good" sections by taste; the split is by question, and a
  question that produces no number is a `report` item with an empty `numbers.json`, which is
  allowed only for explicitly qualitative items (flagged in the manifest).
- It does not re-run at every merge; the reproduction gate runs once per item and once in
  `postMerge`.

## Milestones

| step | work | test |
|---|---|---|
| M1 | `py` profile detection + `numbers.json` gate | rerun matches; perturbed script fails; wrong seed fails |
| M2 | `evidence` stage, artifacts manifest, hash at stage exit | writing run cannot edit artifacts |
| M3 | report `proof` gates: latexmk, `\includegraphics`, `\num{}` linter | invented number blocks merge |
| M4 | `prompts/evidence.md`, `prompts/report.md`, reviewer kind rule | a report item completes end to end on a small case |

Each milestone is a separate commit and leaves `npm run verify` green. M1 is useful on its own:
it turns today's "run the numbers" items into gated ones.

## Open questions

- Nothing above is answered yet by the implementation: figures are compared by name, not by hash, and
  the tolerance is one fixed `rtol` with no `atol` and no variance. The first is cosmetic; the second
  is what decides whether a Monte Carlo report can pass honestly.
- A mixed run (a report item next to a Lean item) needs an item-level kind. The profile currently
  decides for the whole run, which is fine until one requirement asks for both.
- The spec gate requires a number; the design allows an empty `numbers.json` for an explicitly
  qualitative item. A manifest flag would be the honest way to allow it.

- Tolerance policy for stochastic estimators: fixed `rtol` per key is crude for Monte Carlo;
  a per-key `atol` plus a stated variance is the honest option, and the gate can then compare
  *distributions* of repeated runs rather than single values.
- Whether figures should be compared bitwise (fragile across font versions) or by a content
  hash of the plotted arrays (what we already store). Leaning to the hash.
- Cost: a report item is 3-4 runs plus two gate reruns. Fine for a report, wasteful for a
  one-line fix, so `report` must stay opt-in per item.
