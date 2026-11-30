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
  /-- The stage that ran out of attempts; set by a step that escalates, cleared by a retry. -/
  failedAt : Option Status
  /-- Last human hint, kept across retries until a new one arrives. -/
  hint : Option String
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
        blockedBy := if out.status == .escalated then [failure.getD "unknown"] else st.blockedBy
        failedAt := if out.status == .escalated then some st.status else st.failedAt
        hint := st.hint }

def zeroAttempts : Attempts := ⟨0, 0, 0, 0⟩

/-- A new hint replaces the old one; an absent or empty hint keeps it. -/
def hintAfter (old : Option String) (hint : Option String) : Option String :=
  match hint with
  | none => old
  | some h => if h.isEmpty then old else some h

/-- Retry: an item that ran out goes back to the stage recorded in `failedAt`, with a fresh budget.
Mirrors `retryCore` in src/shared/state-core.ts; the conformance grid compares the two. -/
def retryItem (st : Item) (hint : Option String) : Option Item :=
  match st.failedAt with
  | none => none
  | some stage =>
      some { status := stage
             attempts := zeroAttempts
             lastFailure := none
             blockedBy := []
             failedAt := none
             hint := hintAfter st.hint hint }

end Pipe
