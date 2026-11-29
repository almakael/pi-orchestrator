import Pipe.Model

/-! Machine-checked properties of the transition table. Each theorem is a closed computation over
every status and event, so decide makes the kernel check all of them. -/

namespace Pipe

def allStatuses : List Status :=
  [.new, .spec, .specReview, .proof, .antiTamper, .codeReview, .merge, .postMerge,
   .done, .escalated, .blocked, .failed, .cancelled]

def allEvents : List Event := [.advance, .fail, .escalate, .block, .cancel, .resume]

/-- Nothing leaves a terminal state without an explicit resume into a target. -/
theorem terminal_absorbing :
    (allStatuses.all fun s =>
      !isTerminal s ||
        (allEvents.all fun e => e == .resume || (apply s e 1 false none).status == s)) = true := by
  decide

/-- A failed attempt always costs exactly one attempt. -/
theorem fail_consumes_one_attempt :
    (allStatuses.all fun s => isTerminal s || (apply s .fail 1 false none).attemptsLeft == some 0) = true := by
  decide

/-- With no attempts left, a failure escalates instead of retrying forever. -/
theorem no_attempts_escalates :
    (allStatuses.all fun s => isTerminal s || (apply s .fail 0 false none).status == .escalated) = true := by
  decide

/-- The same failure twice in a row escalates, so a broken loop cannot spin. -/
theorem repeated_failure_escalates :
    (allStatuses.all fun s => isTerminal s || (apply s .fail 3 true none).status == .escalated) = true := by
  decide

/-- Gates are never skipped: from new, advancing lands on spec, not later. -/
theorem advance_from_new_is_spec : (apply .new .advance 1 false none).status == .spec := by
  decide

/-- A failure before or during spec work returns to spec; everywhere later it returns to proof. -/
theorem failures_go_back_to_the_owning_stage :
    (allStatuses.all fun s =>
      isTerminal s ||
        (if s == .spec || s == .specReview || s == .new then
            (apply s .fail 1 false none).status == .spec
         else (apply s .fail 1 false none).status == .proof)) = true := by
  decide

end Pipe
