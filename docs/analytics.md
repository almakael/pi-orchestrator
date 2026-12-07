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

## The proof the gate demands

`no-lean.json` says what is *not* proved; `lean.json` says what is, and where:

```json
{"file": "proof/Dos/Basic.lean", "declarations": ["dosCrho_two"]}
```

When that file lists a declaration, `report-gate proof` builds it and then requires every name
to exist in the environment the build produced — a successful build alone would accept a typo in
`lean.json`. The build is `lake build` in the nearest lakefile above the file, else `lean <file>`
on the file itself; `$LEAN` and `$LAKE` (config `commands.lean` / `commands.lake`) name the
toolchain, so a machine that keeps Lean elsewhere still gates honestly. A toolchain that is not on
the machine is a named red verdict, never a skip: the claim is neither proved nor excused.

The declaration check is the item's own file with `#check <name>` lines appended, compiled in the
same project, so the names must be fully qualified (`Dos.dosCrho_two`, not `dosCrho_two` inside a
namespace). Absent or empty `lean.json` keeps the older contract: `no-lean.json` is then the only
requirement.

## Control

1. `report-gate proof` fails when `work/<item>/no-lean.json` is absent.
2. `report-gate proof` fails when `lean.json` lists a declaration and the build fails, the
declaration is not in the built environment, or no toolchain is installed.
3. `report-gate proof` fails when the item touches `paper/` but `lake build` is red.
4. The reviewer prompt for `report` items lists the `no-lean.json` claims and asks, per claim:
could this have been a lemma? The answer goes into the review note, so a lazy `no-lean.json`
leaves a trace instead of disappearing.
5. `docs/commits.md` gains a line: a report item that asserts a mathematical statement and
does not either prove it in Lean or list it in `no-lean.json` is not mergeable.

## Where the Lean actually runs

Mathlib is available on the Debian box `ssh lean` (`~/quantum-lean`, Lean 4.36.0, Mathlib
v4.36.0 built: 8731 oleans under `.lake/packages/mathlib/.lake/build`). A machine without the
toolchain gets the named red verdict above, which is the honest answer: the gate cannot check a
proof where no compiler exists, and it will not pretend otherwise.

`work/counting-1d` is the worked example. Its `lean.json` lists the three declarations of
`proof/Dos/Basic.lean`; the coefficient at the marginal exponent is

```
C_rho(nu) = sqrt(2) (nu+2) / (pi nu^2) * Gamma(1/nu) Gamma(3/2) / Gamma(1/nu + 3/2)
C_rho(2)  = sqrt(2)/2        -- `dosCrho_two`, proved
```

The often-quoted `C_rho(2) = sqrt(2)/pi` is false, and `dosCrho_two_ne` proves it false: the
Gamma factor at nu = 2 is Gamma(1/2)Gamma(3/2)/Gamma(2) = pi/2, not 1, so the two forms differ by
pi/2, not by an approximation. `numbers.json` records `c_rho = 0.7071...`, which is sqrt(2)/2 —
the script was right and the prose line was not.

Verifying it on the box, from a checkout that has Mathlib built once:

```
ssh lean 'cd ~/gate-e2e && node scripts/report-gate.mjs proof counting-1d'
```

That prints the green verdict with `3 declaration(s) ... built by lake build and found by #check`.
The item's `proof/` is a standalone lake project (`lakefile.toml`, `lean-toolchain`), so a fresh
machine needs `lake update` (a Mathlib checkout, then a multi-hour first build); reuse of an
existing `.lake` is what makes the check cheap and is not part of the claim.

## What Lean cannot do for this repo

The orchestrator itself is TypeScript. Its refactors are checked by `tsc`, `vitest` and
`npm run verify`, plus `gen:lean` + `lean:audit`, which keep the generated Lean enums honest.
Lean does not typecheck TypeScript, so "refactor the extension through Lean" is not a thing that
exists; the honest analogue is: every Lean artifact the extension emits is checked by `lake build`,
and every mathematical claim the extension *reports* is checked by Lean.
