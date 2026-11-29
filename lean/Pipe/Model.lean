/-! The pipeline's state machine, as Lean sees it.

Mirrors src/shared/transitions.ts one-to-one. Pipe/Proofs.lean proves properties of it;
scripts/conformance.mjs checks that the two implementations agree on every input. -/

namespace Pipe

inductive Status
  | new | spec | specReview | proof | antiTamper | codeReview | merge | postMerge
  | done | escalated | blocked | failed | cancelled
  deriving Repr, DecidableEq, BEq, Inhabited

inductive Event
  | advance | fail | escalate | block | cancel | resume
  deriving Repr, DecidableEq, BEq, Inhabited

/-- Terminal states never move on their own. -/
def isTerminal : Status -> Bool
  | .done | .escalated | .blocked | .failed | .cancelled => true
  | _ => false

/-- Where a failed gate sends the item. -/
def retryTarget : Status -> Status
  | .new => .spec
  | .spec => .spec
  | .specReview => .spec
  | _ => .proof

/-- Next stage in the fixed order. -/
def nextStatus : Status -> Status
  | .new => .spec
  | .spec => .specReview
  | .specReview => .proof
  | .proof => .antiTamper
  | .antiTamper => .codeReview
  | .codeReview => .merge
  | .merge => .postMerge
  | .postMerge => .done
  | s => s

structure Out where
  status : Status
  attemptsLeft : Option Nat
  deriving Repr, DecidableEq, BEq

/-- The whole transition table: one total function, no state hidden outside it. -/
def apply (status : Status) (event : Event) (attempts : Nat) (repeated : Bool)
    (resumeTo : Option Status) : Out :=
  if isTerminal status then
    match event, resumeTo with
    | .resume, some r => ⟨r, none⟩
    | _, _ => ⟨status, none⟩
  else
    match event with
    | .cancel => ⟨.cancelled, none⟩
    | .escalate => ⟨.escalated, none⟩
    | .block => ⟨.blocked, none⟩
    | .resume => ⟨if status = .new then .spec else status, none⟩
    | .advance => ⟨nextStatus status, none⟩
    | .fail =>
        if repeated then ⟨.escalated, none⟩
        else if attempts = 0 then ⟨.escalated, none⟩
        else ⟨retryTarget status, some (attempts - 1)⟩

end Pipe
