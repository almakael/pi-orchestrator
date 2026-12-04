import { createRun, digestOf, loadState, saveState } from "../src/node/state-io.js";
import { answerQuestion, layout, makeItem, modified, nextReadyItem, overlaps, parseStatus, relativePath, repairClaims, sharedClaims, stepItem } from "../src/shared/state-core.js";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RunState } from "../src/shared/types.js";

const dir = () => mkdtemp(path.join(tmpdir(), "pipe-"));

describe("answerQuestion", () => {
  const blocked = (): RunState => {
    const item = makeItem("t1", "add two t1", ["src/a.ts"]);
    item.blockedBy = ["q1"];
    return {
      version: 1,
      run: "r-1",
      profile: "ts-code",
      requirement: "x",
      repo: "/repo",
      baseRef: "main",
      branch: "pipe/r-1/t1",
      ticks: 1,
      startedAt: 0,
      updatedAt: 0,
      status: "active" as const,
      items: [item],
      merge: { mergedInto: null, postMerge: null },
      questions: [{ id: "q1", item: "t1", text: "which?", options: [], fallback: "proceed", answer: null }],
    };
  };

  it("releases the item once its question is answered", () => {
    const state = blocked();
    expect(answerQuestion(state, "q1", "the first reading")).toBe(true);
    expect(state.items[0]!.blockedBy).toEqual([]);
  });

  it("keeps the item parked while another question of it is still open", () => {
    const state = blocked();
    state.questions.push({ id: "q2", item: "t1", text: "and this?", options: [], fallback: null, answer: null });
    state.items[0]!.blockedBy = ["q1", "q2"];
    answerQuestion(state, "q1", "yes");
    expect(state.items[0]!.blockedBy).toEqual(["q2"]);
  });

  it("refuses to answer a question twice", () => {
    const state = blocked();
    answerQuestion(state, "q1", "first");
    expect(answerQuestion(state, "q1", "second")).toBe(false);
  });
});

describe("relativePath", () => {
  it("keeps a relative path, unfolds an absolute one, refuses the outside", () => {
    expect(relativePath("/w/t1", "Spec/A.lean")).toBe("Spec/A.lean");
    expect(relativePath("/w/t1", "./Spec/A.lean")).toBe("Spec/A.lean");
    expect(relativePath("/w/t1", "/w/t1/Spec/A.lean")).toBe("Spec/A.lean");
    expect(relativePath("/w/t1", "/elsewhere/Spec/A.lean")).toBe(null);
    expect(relativePath("/w/t1", "C:\\repos\\Spec\\A.lean")).toBe(null);
  });
});

describe("modified", () => {
  it("separates edits of tracked files from added ones", () => {
    expect(modified("A  Spec/N.lean\n M Spec/Old.lean\n?? Demo/X.lean\n D Check.lean\n")).toEqual(["Spec/Old.lean", "Check.lean"]);
  });
});

describe("file ownership", () => {
  it("finds paths that two items claim", () => {
    const shared = sharedClaims([
      { id: "a", files: ["Spec/A.lean", "Demo/Basic.lean"] },
      { id: "b", files: ["Demo/Basic.lean", "Spec/B.lean"] },
    ]);
    expect(shared).toEqual([{ path: "Demo/Basic.lean", ids: ["a", "b"] }]);
  });

  it("repairs a shared claim onto its first owner and leaves everything else alone", () => {
    const out = repairClaims([
      { id: "a", files: ["Demo/Basic.lean", "Spec/"] },
      { id: "b", files: ["Demo/Basic.lean", "Spec/B.lean"] },
    ]);
    expect(out.items).toEqual([
      { id: "a", files: ["Demo/Basic.lean", "Spec/"] },
      { id: "b", files: ["Spec/B.lean"] },
    ]);
    expect(out.notes).toEqual([{ path: "Demo/Basic.lean", keeper: "a" }]);
  });

  it("ignores directory hints and disjoint claims", () => {
    expect(sharedClaims([{ id: "a", files: ["Spec/"] }, { id: "b", files: ["Spec/"] }])).toEqual([]);
    expect(overlaps(["Spec/A.lean"], ["Spec/A.lean.orig"])).toEqual([]);
  });
});

describe("stepItem", () => {
  const limits = { spec: 2, specReview: 2, proof: 3, codeReview: 2 };
  const core = (over: Partial<Parameters<typeof stepItem>[0]> = {}) => ({
    status: "spec" as const,
    attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 },
    lastFailure: null,
    blockedBy: [],
    ...over,
  });

  it("advances and clears blockedBy without charging an attempt", () => {
    const next = stepItem(core({ blockedBy: ["stale"] }), "advance", false, null, limits);
    expect(next.status).toBe("specReview");
    expect(next.attempts.spec).toBe(0);
    expect(next.blockedBy).toEqual([]);
  });

  it("charges the counter of the stage that failed, not the target", () => {
    const next = stepItem(core({ status: "antiTamper" }), "fail", false, "build", limits);
    expect(next.status).toBe("proof");
    expect(next.attempts.proof).toBe(1);
    expect(next.attempts.spec).toBe(0);
  });

  it("escalates when the attempts of that stage are spent", () => {
    const spent = core({ attempts: { spec: 2, specReview: 0, proof: 0, codeReview: 0 } });
    const next = stepItem(spent, "fail", false, "spec_typecheck", limits);
    expect(next.status).toBe("escalated");
    expect(next.blockedBy).toEqual(["spec_typecheck"]);
  });

  it("escalates on the same failure twice even with attempts left", () => {
    const next = stepItem(core(), "fail", true, "spec_typecheck", limits);
    expect(next.status).toBe("escalated");
  });
});

describe("parseStatus", () => {
  it("keeps individual files and drops collapsed directories", () => {
    const out = parseStatus("?? Spec/\n?? Spec/A.lean\n M Proo/A.lean\n");
    expect(out).toEqual(["Proo/A.lean", "Spec/A.lean"]);
  });
});

describe("layout", () => {
  it("classifies by path, not by what the agent says", () => {
    const out = layout(["Spec/A.lean", "Spec/A.Probe.lean", "Spec/Anchors.lean", "Proo/A.lean", "Check.lean", "README.md"]);
    expect(out.spec).toEqual(["Spec/A.lean"]);
    expect(out.probe).toBe("Spec/A.Probe.lean");
    expect(out.anchors).toBe("Spec/Anchors.lean");
    expect(out.proof).toEqual(["Proo/A.lean"]);
  });

  it("reports missing probe and anchors", () => {
    const out = layout(["Spec/A.lean"]);
    expect(out.probe).toBeNull();
    expect(out.anchors).toBeNull();
  });
});

describe("run state", () => {
  it("creates a run with its dirs and reads it back", async () => {
    const repo = await dir();
    const { runDir, state } = await createRun({ repo, requirement: "prove n+0=n", profile: "lean-proof", baseRef: "main", now: 1 });
    expect(state.items).toEqual([]);
    expect(state.branch).toBe("pipe/" + state.run);
    const back = await loadState(runDir);
    expect(back.requirement).toBe("prove n+0=n");
  });

  it("round-trips a mutated state", async () => {
    const repo = await dir();
    const { runDir, state } = await createRun({ repo, requirement: "r", profile: "ts-code", baseRef: "main" });
    state.items.push(makeItem("t1", "fix bug", ["src/a.ts"]));
    await saveState(runDir, state);
    expect((await loadState(runDir)).items[0]!.files).toEqual(["src/a.ts"]);
  });

  it("changes the digest when file content changes", async () => {
    const repo = await dir();
    await mkdir(path.join(repo, "src"));
    await writeFile(path.join(repo, "src/a.ts"), "1");
    const first = await digestOf(repo, ["src/a.ts"]);
    await writeFile(path.join(repo, "src/a.ts"), "2");
    expect(await digestOf(repo, ["src/a.ts"])).not.toBe(first);
  });

  it("skips parked and finished items", async () => {
    const repo = await dir();
    const { state } = await createRun({ repo, requirement: "r", profile: "lean-proof", baseRef: "main" });
    const a = makeItem("a", "a", []);
    const b = makeItem("b", "b", []);
    const c = makeItem("c", "c", []);
    c.status = "done";
    b.blockedBy = [];
    state.items.push(a, b, c);
    state.questions.push({ id: "q1", item: "a", text: "?", options: [], fallback: null, answer: null });
    expect(nextReadyItem(state)?.id).toBe("b");
    state.questions[0]!.answer = "yes";
    expect(nextReadyItem(state)?.id).toBe("a");
  });
});
