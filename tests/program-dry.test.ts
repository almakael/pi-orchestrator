import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import type { RunState } from "../src/shared/types.js";

import { bundleProgram } from "../scripts/bundle.mjs";
const bundle = async (): Promise<string> => bundleProgram();

interface World {
  /** ts-code runs the same stages with different gates and no Lean artifacts at all. */
  profile: "lean-proof" | "ts-code";
  /** The prover has written its source, so git reports it as changed. */
  proverDone: boolean;
  files: Map<string, string>;
  commands: string[];
  /** Prompt text of every agent call, so a hint can be traced into the model. */
  tasks: string[];
  state: RunState;
  specBody: string;
  probeBody: string;
  trivialProbe: boolean;
  tamper: boolean;
  /** Number of merge attempts that should fail with an index.lock, as a second run would cause. */
  mergeLocked: number;
  /** Merge fails with a real content conflict, and git names this file. */
  mergeConflict: string | null;
  planItems: string[];
  concurrency: number;
  /** Files of the item already exist on the base branch, so git reports them modified, not new. */
  trackedSpecs: boolean;
  /** The main checkout is dirty in the item's own files: an agent escaped its worktree. */
  mainDirty: boolean;
  /** The spec agent also writes a helper module that it never declared. */
  extraSpecFile: boolean;
  /** Extra line smuggled into the proof file by the prover. */
  cheat: string;
  /** The prover closes a different statement than the spec declared. */
  wrongTheorem: boolean;
  /** A retried prover gets it right: the second sample closes the declared statement. */
  fixOnRetry: boolean;
  /** How many times the prover agent ran. */
  proofCalls: number;
  /** The spec's tests already pass with no implementation: a vacuous spec. */
  tsTestsPassEarly: boolean;
  /** The spec's own file admits the requirement contradicts itself. */
  contradiction: boolean;
  /** The plan agent quotes two incompatible clauses; the pipeline checks the quotes against the text. */
  planContradiction: string[] | null;
  /** The test file lands outside the project's tsconfig include, so the build never compiles it. */
  specOutsideBuild: boolean;
  /** The spec agent reports a contradiction in a question instead of writing it into the file. */
  specAsksContradiction: boolean;
  /** Content of the declared test file on the base ref: what \`git show main:<file>\` answers. */
  specBase: string;
  /** Samples the proof stage may draw in one tick. */
  proofAttempts: number;
  /** Axioms the stub audit reports. */
  auditAxioms: string;
  /** Every report the program produced, in order. */
  reports: string[];
  /** The spec agent answers with absolute paths instead of repo-relative ones. */
  absoluteSpecPaths: boolean;
  /** Extra modules the prover scatters around. */
  extraProofFiles: number;
  /** The first N spec calls die on the network. */
  specTimeouts: number;
  /** The agent never settles: wait() returns a running snapshot, as a hung call would. */
  agentHangs: boolean;
  /** Run the numeric scout before the spec. */
  hypothesis: boolean;
  /** The spec ignores the scout's anchors. */
  dropsAnchors: boolean;
}

const STATE_PATH = "/repo/.pi/pipe/runs/r-1/state.json";

const stateOf = (w: World): RunState => JSON.parse(w.files.get(STATE_PATH)!) as RunState;

/** Start the run and tick until the pipeline stops asking for another tick. */
async function settle(code: string, w: World, max = 12): Promise<string[]> {
  const statuses: string[] = [];
  let action = "start";
  for (let i = 0; i < max; i++) {
    const out = await run(code, w, action);
    action = "tick";
    w.state = stateOf(w);
    statuses.push(w.state.items[0]?.status ?? "none");
    if (!out.nextTick) break;
  }
  return statuses;
}

function world(over: Partial<World> = {}): World {
  const state: RunState = {
    version: 1,
    run: "r-1",
    profile: over.profile ?? "lean-proof",
    requirement: "prove that adding two to zero gives two",
    repo: "/repo",
    baseRef: "main",
    branch: "pipe/r-1",
    ticks: 0,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    status: "active",
    items: [],
    merge: { mergedInto: null, postMerge: null },
    questions: [],
  };
  const ts = over.profile === "ts-code";
  return {
    profile: "lean-proof",
    proverDone: false,
    ...over,
    files: new Map([
      ["/repo/.pi/pipe/config.json", JSON.stringify(ts
        ? { profile: "ts-code", concurrency: over.concurrency ?? 1, tickBudgetMs: 600000, agentTimeoutMs: 300000, commands: { build: "x", checkFile: "y", lint: "z", localBuild: "npm run -s typecheck", localTest: "npm test" } }
        : { concurrency: over.concurrency ?? 1, tickBudgetMs: 600000, agentTimeoutMs: 300000, proofAttempts: over.proofAttempts ?? 1, hypothesis: { enabled: over.hypothesis ?? false } })],
      ...(ts ? [["/repo/.pi/pipe/work/r-1/t1/test/t1.test.ts", "import { test } from \"node:test\";\n" + [1, 2, 3, 4].map((n) => "test(\"case " + n + "\", () => {});\n").join("")] as [string, string]] : []),
      [STATE_PATH, JSON.stringify(state)],
      ...readdirSync(new URL("../prompts/", import.meta.url)).map((name): [string, string] => [
        "/pkg/prompts/" + name,
        readFileSync(new URL("../prompts/" + name, import.meta.url), "utf8"),
      ]),
      ...["t1", "t2"].flatMap((id): Array<[string, string]> => {
        const base = "/repo/.pi/pipe/work/r-1/" + id;
        return [
          [base + "/Spec/" + id + ".lean", "theorem add_zero_" + id + " : (0 : Nat) + 2 = 2 := by sorry\n"],
          [base + "/Spec/" + id + ".Probe.lean", "theorem add_zero_" + id + " : (0 : Nat) + 2 = 2 := by simp\n"],
          [base + "/Spec/" + id + ".Anchors.lean", over.dropsAnchors ? "#guard True\n" : "#guard (0 + 2) = 2\n"],
          [base + "/Check-" + id + ".lean", "#print axioms add_zero_" + id + "\n"],
          [base + "/Proo/" + id + ".lean", "theorem " + (over.wrongTheorem ? "something_else_" + id : "add_zero_" + id) + " : (0 : Nat) + 2 = 2 := by simp\n" + (over.cheat ? "\n" + over.cheat + "\n" : "")],
        ];
      }),
    ]),
    commands: [],
    tasks: [],
    state,
    specBody: "theorem add_zero' : (0 : Nat) + 2 = 2 := by sorry\n",
    probeBody: "theorem add_zero' : (0 : Nat) + 2 = 2 := by simp\n",
    trivialProbe: false,
    tamper: false,
    mergeLocked: 0,
    mergeConflict: null,
    planItems: ["t1"],
    concurrency: 1,
    trackedSpecs: false,
    mainDirty: false,
    extraSpecFile: false,
    cheat: "",
    wrongTheorem: false,
    fixOnRetry: false,
    proofCalls: 0,
    tsTestsPassEarly: false,
    contradiction: false,
    planContradiction: null,
    specOutsideBuild: false,
    specAsksContradiction: false,
    specBase: "",
    proofAttempts: 1,
    auditAxioms: "propext, Classical.choice, Quot.sound",
    reports: [],
    absoluteSpecPaths: false,
    extraProofFiles: 0,
    specTimeouts: 0,
    agentHangs: false,
    hypothesis: false,
    dropsAnchors: false,
    ...over,
  };
}

function shell(w: World, command: string): { exitCode: number; output: string } {
  w.commands.push(command);
  const is = (needle: string) => command.includes(needle);
  if (w.profile === "ts-code") {
    if (is("git ls-files")) return { exitCode: 0, output: "src/math.ts\ntest/t1.test.ts\n" };
    // The main checkout is asked about too; only a command naming the worktree describes the item.
    if (is("status --porcelain") && is("work/r-1")) return { exitCode: 0, output: "?? test/t1.test.ts\n" + (w.proverDone ? "?? src/math.ts\n" : "") };
    if (is("status --porcelain")) return { exitCode: 0, output: w.mainDirty ? "?? test/t1.test.ts\n" : "" };
    if (is("npm test")) {
      // Before the implementation exists the suite is red; a suite already green proves nothing.
      if (!w.proverDone && !w.tsTestsPassEarly) return { exitCode: 1, output: "Error: sum is not a function" };
      return { exitCode: 0, output: "\u2139 tests 4\n\u2139 pass 4\n\u2139 fail 0" };
    }
    // The gate reads the base ref to count only added cases; a new file has no base to read.
    if (is(" show ")) return { exitCode: w.specBase === "" ? 128 : 0, output: w.specBase };
    return { exitCode: 0, output: "" };
  }
  if (is("test -d") && is("&& echo present")) return { exitCode: 0, output: "present" };
  if (is("worktree add") || is("rev-parse HEAD")) return { exitCode: 0, output: "commit123" };
  if (is("diff --name-only --diff-filter=U")) return { exitCode: w.mergeConflict ? 0 : 0, output: w.mergeConflict ?? "" };
  if (is("merge --no-ff")) {
    if (w.mergeConflict) return { exitCode: 1, output: "CONFLICT (content): Merge conflict in " + w.mergeConflict };
    if (w.mergeLocked > 0) {
      w.mergeLocked -= 1;
      return { exitCode: 1, output: "fatal: Unable to create '.git/index.lock': File exists. Another git process seems to be running" };
    }
    return { exitCode: 0, output: "" };
  }
  if (is("sleep ")) return { exitCode: 0, output: "" };
  if (is("clean -fdq --") && !is("work/r-1")) {
    // Restoring the item's own file really does clean the main checkout in this world. Checked first:
    // the restore command also contains "checkout --", which the tamper branch below would swallow.
    w.mainDirty = false;
    return { exitCode: 0, output: "" };
  }
  if (is("checkout") && is("--")) {
    if (!w.tamper) return { exitCode: 0, output: "" };
    // The prover edited the spec and the restore failed: the file keeps the edited text.
    const file = /work\/r-1\/[^/]+\/(Spec\/[^'"]+\.lean)/.exec(command)?.[1];
    if (file) w.files.set("/repo/.pi/pipe/work/r-1/" + (/work\/r-1\/([^/]+)\//.exec(command)?.[1] ?? "t1") + "/" + file, "theorem add_zero_t1 : True := by trivial\n");
    return { exitCode: 1, output: "error: pathspec did not match" };
  }
  if (is("ls-files")) return { exitCode: 0, output: "" };
  if (is("status --porcelain") && !is("work/r-1")) {
    // The main checkout, not an item worktree: an agent left an edit in a file the item also owns.
    return { exitCode: 0, output: w.mainDirty ? " M Spec/" + (w.planItems[0] ?? "t1") + ".lean\n" : "" };
  }
  if (is("status --porcelain")) {
    const id = /work\/r-1\/([^/'"]+)/.exec(command)?.[1] ?? "t1";
    const files = ["Spec/" + id + ".lean", "Spec/" + id + ".Probe.lean", "Spec/" + id + ".Anchors.lean", "Proo/" + id + ".lean", "Check-" + id + ".lean"];
    // A re-run over an already merged spec: the files are tracked and only two of them changed.
    if (w.trackedSpecs) return { exitCode: 0, output: " M Spec/" + id + ".lean\n M Spec/" + id + ".Anchors.lean\n" };
    const extra = w.extraSpecFile ? ["Spec/" + id + ".Helper.lean"] : [];
    const proofExtra = Array.from({ length: w.extraProofFiles }, (_v, i) => "Phys/Helper" + i + ".lean");
    files.push(...proofExtra);
    return { exitCode: 0, output: [...files, ...extra].map((f) => "?? " + f).join("\n") + "\n" };
  }
  if (is("Probe.lean")) return w.trivialProbe ? { exitCode: 0, output: "" } : { exitCode: 1, output: "error: unsolved goals" };
  if (is("Check-")) return { exitCode: 0, output: "'add_zero' depends on axioms: [propext, Classical.choice]" };
  if (is("PipeAudit")) return { exitCode: 0, output: "'add_zero' depends on axioms: [" + w.auditAxioms + "]" };
  if (is("lake build")) return { exitCode: 0, output: "Built Demo" };
  if (is("lean-fmt")) return { exitCode: 0, output: "" };
  if (is("lake env lean")) return { exitCode: 0, output: "" };
  return { exitCode: 0, output: "" };
}

async function run(code: string, w: World, action = "start", answer?: { id: string; value: string }, retry?: { item?: string; hint?: string }) {
  const input = {
    home: "/pkg",
    runDir: "/repo/.pi/pipe/runs/r-1",
    action,
    ...(answer ? { answer } : {}),
    ...(retry ? { retry } : {}),
  };
  const pi = {
    bash: async ({ command }: { command?: string; cmd?: string }) => shell(w, String(command ?? "")),
    read: async ({ path }: { path: string }) => w.files.get(path) ?? (() => { throw new Error("no file " + path); })(),
    write: async ({ path, text }: { path: string; text: string }) => {

      w.files.set(path, text);
      return { ok: true, output: "" };
    },
    edit: async () => ({ ok: true, output: "" }),
    grep: async () => "",
    find: async () => "",
    ls: async () => "",
  };
  /** Answers as the model would; spawn/wait/stop wrap it so the program's bounded wait still works. */
  const reply = async (req: { name?: string; task?: string }) => {
      w.tasks.push(String(req.task ?? ""));
      if (req.name === "plan") {
        const files = (id: string) => (w.profile !== "ts-code" ? ["Spec/" + id + ".lean"] : id.endsWith("tests") ? ["test/" + id + ".test.ts"] : ["src/" + id + ".ts"]);
        return {
          id: "a1",
          status: "completed",
          value: {
            items: w.planItems.map((id) => ({ id, title: "add two " + id, files: files(id) })),
            ...(w.planContradiction ? { contradiction: w.planContradiction } : {}),
          },
        };
      }
      if (w.profile === "ts-code" && req.name?.startsWith("spec-")) {
        return {
          id: "a2",
          status: "completed",
          value: {
            specFiles: [(w.specOutsideBuild ? "outside/" : "test/") + req.name.slice("spec-".length) + ".test.ts"],
            questions: w.specAsksContradiction ? ["The requirement is self-contradictory: true and false at once."] : [],
          },
        };
      }
      if (w.profile === "ts-code" && req.name?.startsWith("prover-")) {
        w.proverDone = true;
        return { id: "a3", status: "completed", text: "implemented" };
      }
      if (req.name?.startsWith("spec-")) {
        const id = req.name.slice("spec-".length);
        if (w.specTimeouts > 0) {
          w.specTimeouts -= 1;
          return { id: "a2", status: "failed", error: "Request timed out.: Connect Timeout Error" };
        }
        const at = (f: string) => (w.absoluteSpecPaths ? "/repo/.pi/pipe/work/r-1/" + id + "/" + f : f);
        return { id: "a2", status: "completed", value: { specFiles: [at("Spec/" + id + ".lean")], probeFile: at("Spec/" + id + ".Probe.lean"), anchorsFile: at("Spec/" + id + ".Anchors.lean") } };
      }
      if (req.name?.startsWith("hypothesis-")) return { id: "a6", status: "completed", value: { hypothesis: "the sum is two", anchors: ["#guard (0 + 2) = 2"] } };
      if (req.name?.startsWith("review-spec-")) return { id: "a4", status: "completed", value: { verdict: "accept", note: "faithful" } };
      if (req.name?.startsWith("review-code-")) return { id: "a5", status: "completed", value: { outOfScope: false, weakened: false } };
      if (w.fixOnRetry && w.proofCalls >= 1 && w.wrongTheorem) {
        w.wrongTheorem = false;
        for (const id of w.planItems) w.files.set("/repo/.pi/pipe/work/r-1/" + id + "/Proo/" + id + ".lean", "theorem add_zero_" + id + " : (0 : Nat) + 2 = 2 := by simp\n");
      }
      w.proofCalls += 1;
      return { id: "a3", status: "completed", text: "proved" };
  };
  const pending = new Map<string, { name?: string; task?: string }>();
  const agents = {
    spawn: async (req: { name?: string; task?: string }) => {
      const id = "spawn-" + (pending.size + 1);
      pending.set(id, req);
      return { id, status: "running" };
    },
    status: async () => ({ status: "completed" }),
    wait: async ({ id }: { id: string; timeoutMs?: number }) => {
      const req = pending.get(id) ?? {};
      // Only the prover hangs: the plan and spec stages still have to run for the item to exist.
      if (w.agentHangs && String(req.name ?? "").startsWith("prover-")) return { id, status: "running", timedOut: true as const };
      return reply(req);
    },
    stop: async () => ({ status: "stopped" }),
  };
  const jev = { evaluate: async () => ({ answers: { verdict: { choice: "accept" }, scope: { noul: 0.1 }, proof: { noul: 0.05 } } }) };
  const extensions = {};
  const context = vm.createContext({ input, pi, agents, jev, extensions, console });
  const wrapped = "(async () => {" + code + "\n})()";
  const out = (await vm.runInContext(wrapped, context)) as { status: string; report: string; nextTick: boolean; questions: unknown[] };
  w.reports.push(out.report);
  return out;
}

const tick = async (code: string, w: World, action = "tick") => {
  const out = await run(code, w, action);
  w.state = stateOf(w);
  return out;
};

describe("proof attempts", () => {
  it("draws a second sample in the same tick instead of spending a whole tick on a red gate", async () => {
    const code = await bundle();
    const w = world({ wrongTheorem: true, fixOnRetry: true, proofAttempts: 2 });
    await settle(code, w);
    expect(w.proofCalls).toBe(2);
    expect(w.state.items[0]!.status).toBe("done");
  });

  it("still fails once the attempts run out", async () => {
    const code = await bundle();
    const w = world({ wrongTheorem: true, proofAttempts: 2 });
    await settle(code, w);
    expect(w.proofCalls).toBe(2);
    expect(w.state.items[0]!.status).not.toBe("done");
  });
});

describe("ts-code pipeline", () => {
  it("runs tests-as-spec to merge with no Lean artifact and no scout", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code" });
    const seen = await settle(code, w);
    expect(seen.at(-1)).toBe("done");
    // The hypothesis scout hunts Lean anchors: a TypeScript item must never pay for it.
    expect(w.tasks.some((t) => t.toLowerCase().includes("anchor"))).toBe(false);
    expect(w.tasks.some((t) => t.includes("node:test"))).toBe(true);
    // The map is in the prompt: without it the agent spends minutes on ls and grep.
    expect(w.tasks.some((t) => t.includes("src/math.ts") && t.includes("test/t1.test.ts"))).toBe(true);
    const gates = Object.keys(w.state.items[0]!.gates);
    expect(gates).toContain("tests_present");
    expect(gates).toContain("spec_unchanged");
    expect(gates).toContain("tests_ran");
    // Nothing Lean survives in a TypeScript item.
    expect(gates.filter((g) => /probe|axiom|statement|anchor/.test(g))).toEqual([]);
    expect(w.state.items[0]!.files).toEqual(["test/t1.test.ts", "src/math.ts"]);
    expect(w.state.merge.mergedInto).toBe("main");
    // The commit stages the item's own files: a gate that litters the tree cannot bury the diff.
    expect(w.commands.some((c) => c.includes("add -A --") && c.includes("test/t1.test.ts"))).toBe(true);
    expect(w.commands.some((c) => /git add -A$/.test(c))).toBe(false);
    // One git per command: "git -C dir git add" is a usage error that stages nothing.
    expect(w.commands.filter((c) => /git -C \S+ git /.test(c))).toEqual([]);
  });

  it("rejects a plan that splits the code from its tests", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code", planItems: ["impl", "tests"] });
    // Both items exist, and the second one owns only a test file: the plan is refused, not left to merge.
    const first = await run(code, w, "start");
    expect(first.report).toContain("only test files");
    expect(w.state.items.length).toBe(0);
  });

  it("parks a run whose plan quotes two clauses that cannot both hold", async () => {
    const code = await bundle();
    // The dry-world requirement is "prove that adding two to zero gives two": both quotes must be in it.
    const w = world({ planContradiction: ["adding two to zero", "gives two"] });
    await settle(code, w);
    const item = w.state.items[0]!;
    expect(item.status).not.toBe("done");
    expect(w.state.questions[0]?.fallback).toBeNull();
    expect(w.state.questions[0]?.text).toContain("adding two to zero");
  });

  it("ignores quotes the requirement does not contain", async () => {
    const code = await bundle();
    const w = world({ planContradiction: ["this clause is invented", "so is this one"] });
    await settle(code, w);
    expect(w.state.items[0]!.status).toBe("done");
  });

  it("leaves a contradiction question open for a person instead of proceeding", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code", specAsksContradiction: true });
    await settle(code, w);
    const item = w.state.items[0]!;
    expect(item.status).not.toBe("done");
    expect(item.blockedBy.length).toBe(1);
    expect(w.state.questions[0]?.answer).toBeNull();
    expect(w.state.questions[0]?.fallback).toBeNull();
  });

  it("shares node_modules with the worktree so tsc and vitest exist there", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code" });
    await settle(code, w);
    // Windows junctions instead of symlinks: Git Bash's `ln -s` copies node_modules and times out.
    expect(w.commands.some((c) => (c.includes("ln -sfn") || c.includes("mklink //J")) && c.includes("node_modules"))).toBe(true);
  });

  it("flags a spec file the project's build never compiles", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code", specOutsideBuild: true });
    w.files.set("/repo/.pi/pipe/work/r-1/tsconfig.json", JSON.stringify({ include: ["src"] }));
    w.files.set("/repo/.pi/pipe/work/r-1/t1/tsconfig.json", JSON.stringify({ include: ["src"] }));
    await settle(code, w);
    const gate = w.state.items[0]!.gates.files_compiled;
    expect(gate?.verdict).toBe("red");
    expect(gate?.detail).toBe("nothing built by the project");
  });

  it("asks a person when the requirement contradicts itself", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code", contradiction: true });
    // The agent writes the admission itself; the pipeline reads the file, not a self-report.
    w.files.set("/repo/.pi/pipe/work/r-1/t1/test/t1.test.ts", [
      "// Two clauses contradict each other; this suite picks one reading.",
      "test(\"a\", () => {});",
      "test(\"b\", () => {});",
      "test(\"c\", () => {});",
      "",
    ].join("\n"));
    await settle(code, w);
    // No test can detect a self-contradiction: the pipeline stops instead of picking a branch.
    expect(w.state.questions.length).toBe(1);
    expect(w.state.items[0]!.status).not.toBe("done");
  });

  it("refuses a spec whose tests already pass without the code", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code", tsTestsPassEarly: true });
    await settle(code, w);
    expect(w.state.items[0]!.gates.spec_fails_before_proof!.verdict).toBe("red");
    expect(w.state.items[0]!.status).not.toBe("done");
  });

  it("refuses a spec that re-declares a test file without adding cases", async () => {
    const code = await bundle();
    // The file already held four cases on main; the spec declares it and writes the same four.
    const held = [1, 2, 3, 4].map((n) => "test(\"case " + n + "\", () => {});\n").join("");
    const w = world({ profile: "ts-code", specBase: 'import { test } from "node:test";\n' + held });
    await settle(code, w);
    const gate = w.state.items[0]!.gates.tests_present!;
    expect(gate.verdict).toBe("red");
    expect(gate.detail).toContain("0 new test case(s)");
    expect(w.state.items[0]!.status).not.toBe("done");
  });

  it("refuses a spec with fewer than three test cases", async () => {
    const code = await bundle();
    const w = world({ profile: "ts-code" });
    // The spec agent's file holds four cases; a spec that writes one is red before any proof runs.
    w.files.set("/repo/.pi/pipe/work/r-1/t1/test/t1.test.ts", "test(\"only\", () => {});\n");
    await settle(code, w);
    expect(w.state.items[0]!.gates.tests_present!.verdict).toBe("red");
    expect(w.state.items[0]!.status).not.toBe("done");
  });
});

describe("pipeline program", () => {
  it("goes from a requirement to a merged item with no model decisions in code", async () => {
    const code = await bundle();
    const w = world();
    const seen = await settle(code, w);
    const reports = w.reports;
    expect(seen.at(-1)).toBe("done");
    expect(seen).toContain("proof");
    expect(seen).toContain("merge");
    expect(w.state.merge.mergedInto).toBe("main");
    expect(w.state.items[0]!.lastReply).toBe("proved");
    // Every report ends with what happens next, in words, without asking the model.
    expect(reports.filter((r) => !r.includes(" · next: "))).toEqual([]);
    expect(reports.at(-1)).toContain("next: nothing left");
    // Every item owns a checkout and a branch: no two items can share a working tree.
    expect(w.commands.some((c) => c.includes("work/r-1/t1"))).toBe(true);
    expect(w.commands.some((c) => c.includes("merge") && c.includes("pipe/r-1/t1"))).toBe(true);
    // A finished item collects its own worktree: the branch is merged, the checkout is only disk.
    expect(w.commands.some((c) => c.includes("worktree remove"))).toBe(true);
    expect(w.commands.some((c) => c.includes("branch -D"))).toBe(true);
    // One commit style for the whole pipeline: spec|proof(<id>): title, merge ..., wire: ...
    const messages = w.commands.filter((c) => c.includes(" commit ") && c.includes(" -m ")).map((c) => /-m '([^']*)'/.exec(c)?.[1] ?? "");
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.filter((m) => !/^(spec|proof)\([^)]+\): .+|^merge .+|^wire: .+$/.test(m))).toEqual([]);
  });

  it("is deterministic: identical inputs give an identical transition trace", async () => {
    const code = await bundle();
    const trace = async () => {
      const w = world();
      const seen: string[] = [];
      let action = "start";
      for (let i = 0; i < 12; i++) {
        const out = await run(code, w, action);
        action = "tick";
        w.state = stateOf(w);
        const item = w.state.items[0];
        seen.push((item?.status ?? "none") + ":" + String(item?.attempts.proof));
        if (!out.nextTick) break;
      }
      return seen;
    };
    expect(await trace()).toEqual(await trace());
  });

  it("restores the item's own files in the main checkout before merging", async () => {
    const code = await bundle();
    const w = world({ mainDirty: true });
    await settle(code, w);
    // The merge would be refused for a file the item owns; the branch version is the one that ships.
    expect(w.commands.some((c) => c.includes("checkout --") && c.includes("t1"))).toBe(true);
    expect(w.state.items[0]!.gates.repo_dirty_restored).toBeDefined();
    expect(w.state.items[0]!.status).toBe("done");
    expect(w.state.items[0]!.gates.repo_dirty_restored).toBeDefined();
  });

  it("waits out a concurrent merge instead of calling it a conflict", async () => {
    const code = await bundle();
    const w = world({ mergeLocked: 2 });
    await settle(code, w);
    expect(w.state.items[0]!.status).toBe("done");
    expect(w.commands.filter((c) => c.includes("merge --no-ff")).length).toBe(3);
  });

  it("names the files a real merge conflict is about", async () => {
    const code = await bundle();
    const w = world({ mergeConflict: "Demo/Basic.lean" });
    await settle(code, w);
    expect(w.state.items[0]!.status).toBe("escalated");
    expect(w.state.items[0]!.blockedBy.join(" ")).toContain("Demo/Basic.lean");
  });

  it("advances independent items inside one tick", async () => {
    const code = await bundle();
    const w = world({ planItems: ["t1", "t2"], concurrency: 2 });
    await run(code, w, "start");
    w.state = stateOf(w);
    expect(w.state.items.map((i) => i.id)).toEqual(["t1", "t2"]);

    const out = await run(code, w, "tick");
    w.state = stateOf(w);
    // Both items moved in one tick, and the report lists them in plan order.
    // Both items moved in one tick, and the report lists them in plan order.
    expect(w.state.items.map((i) => i.status)).toEqual(["specReview", "specReview"]);
    expect(out.report.indexOf("t1")).toBeLessThan(out.report.indexOf("t2"));
  });

  it("stays sequential when concurrency is one", async () => {
    const code = await bundle();
    const w = world({ planItems: ["t1", "t2"], concurrency: 1 });
    await run(code, w, "start");
    w.state = stateOf(w);
    await run(code, w, "tick");
    w.state = stateOf(w);
    expect(w.state.items.map((i) => i.status)).toEqual(["specReview", "spec"]);
  });

  it("rejects a trivia statement and eventually escalates", async () => {
    const code = await bundle();
    const w = world({ trivialProbe: true });
    let out = await run(code, w, "start");
    w.state = stateOf(w);
    for (let i = 0; i < 6 && out.nextTick; i++) out = await tick(code, w);
    expect(w.state.items[0]!.status).toBe("escalated");
  });

  it("accepts a re-run over an already merged spec", async () => {
    const code = await bundle();
    const w = world({ trackedSpecs: true });
    const out = await run(code, w, "start");
    expect(out.nextTick).toBe(true);
    await tick(code, w);
    w.state = stateOf(w);
    const item = w.state.items[0]!;
    expect(item.status).toBe("specReview");
    expect(item.gates["probe_declared"]!.verdict).toBe("green");
    expect(item.gates["adds_only"]!.verdict).toBe("green");
    expect(item.digests["probeFile"]).toBe("Spec/t1.Probe.lean");
  });

  it("stops a hung agent instead of blocking the run on it", async () => {
    const code = await bundle();
    const w = world({ agentHangs: true });
    await settle(code, w, 3);
    // The wait returns a running snapshot; the stage must stop the agent and fail the item, not spin.
    expect(w.commands.some((c) => c.includes("sleep 3"))).toBe(false);
    expect(w.state.items[0]!.status).not.toBe("done");
  });

  it("does not charge an attempt when the model API times out", async () => {
    const code = await bundle();
    const w = world({ specTimeouts: 2 });
    await settle(code, w, 16);
    expect(w.state.items[0]!.lastFailure).toBe(null);
    expect(w.state.items[0]!.status).toBe("done");
    expect(w.state.items[0]!.attempts.spec).toBe(0);
    expect(w.state.items[0]!.transportRetries).toBe(0);
  });

  it("carries the scout's anchors into the spec, and refuses a spec that drops them", async () => {
    const code = await bundle();
    const kept = world({ hypothesis: true });
    await settle(code, kept);
    expect(kept.state.items[0]!.gates["hypothesis_anchors"]!.verdict).toBe("green");
    expect(kept.state.items[0]!.status).toBe("done");

    const dropped = world({ hypothesis: true, dropsAnchors: true });
    await settle(code, dropped);
    expect(dropped.state.items[0]!.gates["hypothesis_anchors"]!.verdict).toBe("red");
    expect(dropped.state.merge.mergedInto).toBe(null);
  });

  it("refuses a prover that scatters a folder of experiments", async () => {
    const code = await bundle();
    const w = world({ extraProofFiles: 5 });
    await settle(code, w);
    expect(w.state.items[0]!.gates["files_budget"]!.verdict).toBe("red");
    expect(w.state.merge.mergedInto).toBe(null);
  });

  it("refuses an axiom the prover smuggled into its own file", async () => {
    const code = await bundle();
    const w = world({ cheat: "axiom cheat_axiom : False" });
    await settle(code, w);
    expect(w.state.items[0]!.lastFailure).toContain("no_tamper");
    expect(w.state.merge.mergedInto).toBe(null);
  });

  it("refuses a proof that closes a different statement", async () => {
    const code = await bundle();
    const w = world({ wrongTheorem: true });
    await settle(code, w);
    expect(w.state.items[0]!.lastFailure).toContain("statements_proven");
    expect(w.state.merge.mergedInto).toBe(null);
    expect(w.state.merge.mergedInto).toBe(null);
  });

  it("refuses an audit that reports an axiom outside the allowlist", async () => {
    const code = await bundle();
    const w = world({ auditAxioms: "propext, Mystery.assumption" });
    await settle(code, w);
    expect(w.state.items[0]!.lastFailure).toContain("axioms");
    expect(w.state.merge.mergedInto).toBe(null);
  });

  it("reads the absolute paths a spec agent answers with", async () => {
    const code = await bundle();
    const w = world({ absoluteSpecPaths: true });
    await settle(code, w);
    expect(w.state.items[0]!.gates["files_declared"]!.verdict).toBe("green");
    expect(w.state.items[0]!.status).toBe("done");
  });

  it("survives a spec helper file the agent never declared", async () => {
    const code = await bundle();
    const w = world({ extraSpecFile: true });
    w.files.set("/repo/.pi/pipe/work/r-1/t1/Spec/t1.Helper.lean", "def helperValue : Nat := 2\n");
    await settle(code, w);
    const gates = w.state.items[0]!.gates;
    expect(gates["spec_unchanged"]?.verdict ?? "green").toBe("green");
    expect(["proof", "antiTamper", "codeReview", "merge", "postMerge", "done"]).toContain(w.state.items[0]!.status);
  });

  it("retries an escalated item with a fresh budget and a hint", async () => {
    const code = await bundle();
    const w = world({ trivialProbe: true });
    let out = await run(code, w, "start");
    w.state = stateOf(w);
    for (let i = 0; i < 6 && out.nextTick; i++) out = await tick(code, w);
    const escalated = w.state.items[0]!;
    expect(escalated.status).toBe("escalated");
    expect(escalated.failedAt).toBe("spec");

    // A human explains what to do; the same item gets a fresh budget and carries the hint.
    w.trivialProbe = false;
    out = await run(code, w, "retry", undefined, { item: "t1", hint: "use a real theorem" });
    w.state = stateOf(w);
    const item = w.state.items[0]!;
    expect(item.status).toBe("specReview");
    expect(item.failedAt).toBeUndefined();
    expect(item.hint).toBe("use a real theorem");
    expect(w.tasks.some((task) => task.includes("use a real theorem"))).toBe(true);
  });

  it("keeps ticking when a retry names the wrong item", async () => {
    const code = await bundle();
    const w = world();
    await run(code, w, "start");
    // The item is alive at its spec stage, so the retry is refused: the run must still keep going.
    const out = await run(code, w, "retry", undefined, { item: "t1", hint: "" });
    expect(out.report).toContain("did not run out of attempts");
    expect(out.nextTick).toBe(true);
  });

  it("catches a prover that edited the spec", async () => {
    const code = await bundle();
    const w = world({ tamper: true });
    let out = await run(code, w, "start");
    w.state = stateOf(w);
    for (let i = 0; i < 6 && out.nextTick; i++) out = await tick(code, w);
    const gates = w.state.items[0]!.gates;
    expect(Object.values(gates).some((g) => g.name === "spec_unchanged" && g.verdict === "red" || g.name === "spec_restored")).toBe(true);
    expect(w.state.items[0]!.status).not.toBe("done");
  });
});
