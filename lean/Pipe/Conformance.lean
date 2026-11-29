import Pipe.Model

/-! Prints the machine's behaviour in a canonical text form; scripts/conformance.mjs diffs it against
the TypeScript implementation. Two things are checked: every single transition, and closed walks of
events where the attempt counter has to carry over between steps. -/

open Pipe

def statusText : Status -> String
  | .new => "new" | .spec => "spec" | .specReview => "specReview" | .proof => "proof"
  | .antiTamper => "antiTamper" | .codeReview => "codeReview" | .merge => "merge"
  | .postMerge => "postMerge" | .done => "done" | .escalated => "escalated"
  | .blocked => "blocked" | .failed => "failed" | .cancelled => "cancelled"

def eventText : Event -> String
  | .advance => "advance" | .fail => "fail" | .escalate => "escalate"
  | .block => "block" | .cancel => "cancel" | .resume => "resume"

def optText : Option Nat -> String
  | none => "-"
  | some n => toString n

def row (s : Status) (e : Event) (a : Nat) (r : Bool) : String :=
  let out := apply s e a r (if e == .resume then some .proof else none)
  "one|" ++ statusText s ++ "|" ++ eventText e ++ "|" ++ toString a ++ "|" ++ toString r ++ " -> " ++
    statusText out.status ++ "|" ++ optText out.attemptsLeft

/-- A deterministic walk: the same arithmetic on both sides, so no random seed has to travel. -/
def walkEvents (k : Nat) (len : Nat) : List Event :=
  (List.range len).map fun i =>
    allEvents.getD ((k * 7 + i * 3 + k * i) % allEvents.length) .advance

def walkRow (s : Status) (a : Nat) (k : Nat) : String :=
  let fin := (walkEvents k 12).foldl step { status := s, attempts := a }
  "walk|" ++ statusText s ++ "|" ++ toString a ++ "|" ++ toString k ++ " -> " ++
    statusText fin.status ++ "|" ++ toString fin.attempts

def main : IO Unit := do
  for s in allStatuses do
    for e in allEvents do
      for a in [0, 1, 2] do
        for r in [false, true] do
          IO.println (row s e a r)
  for s in allStatuses do
    for a in [0, 1, 2] do
      for k in List.range 40 do
        IO.println (walkRow s a k)
