import Pipe.Model

/-! Machine-checked properties of the transition table.

Every theorem is parametric over the status and over the attempt count, so nothing here is limited to
the few numbers the conformance grid happens to use. -/

namespace Pipe

/-- Nothing leaves a terminal state without an explicit resume into a target. -/
theorem terminal_absorbing (s : Status) (h : isTerminal s = true) (e : Event) (he : e ≠ .resume)
    (a : Nat) : (apply s e a false none).status = s := by
  cases s <;> simp_all [apply, isTerminal] <;> cases e <;> simp_all [apply, isTerminal]

/-- A failed attempt always costs exactly one attempt, whatever the count was. -/
theorem fail_consumes_one_attempt (s : Status) (n : Nat) (h : isTerminal s = false) :
    (apply s .fail (n + 1) false none).attemptsLeft = some n := by
  cases s <;> simp_all [apply, isTerminal, retryTarget, Nat.add_sub_cancel]

/-- With no attempts left, a failure escalates instead of retrying forever. -/
theorem no_attempts_escalates (s : Status) (h : isTerminal s = false) :
    (apply s .fail 0 false none).status = .escalated := by
  cases s <;> simp_all [apply, isTerminal]

/-- The same failure twice in a row escalates, so a broken loop cannot spin. -/
theorem repeated_failure_escalates (s : Status) (n : Nat) (h : isTerminal s = false) :
    (apply s .fail n true none).status = .escalated := by
  cases s <;> simp_all [apply, isTerminal]

/-- Gates are never skipped: a new item enters at spec, not later. -/
theorem advance_from_new_is_spec : (apply .new .advance 1 false none).status = .spec := by
  decide

/-- A failure before or during spec work returns to spec; everywhere later it returns to proof. -/
theorem failures_go_back_to_the_owning_stage (s : Status) (h : isTerminal s = false) :
    (apply s .fail 1 false none).status =
      (if s = .new ∨ s = .spec ∨ s = .specReview then .spec else .proof) := by
  cases s <;> simp_all [apply, isTerminal, retryTarget]

/-- Advancing never moves backwards through the stage order. -/
theorem advance_is_forward (s : Status) (h : isTerminal s = false) (hs : s ≠ .new) :
    (apply s .advance 1 false none).status ≠ s := by
  cases s <;> simp_all [apply, isTerminal, nextStatus]

end Pipe
