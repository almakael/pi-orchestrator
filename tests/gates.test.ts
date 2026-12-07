import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NO_SHELL_GATES, judgeProbe, judgeShell, shellGates, tail, testsRan, type GateVars } from "../src/shared/gates.js";
import { PROFILES } from "../src/shared/types.js";
import { DEFAULT_CONFIG, stale } from "../src/shared/config.js";
import { proofShell } from "../src/program/stages/proof.js";
import { foreignFiles, foreignStyleOf } from "../src/shared/state-core.js";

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
    for (const profile of PROFILES) {
      expect(shellGates(profile, "proof").length).toBeGreaterThan(0);
      for (const gate of shellGates(profile, "proof")) expect(gate.name).toBeTruthy();
    }
  });

  it("turns a successful triviality probe into a red gate", () => {
    expect(judgeShell({ exitCode: 0, output: "" }, "fail").verdict).toBe("red");
    expect(judgeShell({ exitCode: 1, output: "error: unsolved goals" }, "fail").verdict).toBe("green");
  });

  it("says why a gate has nothing to check instead of faking a failure", () => {
    const vars = { repo: "/r", specFiles: [], proofFiles: [], anchors: "", probeFile: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt", localBuild: "npm run typecheck", localTest: "npm test", paperFiles: [] };
    const proof = shellGates("lean-proof", "proof").find((g) => g.name === "proof_typecheck")!;
    expect(proof.command(vars)).toContain("no proof file was written");
    const spec = shellGates("lean-proof", "spec").find((g) => g.name === "spec_typecheck")!;
    expect(spec.command(vars)).toContain("no spec file was written");
  });

  it("quotes file names in commands", () => {
    const [gate] = shellGates("lean-proof", "proof");
    const cmd = gate!.command({ repo: "/r", specFiles: ["Spec/A.lean"], proofFiles: ["Proo/A.lean"], anchors: "", probeFile: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt", localBuild: "npm run typecheck", localTest: "npm test", paperFiles: [] });
    expect(cmd).toContain("'Proo/A.lean'");
  });
});

describe("gate registry", () => {
  const stages = ["spec", "proof", "antiTamper", "postMerge"] as const;

  it("every profile declares a hard gate or an explicit reason for every shell stage", () => {
    for (const profile of PROFILES) {
      for (const stage of stages) {
        const gates = shellGates(profile, stage);
        const reason = NO_SHELL_GATES[profile][stage];
        if (gates.length === 0) {
          expect(reason, profile + "/" + stage + " declares neither gates nor a reason").toBeTruthy();
        } else {
          expect(reason).toBeUndefined();
          expect(gates.some((x) => x.risk === "hard"), profile + "/" + stage + " has no hard gate").toBe(true);
        }
        const names = gates.map((x) => x.name);
        expect(new Set(names).size).toBe(names.length);
      }
    }
  });
});

describe("report profile", () => {
  const vars = {
    repo: "/r",
    specFiles: [],
    proofFiles: [],
    anchors: "",
    probeFile: "",
    build: "lake build",
    checkFile: "lake env lean",
    lint: "lean-fmt",
    localBuild: "npm run -s typecheck",
    localTest: "npm test",
    paperFiles: ["report/report.tex"],
    reportGate: "/pkg/scripts/report-gate.mjs",
    itemId: "t1",
    reportSeed: 7,
  };

  it("declares the report gates, and none of them decorative", () => {
    expect(shellGates("report", "spec").map((g) => g.name)).toEqual(["report_spec"]);
    expect(shellGates("report", "proof").map((g) => g.name)).toEqual(["report_proof"]);
    expect(shellGates("report", "antiTamper").map((g) => g.name)).toEqual(["report_evidence"]);
    // The figure review is enforced after the merge: an unreviewed figure cannot land silently.
    expect(shellGates("report", "postMerge").map((g) => g.name)).toEqual(["report_figures", "report_proof"]);
    for (const stage of ["spec", "proof", "antiTamper", "postMerge"] as const) {
      for (const gate of shellGates("report", stage)) expect(gate.risk).toBe("hard");
    }
  });

  it("calls the packaged gate script with the item, and the seed for the rerun", () => {
    expect(shellGates("report", "spec")[0]!.command(vars)).toBe("node '/pkg/scripts/report-gate.mjs' spec t1");
    expect(shellGates("report", "proof")[0]!.command(vars)).toBe("node '/pkg/scripts/report-gate.mjs' proof t1");
    expect(shellGates("report", "antiTamper")[0]!.command(vars)).toBe("node '/pkg/scripts/report-gate.mjs' evidence 7 t1");
    // No --allow-unreviewed: the merged report may not carry an unreviewed figure by default.
    expect(shellGates("report", "postMerge")[0]!.command(vars)).toBe("node '/pkg/scripts/report-gate.mjs' figures t1");
  });

  it("hands the configured toolchain to the gate that builds lean.json", () => {
    const named = { ...vars, lean: "/opt/lean/bin/lean", lake: "/opt/lean/bin/lake" };
    expect(shellGates("report", "proof")[0]!.command(named)).toBe(
      "LEAN='/opt/lean/bin/lean' LAKE='/opt/lean/bin/lake' node '/pkg/scripts/report-gate.mjs' proof t1",
    );
    // Nothing configured, nothing prepended: the gate script's own default is lean/lake from PATH.
    expect(shellGates("report", "proof")[0]!.command(vars)).toBe("node '/pkg/scripts/report-gate.mjs' proof t1");
  });

  it("gives a report writer no shell, so the numbers stay its input", () => {
    expect(proofShell({ ...DEFAULT_CONFIG, profile: "report" })).toBe("deny");
  });
});

describe("formatter gate", () => {
  const vars = { repo: "/r", specFiles: [], proofFiles: ["Proo/A.lean"], anchors: "", probeFile: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt", localBuild: "npm run -s typecheck", localTest: "npm test", paperFiles: [] };

  it("is mandatory: a missing formatter fails instead of skipping", () => {
    const gate = shellGates("lean-proof", "proof").find((g) => g.name === "lint")!;
    expect(gate.risk).toBe("hard");
    const cmd = gate.command(vars);
    expect(cmd).toContain("requires lean-fmt");
    expect(cmd).not.toContain("skipped");
  });

  it("corrects the proof before it checks it, so the commit holds the formatted file", () => {
    const gate = shellGates("lean-proof", "proof").find((g) => g.name === "lint")!;
    const cmd = gate.command(vars);
    // order matters: format, apply the lint fixes, then let the check decide
    expect(cmd.indexOf("format --check")).toBeLessThan(cmd.indexOf("format 'Proo/A.lean'"));
    expect(cmd).toContain("check --fix");
    const names = shellGates("lean-proof", "proof").map((g) => g.name);
    expect(names.indexOf("lint")).toBeLessThan(names.indexOf("proof_typecheck"));
  });
});

describe("conformance gate", () => {
  it("is declared for every stage of the self-improvement profile", () => {
    expect(shellGates("ts-code", "proof").map((g) => g.name)).toContain("conformance");
    expect(shellGates("ts-code", "postMerge").map((g) => g.name)).toContain("conformance");
  });

  it("runs the project's own verify before a self-run merges", () => {
    // verify is what keeps the orchestrator's own Lean side in step with its TypeScript tables.
    const gate = shellGates("ts-code", "postMerge").find((g) => g.name === "verify")!;
    expect(gate.risk).toBe("hard");
    expect(gate.command({} as never)).toContain("--if-present -s verify");
  });

  it("follows the project's own scripts and tolerates a missing conformance script", () => {
    const vars = { repo: "/r", specFiles: [], proofFiles: [], anchors: "", probeFile: "", build: "lake build", checkFile: "x", lint: "y", localBuild: "npm run -s typecheck", localTest: "npm test", paperFiles: [] };
    const byName = Object.fromEntries(shellGates("ts-code", "proof").map((g) => [g.name, g.command(vars)]));
    expect(byName.typecheck).toBe("npm run -s typecheck");
    expect(byName.conformance).toContain("--if-present");
    expect(shellGates("ts-code", "antiTamper").find((g) => g.name === "test")!.command(vars)).toBe("npm test");
  });
});

describe("proofShell", () => {
  it("gives a ts-code prover no shell at all by default", () => {
    const cfg = { ...DEFAULT_CONFIG, profile: "ts-code" as const };
    expect(proofShell(cfg)).toBe("deny");
    expect(proofShell({ ...cfg, profile: "lean-proof" })).toBe("unconfined");
    expect(proofShell({ ...cfg, agentShell: "unconfined" })).toBe("unconfined");
    expect(proofShell({ ...cfg, profile: "lean-proof", agentShell: "deny" })).toBe("deny");
  });
});

describe("foreignFiles", () => {
  it("leaves a file to the item that owns it", () => {
    const items = [{ id: "a", files: ["src/math.ts"] }, { id: "b", files: ["test/b.test.ts"] }];
    expect(foreignFiles(["test/b.test.ts", "src/other.ts"], items, "a")).toEqual(["test/b.test.ts"]);
    expect(foreignFiles(["src/math.ts"], items, "a")).toEqual([]);
  });
});

describe("stale", () => {
  it("calls a silent active run dead after three budgets, and leaves the rest alone", () => {
    const base = { startedAt: 0, updatedAt: 0 } as never;
    expect(stale({ ...(base as object), status: "active" } as never, 1000, 3000)).toBe(false);
    expect(stale({ ...(base as object), status: "active" } as never, 1000, 3001)).toBe(true);
    expect(stale({ ...(base as object), status: "done" } as never, 1000, 999_999)).toBe(false);
  });
});

describe("testsRan", () => {
  it("is red only when the runner reports zero passes", () => {
    expect(testsRan("ℹ tests 0\nℹ pass 0\nℹ fail 0").verdict).toBe("red");
    expect(testsRan("ℹ pass 15").verdict).toBe("green");
    expect(testsRan("Tests  104 passed (104)").detail).toBe("104 test(s) ran");
    expect(testsRan("Tests  0 passed (0)").verdict).toBe("red");
    expect(testsRan("ok 3 tests").detail).toBe("no test count in the output");
  });
});

describe("judgeProbe", () => {
  it("is red when the probe compiles", () => {
    expect(judgeProbe({ exitCode: 0, output: "" }).verdict).toBe("red");
  });

  it("is green only when Lean rejected the proof", () => {
    expect(judgeProbe({ exitCode: 1, output: "error: unsolved goals" }).verdict).toBe("green");
  });

  it("is red when the probe never ran", () => {
    expect(judgeProbe({ exitCode: 1, output: "no such file or directory (error code: 2)" }).verdict).toBe("red");
    expect(judgeProbe({ exitCode: 1, output: "unknown module prefix 'Demo'" }).verdict).toBe("red");
  });
});

describe("tail", () => {
  it("keeps the last lines", () => {
    expect(tail("a\nb\nc", 2)).toBe("b\nc");
  });
});

describe("no_todo gate", () => {
  const sandboxes: string[] = [];

  const git = (repo: string, args: string[]): string => {
    const done = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    if (done.status !== 0) throw new Error("git " + args.join(" ") + " failed: " + (done.stderr ?? ""));
    return done.stdout ?? "";
  };

  const put = (file: string, text: string): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  // A base commit plus the prover's uncommitted work: exactly what its worktree looks like mid-stage.
  const sandbox = (): string => {
    const repo = mkdtempSync(join(tmpdir(), "pipe-no-todo-"));
    sandboxes.push(repo);
    spawnSync("git", ["init", "-q", repo], { encoding: "utf8" });
    put(join(repo, "src/math.ts"), "export const add = (a: number, b: number): number => a + b;\n");
    put(join(repo, "README.md"), "TODO: this file was committed before the item started, so it is not the item's\n");
    git(repo, ["add", "-A"]);
    git(repo, ["-c", "user.email=pipe@example.com", "-c", "user.name=pipe", "commit", "-q", "-m", "base"]);
    return repo;
  };

  const vars = (repo: string): GateVars =>
    ({ repo, specFiles: [], proofFiles: [], anchors: "", probeFile: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt", localBuild: "npm run -s typecheck", localTest: "npm test", paperFiles: [] }) as unknown as GateVars;

  // Judged exactly as the program judges a gate: the JSON verdict line, exit code authoritative.
  const noTodo = (repo: string): ReturnType<typeof judgeShell> => {
    const gate = shellGates("ts-code", "proof").find((g) => g.name === "no_todo");
    if (gate === undefined) throw new Error("the ts-code proof stage declares no no_todo gate");
    const run = spawnSync("sh", ["-c", "cd " + JSON.stringify(repo) + " && " + gate.command(vars(repo))], { encoding: "utf8", timeout: 120_000 });
    return judgeShell({ exitCode: typeof run.status === "number" ? run.status : 1, output: (run.stdout ?? "") + (run.stderr ?? "") });
  };

  afterEach(() => {
    while (sandboxes.length > 0) rmSync(sandboxes.pop()!, { recursive: true, force: true });
  });

  it("declares a hard no_todo gate in the ts-code proof stage", () => {
    const gate = shellGates("ts-code", "proof").find((g) => g.name === "no_todo");
    expect(gate, "the ts-code proof stage must record a gate named no_todo").toBeDefined();
    expect(gate!.risk, "a TODO in what the prover wrote has to stop the merge, so the gate is hard").toBe("hard");
    expect(gate!.timeoutMs, "a scan of the changed files is seconds, not minutes").toBeLessThanOrEqual(60_000);
  });

  it("stays green when the item changed nothing at all", () => {
    expect(noTodo(sandbox()).verdict).toBe("green");
  });

  it("stays green when every changed file is free of TODO and FIXME", () => {
    const repo = sandbox();
    put(join(repo, "src/math.ts"), "export const add = (a: number, b: number): number => a + b; // sums two numbers\n");
    const verdict = noTodo(repo);
    expect(verdict.verdict, "a plain comment is not a leftover").toBe("green");
  });

  it("goes red and names the offending file when a changed file carries a TODO comment", () => {
    const repo = sandbox();
    put(join(repo, "src/math.ts"), "export const add = (a: number, b: number): number => a + b; // TODO: handle overflow\n");
    const verdict = noTodo(repo);
    expect(verdict.verdict).toBe("red");
    expect(verdict.detail, "the detail has to say which file offends, not just that something does").toContain("src/math.ts");
  });

  it("goes red on a FIXME in a file the item added", () => {
    const repo = sandbox();
    put(join(repo, "src/parse.ts"), "// FIXME: negative numbers break the parser\nexport const parse = (s: string): number => Number(s);\n");
    const verdict = noTodo(repo);
    expect(verdict.verdict, "a new untracked file is a file the item changed").toBe("red");
    expect(verdict.detail).toContain("src/parse.ts");
  });

  it("leaves a TODO in a file the item never touched alone", () => {
    const repo = sandbox();
    put(join(repo, "src/math.ts"), "export const add = (a: number, b: number): number => a + b; // total\n");
    const verdict = noTodo(repo);
    expect(verdict.verdict, "the committed TODO in README.md is not the item's doing").toBe("green");
  });
});

describe("paper gates", () => {
  const base = { repo: "/r", specFiles: [], proofFiles: [], anchors: "", probeFile: "", build: "lake build", checkFile: "lake env lean", lint: "lean-fmt", localBuild: "npm run -s typecheck", localTest: "npm test" };

  it("compiles a paper only when the item ships one", () => {
    const gate = shellGates("lean-proof", "antiTamper").find((g) => g.name === "paper_build")!;
    expect(gate.command({ ...base, paperFiles: [] })).toBe("true");
    expect(gate.command({ ...base, paperFiles: ["paper/report.tex"] })).toContain("latexmk");
  });

  it("treats a Mathlib or Physlib project as owning its style", () => {
    expect(foreignStyleOf('require mathlib from git "https://github.com/leanprover-community/mathlib4"')).toBe(true);
    expect(foreignStyleOf('name = "Physlib"')).toBe(true);
    expect(foreignStyleOf('name = "Demo"')).toBe(false);
  });
});
