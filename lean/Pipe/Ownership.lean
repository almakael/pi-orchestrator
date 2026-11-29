import Pipe.Enums

/-! File ownership across items: which paths overlap, which are claimed twice, and how the plan
repairs a shared claim by keeping the first owner. Mirrors overlaps/sharedClaims/repairClaims in
src/shared/state-core.ts; the conformance grid compares the two. -/

namespace Pipe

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

/-- The first owner in plan order keeps the path; everyone else loses it. -/
def repairClaims (items : List (String × List String)) : List (String × List String) :=
  items.map fun it => (it.1, (claimsOf it.2).filter fun p => (ownersOf items p).head? = some it.1)

end Pipe
