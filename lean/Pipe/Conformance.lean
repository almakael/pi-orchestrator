import Pipe.Item
import Pipe.Ownership

/-! Prints the machine's behaviour in a canonical text form; scripts/conformance.mjs diffs it against
the TypeScript implementation. Three levels: single transitions, closed walks where the counter carries
over, and item steps where attempts, escalating and `blockedBy` all interact. -/

open Pipe

def statusText : Status -> String
  | .new => "new" | .spec => "spec" | .specReview => "specReview" | .proof => "proof"
  | .antiTamper => "antiTamper" | .codeReview => "codeReview" | .merge => "merge"
  | .postMerge => "postMerge" | .done => "done" | .escalated => "escalated"
  | .blocked => "blocked" | .failed => "failed" | .cancelled => "cancelled"

def eventText : Event -> String
  | .advance => "advance" | .fail => "fail" | .escalate => "escalate"
  | .block => "block" | .cancel => "cancel" | .resume => "resume" | .hold => "hold"

def itemEventText : ItemEvent -> String
  | .advance => "advance" | .fail => "fail"

def optStatusText : Option Status -> String
  | none => "-"
  | some s => statusText s

def hintText : Option String -> String
  | none => "-"
  | some s => s

def optText : Option Nat -> String
  | none => "-"
  | some n => toString n

def lastText : Option String -> String
  | none => "null"
  | some s => s

def attemptsText (a : Attempts) : String :=
  toString a.spec ++ "," ++ toString a.specReview ++ "," ++ toString a.proof ++ "," ++
    toString a.codeReview

/-- Only the counter of the current stage is loaded, the rest stay at zero. -/
def withUsed (s : Status) (n : Nat) : Attempts :=
  match fieldOf s with
  | .spec => { spec := n, specReview := 0, proof := 0, codeReview := 0 }
  | .specReview => { spec := 0, specReview := n, proof := 0, codeReview := 0 }
  | .codeReview => { spec := 0, specReview := 0, proof := 0, codeReview := n }
  | _ => { spec := 0, specReview := 0, proof := n, codeReview := 0 }

def defaultLimits : Attempts := { spec := 2, specReview := 2, proof := 3, codeReview := 2 }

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

def itemRow (s : Status) (e : ItemEvent) (used : Nat) (last : Option String)
    (failedAt : Option Status) : String :=
  let st : Item := { status := s, attempts := withUsed s used, lastFailure := last, blockedBy := [],
                     failedAt := failedAt, hint := none }
  let failure : Option String := if e == .fail then some "boom" else none
  let repeated : Bool := decide (last = failure) && failure.isSome
  let out := stepItem defaultLimits repeated failure st e
  "item|" ++ statusText s ++ "|" ++ itemEventText e ++ "|" ++ toString used ++ "|" ++ lastText last ++
    "|" ++ optStatusText failedAt ++ " -> " ++
    statusText out.status ++ "|" ++ attemptsText out.attempts ++ "|" ++ lastText out.lastFailure ++ "|" ++
    toString out.blockedBy.length ++ "|" ++ optStatusText out.failedAt

def claimGrid : List (List String) :=
  [["Spec/A.lean"], ["Spec/A.lean", "Demo/Basic.lean"], ["Demo/Basic.lean", "Spec/"]]

def plans : List (List (String × List String)) :=
  [ [("a", ["Spec/A.lean"]), ("b", ["Demo/Basic.lean"])]
  , [("a", ["Spec/A.lean"]), ("b", ["Spec/A.lean", "Demo/Basic.lean"])]
  , [("a", ["Spec/"]), ("b", ["Spec/"])]
  ]

def joinText (xs : List String) : String := String.intercalate "," xs

def planText (items : List (String × List String)) : String :=
  String.intercalate ";" (items.map fun it => it.1 ++ ":" ++ joinText it.2)

def overlapRow (a b : List String) : String :=
  "ov|" ++ joinText a ++ "|" ++ joinText b ++ " -> " ++ joinText (overlaps a b)

def sharedRow (plan : List (String × List String)) : String :=
  "sh|" ++ planText plan ++ " -> " ++
    String.intercalate ";" ((sharedClaims plan).map fun p => p.1 ++ ":" ++ joinText p.2)

def repairRow (plan : List (String × List String)) : String :=
  "rp|" ++ planText plan ++ " -> " ++ planText (repairClaims plan)

/-- A small representative set: every rule of the selector is reachable inside it. -/
def failedAtGrid : List (Option Status) := [none, some .spec, some .proof, some .done]

def retryRow (s : Status) (failedAt : Option Status) (oldHint : Option String)
    (hint : Option String) : String :=
  let st : Item := { status := s, attempts := ⟨0, 0, 0, 0⟩, lastFailure := none, blockedBy := [],
                     failedAt := failedAt, hint := oldHint }
  let head := "retry|" ++ statusText s ++ "|" ++ optStatusText failedAt ++ "|" ++ hintText oldHint ++
    "|" ++ hintText hint
  match retryItem st hint with
  | none => head ++ " -> -"
  | some out =>
      head ++ " -> " ++ statusText out.status ++ "|" ++ attemptsText out.attempts ++ "|" ++ hintText out.hint

def batchStatuses : List Status := [.new, .spec, .specReview, .merge, .postMerge, .done, .escalated]

def batchParks : List (List Nat) := [[], [0], [1]]

def batchRow (statuses : List Status) (parked : List Nat) (limit : Nat) : String :=
  "batch|" ++ joinText (statuses.map statusText) ++ "|" ++ joinText (parked.map toString) ++ "|" ++
    toString limit ++ " -> " ++ (match (batch statuses parked limit).map toString with
      | [] => "-"
      | l => joinText l)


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
  for s in allStatuses do
    for e in [ItemEvent.advance, .fail] do
      for used in [0, 1, 2, 3] do
        for last in [none, some "boom", some "other"] do
          for failedAt in failedAtGrid do
            IO.println (itemRow s e used last failedAt)
  for s in allStatuses do
    for failedAt in failedAtGrid do
      for oldHint in [none, some "old"] do
        for hint in [none, some "omega"] do
          IO.println (retryRow s failedAt oldHint hint)
  for a in claimGrid do
    for b in claimGrid do
      IO.println (overlapRow a b)
  for plan in plans do
    IO.println (sharedRow plan)
    IO.println (repairRow plan)
  for a in batchStatuses do
    for b in batchStatuses do
      for c in batchStatuses do
        for park in batchParks do
          for limit in [1, 2, 4] do
            IO.println (batchRow [a, b, c] park limit)
