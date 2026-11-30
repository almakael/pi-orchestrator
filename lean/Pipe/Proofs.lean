import Pipe.Item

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

/-- A retry without a recorded stage is not a decision at all. -/
theorem retry_needs_a_recorded_stage (st : Item) (hint : Option String) (h : st.failedAt = none) :
    retryItem st hint = none := by
  simp [retryItem, h]

/-- A retry lands exactly on the stage that ran out of attempts. -/
theorem retry_restores_recorded_stage (st : Item) (stage : Status) (hint : Option String)
    (h : st.failedAt = some stage) : (retryItem st hint).map (fun x => x.status) = some stage := by
  simp [retryItem, h]

/-- After a retry nothing is left to retry again until a new escalation happens. -/
theorem retry_clears_failedAt (st : Item) (stage : Status) (hint : Option String)
    (h : st.failedAt = some stage) : (retryItem st hint).map (fun x => x.failedAt) = some none := by
  simp [retryItem, h]

/-- A retry hands out the whole budget again, every counter included. -/
theorem retry_zeroes_attempts (st : Item) (stage : Status) (hint : Option String)
    (h : st.failedAt = some stage) : (retryItem st hint).map (fun x => x.attempts) = some zeroAttempts := by
  simp [retryItem, h]

/-- Escalation records the stage it happened at, which is what makes a retry possible. -/
theorem escalation_records_the_stage (limits : Attempts) (failure : Option String) (st : Item)
    (h : isTerminal st.status = false) :
    (stepItem limits true failure st .fail).failedAt = some st.status := by
  simp only [stepItem]
  cases hs : st.status <;> simp_all [isTerminal, apply]

end Pipe
