import { describe, expect, it } from "vitest";
import { specImports, withSpecGlobs } from "../src/shared/lakefile.js";

const BASE = `name = "demo"
version = "0.1.0"
defaultTargets = ["Demo"]

[[lean_lib]]
name = "Spec"
globs = ["Spec.Old"]

[[lean_lib]]
name = "Demo"
`;

describe("lakefile wiring", () => {
  it("rewrites only the Spec block", () => {
    const out = withSpecGlobs(BASE, ["Spec.B", "Spec.A"]);
    expect(out).toContain('globs = ["Spec.A", "Spec.B"]');
    expect(out).toContain('name = "Demo"');
    expect(out).not.toContain("Spec.Old");
    expect(out.split("[[lean_lib]]").length).toBe(3);
  });

  it("adds the Spec block when the file has none", () => {
    const out = withSpecGlobs('name = "demo"\n\n[[lean_lib]]\nname = "Demo"\n', ["Spec.X"]);
    expect(out).toContain('name = "Spec"');
    expect(out).toContain('globs = ["Spec.X"]');
    expect(out).toContain('name = "Demo"');
  });

  it("puts Spec into defaultTargets so a plain build compiles it", () => {
    const out = withSpecGlobs(BASE, ["Spec.A"]);
    expect(out).toContain('defaultTargets = ["Demo", "Spec"]');
    expect(withSpecGlobs(out, ["Spec.A"])).toBe(out);
  });

  it("drops the block when nothing is imported", () => {
    const out = withSpecGlobs(BASE, []);
    expect(out).not.toContain('name = "Spec"');
    expect(out).toContain('name = "Demo"');
  });

  it("is idempotent", () => {
    const once = withSpecGlobs(BASE, ["Spec.A"]);
    expect(withSpecGlobs(once, ["Spec.A"])).toBe(once);
  });

  it("reads imports and ignores comments", () => {
    const sources = ["import Spec.A\nimport Spec.B\n-- import Spec.C\n", "import Demo.Basic\nimport Spec.A\n"];
    expect(specImports(sources)).toEqual(["Spec.A", "Spec.B"]);
  });
});
