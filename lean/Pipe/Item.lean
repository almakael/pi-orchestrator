import Pipe.Model

/-! The item-level composition: advance or fail, consume exactly one attempt, escalate on a repeated
failure, clear `blockedBy` when moving forward. Mirrors `stepItem` in src/shared/state-core.ts, which
is what `move()` in the program calls. -/

namespace Pipe

structure Attempts where
  spec : Nat
  specReview : Nat
  proof : Nat
  codeReview : Nat
  deriving Repr, DecidableEq, BEq, Inhabited

structure Item where
  status : Status
  attempts : Attempts
  lastFailure : Option String
  blockedBy : List String
  deriving Repr, DecidableEq, BEq, Inhabited

inductive ItemEvent
  | advance
  | fail
  deriving Repr, DecidableEq, BEq, Inhabited

/-- Which counter a stage charges. Everything that is not spec, specReview or codeReview is proof. -/
def fieldOf (s : Status) : Status :=
  match s with
  | .spec => .spec
  | .specReview => .specReview
  | .codeReview => .codeReview
  | _ => .proof

def usedOf (a : Attempts) (s : Status) : Nat :=
  match fieldOf s with
  | .spec => a.spec
  | .specReview => a.specReview
  | .codeReview => a.codeReview
  | _ => a.proof

def limitOf (l : Attempts) (s : Status) : Nat :=
  match fieldOf s with
  | .spec => l.spec
  | .specReview => l.specReview
  | .codeReview => l.codeReview
  | _ => l.proof

def bump (a : Attempts) (s : Status) : Attempts :=
  match fieldOf s with
  | .spec => { a with spec := a.spec + 1 }
  | .specReview => { a with specReview := a.specReview + 1 }
  | .codeReview => { a with codeReview := a.codeReview + 1 }
  | _ => { a with proof := a.proof + 1 }

/-- The whole decision for one item, as a total function. -/
def stepItem (limits : Attempts) (repeated : Bool) (failure : Option String) (st : Item)
    (e : ItemEvent) : Item :=
  match e with
  | .advance => { st with status := (apply st.status .advance 0 false none).status, blockedBy := [] }
  | .fail =>
      let left := min (limitOf limits st.status) 9 - usedOf st.attempts st.status
      let out := apply st.status .fail left repeated none
      { status := out.status
        attempts := bump st.attempts st.status
        lastFailure := failure
        blockedBy := if out.status == .escalated then [failure.getD "unknown"] else st.blockedBy }

end Pipe
