import Pipe.Model

/-! Prints the table in a canonical text form; scripts/conformance.mjs diffs it against the
TypeScript implementation. Two sources agree only if every row matches. -/

open Pipe

def statusName : Status -> String
  | .new => "new" | .spec => "spec" | .specReview => "specReview" | .proof => "proof"
  | .antiTamper => "antiTamper" | .codeReview => "codeReview" | .merge => "merge"
  | .postMerge => "postMerge" | .done => "done" | .escalated => "escalated"
  | .blocked => "blocked" | .failed => "failed" | .cancelled => "cancelled"

def eventName : Event -> String
  | .advance => "advance" | .fail => "fail" | .escalate => "escalate"
  | .block => "block" | .cancel => "cancel" | .resume => "resume"

def attemptsText : Option Nat -> String
  | none => "-"
  | some n => toString n

def row (s : Status) (e : Event) (a : Nat) (r : Bool) : String :=
  let out := apply s e a r (if e == .resume then some .proof else none)
  statusName s ++ "|" ++ eventName e ++ "|" ++ toString a ++ "|" ++ toString r ++ " -> " ++
    statusName out.status ++ "|" ++ attemptsText out.attemptsLeft

def main : IO Unit := do
  for s in [Status.new, .spec, .specReview, .proof, .antiTamper, .codeReview, .merge, .postMerge,
            .done, .escalated, .blocked, .failed, .cancelled] do
    for e in [Event.advance, .fail, .escalate, .block, .cancel, .resume] do
      for a in [0, 1, 2] do
        for r in [false, true] do
          IO.println (row s e a r)
