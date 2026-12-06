import { describe, expect, it } from "vitest";
import { checkAxioms, checkProbes, extractTheorems, findAxioms, findSorry, paperRefs } from "../src/shared/leanstmt.js";

const spec = `
import Mathlib

theorem add_zero' (n : Nat) : n + 0 = n := by sorry

/-- something -/
theorem sum_two (a b : Nat) : a + b = b + a := by sorry
`;

const probe = `
import Spec.Item
import Mathlib

theorem add_zero' (n : Nat) : n + 0 = n := by simp

theorem sum_two (a b : Nat) : a + b = b + a := by omega
`;

describe("extractTheorems", () => {
  it("reads name and statement of every sorry theorem", () => {
    const got = extractTheorems(spec);
    expect(got.map((t) => t.name)).toEqual(["add_zero'", "sum_two"]);
    expect(got[0]!.statement).toBe("(n : Nat) : n + 0 = n");
  });

  it("finds nothing in a file without sorry theorems", () => {
    expect(extractTheorems("theorem t : True := trivial")).toEqual([]);
  });
});

describe("checkProbes", () => {
  it("accepts a probe that restates every statement", () => {
    expect(checkProbes(spec, probe)).toEqual({ ok: true, problems: [] });
  });

  it("rejects a probe that restates something weaker", () => {
    const weak = "theorem add_zero' (n : Nat) : n = n := by simp\ntheorem sum_two (a b : Nat) : a + b = b + a := by omega";
    const out = checkProbes(spec, weak);
    expect(out.ok).toBe(false);
    expect(out.problems.join(" ")).toContain("add_zero'");
  });

  it("rejects a missing probe", () => {
    const out = checkProbes(spec, "theorem sum_two (a b : Nat) : a + b = b + a := by omega");
    expect(out.problems.some((p) => p.includes("misses add_zero'"))).toBe(true);
  });

  it("rejects an empty spec", () => {
    expect(checkProbes("", probe).ok).toBe(false);
  });
});

describe("source checks", () => {
  it("ignores sorry in comments", () => {
    expect(findSorry("-- sorry, later\ndef x := 1")).toEqual([]);
    expect(findSorry("theorem t : True := by sorry")).toHaveLength(1);
  });

  it("finds axioms and native_decide", () => {
    expect(findAxioms("axiom cheat : False")).toHaveLength(1);
    expect(findAxioms("example : 2 = 2 := by native_decide")).toHaveLength(1);
  });

  it("accepts only whitelisted axioms", () => {
    const out = "'f' depends on axioms: [propext, Classical.choice, my_axiom]";
    expect(checkAxioms(out, ["propext", "Classical.choice"])).toEqual({ ok: false, unexpected: ["my_axiom"] });
    expect(checkAxioms(out, ["propext", "Classical.choice", "my_axiom"]).ok).toBe(true);
  });
});


describe("paperRefs", () => {
  it("accepts a paper that cites a declared theorem", () => {
    const { refs, missing } = paperRefs("see \\leanref{SixDvdCubeSub} and \\leanref{Physlib.wkb_integral}", "theorem SixDvdCubeSub : 6 ∣ 1\ntheorem wkb_integral : True := trivial");
    expect(refs).toEqual(["SixDvdCubeSub", "Physlib.wkb_integral"]);
    expect(missing).toEqual([]);
  });

  it("flags a name the item never declared", () => {
    const { missing } = paperRefs("\\leanref{Ghost}", "theorem real_one : True := trivial");
    expect(missing).toEqual(["Ghost"]);
  });

  it("does not accept a mention inside a comment as a declaration", () => {
    const { missing } = paperRefs("\\leanref{zeta_poles}", "theorem a : True := trivial\ntheorem zeta_poless_notes : True := trivial");
    expect(missing).toEqual(["zeta_poles"]);
  });
});
