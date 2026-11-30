import Pipe.Enums

/-! File ownership across items: which paths overlap, which are claimed twice, and how the plan
repairs a shared claim by keeping the first owner. Mirrors overlaps/sharedClaims/repairClaims in
src/shared/state-core.ts; the conformance grid compares the two. -/

namespace Pipe

/-- Statuses an item never leaves by itself: a batch skips them. -/
def terminalStatus (s : Status) : Bool :=
  s == .done || s == .escalated || s == .blocked || s == .cancelled || s == .failed

/-- Items that may advance in one tick: plan order, merge alone, parked items never, cap four.
Mirrors `readyBatch` in src/shared/state-core.ts; the conformance grid compares the two. -/
def batch (statuses : List Status) (parked : List Nat) (limit : Nat) : List Nat :=
  let ready := (List.range statuses.length).filter fun i =>
    !(terminalStatus (statuses.getD i .new)) && !(parked.contains i)
  match ready.find? (fun i => let s := statuses.getD i .new; s == .merge || s == .postMerge) with
  | some i => [i]
  | none => ready.take (max 1 (min limit 4))

/-- Directory hints (trailing slash) are not claims. -/
def claimsOf (files : List String) : List String :=
  files.filter fun f => !f.endsWith "/"

def overlaps (a b : List String) : List String :=
  (claimsOf a).filter fun f => (claimsOf b).elem f

def ownersOf (items : List (String × List String)) (p : String) : List String :=
  (items.filter fun it => (claimsOf it.2).elem p).map Prod.fst

def pathsOf (items : List (String × List String)) : List String :=
  (items.map Prod.snd).flatten.eraseDups

def sharedClaims (items : List (String × List String)) : List (String × List String) :=
  (pathsOf items).filterMap fun p =>
    let ids := ownersOf items p
    if ids.length > 1 then some (p, ids) else none

/-- The first owner in plan order keeps a shared path; everyone else loses it. A directory hint or a
path nobody else claims is never touched, because it was never shared. -/
def repairClaims (items : List (String × List String)) : List (String × List String) :=
  items.map fun it =>
    (it.1, it.2.filter fun p =>
      let ids := ownersOf items p
      (claimsOf [p]).isEmpty || ids.length ≤ 1 || ids.head? = some it.1)

end Pipe
