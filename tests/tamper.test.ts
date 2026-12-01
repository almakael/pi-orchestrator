import { describe, expect, it } from "vitest";
import { theoremNames } from "../src/shared/leanstmt.js";
import { scanProof } from "../src/shared/tamper.js";

const opts = { allowNativeDecide: true, allowedOptions: ["maxHeartbeats"] };
const scan = (text: string, o = opts) => scanProof("P.lean", text, o);

describe("proof source scan", () => {
  it("passes an ordinary proof", () => {
    expect(scan("theorem t : 1 + 1 = 2 := by norm_num\n-- sorry in a comment is fine\n")).toEqual([]);
  });

  it("catches an axiom, a sorry and metaprogramming", () => {
    expect(scan("axiom fake : False").map((v) => v.reason)).toEqual(["declares an axiom"]);
    expect(scan("theorem t : False := by sorry").map((v) => v.reason)).toEqual(["sorry"]);
    expect(scan("elab \"x\" : term => pure (mkSorry ...)").map((v) => v.reason)).toEqual(["metaprogramming"]);
  });

  it("allows only the whitelisted option", () => {
    expect(scan("set_option maxHeartbeats 400000 in\ntheorem t : True := trivial")).toEqual([]);
    expect(scan("set_option pp.universes true").map((v) => v.reason)).toEqual(["set_option pp.universes"]);
  });

  it("respects the native_decide switch", () => {
    const text = "theorem t : 2 + 2 = 4 := by native_decide";
    expect(scan(text)).toEqual([]);
    expect(scan(text, { allowNativeDecide: false, allowedOptions: [] }).map((v) => v.reason)).toEqual(["native_decide"]);
  });

  it("ignores text inside block comments", () => {
    expect(scan("/- axiom fake : False -/\ntheorem t : True := trivial")).toEqual([]);
  });
});

describe("theorem names", () => {
  it("follows namespace nesting", () => {
    const src = ["namespace Phys", "theorem a : True := trivial", "namespace Deep", "lemma b : True := trivial", "end Deep", "end Phys", "theorem c : True := trivial"].join("\n");
    expect(theoremNames(src)).toEqual(["Phys.a", "Phys.Deep.b", "c"]);
  });
});
