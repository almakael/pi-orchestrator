namespace Demo

/-- Adds two, the only behavior this fixture cares about. -/
def addTwo (n : Nat) : Nat := n + 2

theorem addTwo_zero : addTwo 0 = 2 := by rfl

end Demo
