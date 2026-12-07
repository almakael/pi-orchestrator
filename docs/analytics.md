# Analytics first, Lean for the physics

Hard requirement for this project, not a suggestion. A `report` item is *analysis*, and its
analysis part is expected to be formalized in Lean 4 whenever the claim is a mathematical
statement about the model.

## What that means per item

Every report item has two kinds of content:

| content | gate | proof of truth |
|---|---|---|
| numbers, figures | `report-gate evidence`: rerun, compare, seed sensitivity | reproduction |
| mathematical claims (identities, coefficients, limits, exponents, bounds) | Lean 4 build in `paper/` + `lake build` | kernel check |
| prose that interprets both | `report-gate proof`: `\num{}` lint, LaTeX build | human sign-off |

The middle row is the one this file exists for. A coefficient such as `c_3 = sqrt(2)/pi * R^(nu+1) * nu/(2(nu+1))` is a Lean lemma, not a number copied from a script. The number the script prints is then a *corollary*: the script evaluates the Lean-established formula.

## The escape hatch, and why it is not a way out

Some claims cannot be formalized today: the Weyl asymptotics for a non-smooth potential, the
zeta-pole bookkeeping around a moving pole, estimates that come from numerics. Those go into
`no-lean.json` next to `numbers.json`:

```json
{
  "claims": [
    {"text": "Weyl count equals the leading pole up to O(E^{-1/2})", "why": "asymptotic with a non-analytic remainder; no physlib lemma yet"}
  ]
}
```

Rules: an empty list is fine; a claim listed here must also appear in the report with the tag
`\noleanalytics{...}`, and the reviewer reads exactly that list. An item whose `no-lean.json` is
missing fails the gate — silence is not a justification.

## Control

1. `report-gate proof` fails when `work/<item>/no-lean.json` is absent.
2. `report-gate proof` fails when the item touches `paper/` but `lake build` is red.
3. The reviewer prompt for `report` items lists the `no-lean.json` claims and asks, per claim:
could this have been a lemma? The answer goes into the review note, so a lazy `no-lean.json`
leaves a trace instead of disappearing.
4. `docs/commits.md` gains a line: a report item that asserts a mathematical statement and
does not either prove it in Lean or list it in `no-lean.json` is not mergeable.

## What Lean cannot do for this repo

The orchestrator itself is TypeScript. Its refactors are checked by `tsc`, `vitest` and
`npm run verify`, plus `gen:lean` + `lean:audit`, which keep the generated Lean enums honest.
Lean does not typecheck TypeScript, so "refactor the extension through Lean" is not a thing that
exists; the honest analogue is: every Lean artifact the extension emits is checked by `lake build`,
and every mathematical claim the extension *reports* is checked by Lean.
