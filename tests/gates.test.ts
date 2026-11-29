import { describe, expect, it } from "vitest";
import { judgeShell, shellGates, tail } from "../src/shared/gates.js";

describe("judgeShell", () => {
  it("reads the JSON verdict line", () => {
    expect(judgeShell({ exitCode: 0, output: "noise\n{\"ok\":false,\"detail\":\"3 sorries\"}" })).toEqual({ verdict: "red", detail: "3 sorries" });
    expect(judgeShell({ exitCode: 0, output: "{\"ok\":true,\"detail\":\"clean\"}" }).verdict).toBe("green");
  });

  it("trusts a non-zero exit even when the body says ok", () => {
    expect(judgeShell({ exitCode: 1, output: "{\"ok\":true}" }).verdict).toBe("red");
  });

  it("falls back to the exit code without JSON", () => {
    expect(judgeShell({ exitCode: 0, output: "built 12 files" }).verdict).toBe("green");
    expect(judgeShell({ exitCode: 2, output: "error: unknown identifier" }).verdict).toBe("red");
  });
});

describe("gate declarations", () => {
  it("gives every profile a proof gate and no dangling stage", () => {
    for (const profile of ["lean-proof", "lean-research", "equivalence", "ts-code"] as const) {
      expect(shellGates(profile, "proof").length).toBeGreaterThan(0);
      for (const gate of shellGates(profile, "proof")) expect(gate.name).toBeTruthy();
    }
  });

  it("quotes file names in commands", () => {
    const [gate] = shellGates("lean-proof", "proof");
    const cmd = gate!.command({ repo: "/r", specFiles: ["Spec/A.lean"], proofFiles: ["Proo/A.lean"], anchors: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt" });
    expect(cmd).toContain("'Proo/A.lean'");
  });
});

describe("tail", () => {
  it("keeps the last lines", () => {
    expect(tail("a\nb\nc", 2)).toBe("b\nc");
  });
});
