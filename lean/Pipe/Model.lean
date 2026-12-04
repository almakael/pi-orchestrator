import Pipe.Enums

/-! The pipeline's state machine, as Lean sees it.

Statuses and events come from Pipe/Enums.lean, which is generated from the TypeScript arrays, so this
machine cannot silently describe an older set of stages. Every function below is total and exhaustive:
adding a constructor is a compile error here, not a silent default. -/

namespace Pipe

/-- Terminal states never move on their own. -/
def isTerminal : Status -> Bool
  | .new => false
  | .spec => false
  | .specReview => false
  | .proof => false
  | .antiTamper => false
  | .codeReview => false
  | .merge => false
  | .postMerge => false
  | .done => true
  | .escalated => true
  | .blocked => true
  | .failed => true
  | .cancelled => true

/-- Where a failed gate sends the item. -/
def retryTarget : Status -> Status
  | .new => .spec
  | .spec => .spec
  | .specReview => .spec
  | .proof => .proof
  | .antiTamper => .proof
  | .codeReview => .proof
  | .merge => .proof
  | .postMerge => .proof
  | .done => .done
  | .escalated => .escalated
  | .blocked => .blocked
  | .failed => .failed
  | .cancelled => .cancelled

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
  | .done => .done
  | .escalated => .escalated
  | .blocked => .blocked
  | .failed => .failed
  | .cancelled => .cancelled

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
    | .hold => ⟨status, none⟩
    | .advance => ⟨nextStatus status, none⟩
    | .fail =>
        if repeated then ⟨.escalated, none⟩
        else if attempts = 0 then ⟨.escalated, none⟩
        else ⟨retryTarget status, some (attempts - 1)⟩

/-- Carried state: the counter survives a step, exactly like in the TypeScript one. -/
structure State where
  status : Status
  attempts : Nat
  deriving Repr, DecidableEq, BEq

/-- One step. A step that reports a new count stores it; every other step keeps the old value. -/
def step (st : State) (e : Event) : State :=
  let out := apply st.status e st.attempts false none
  { status := out.status, attempts := out.attemptsLeft.getD st.attempts }

end Pipe
