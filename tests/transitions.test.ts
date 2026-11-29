import { describe, expect, it } from "vitest";
import { apply, nextStage, retryTarget, isTerminal } from "../src/shared/transitions.js";
import { STAGES, type Status } from "../src/shared/types.js";

describe("advance", () => {
  it("walks every stage in order and finishes", () => {
    let status: Status = "new";
    const seen: Status[] = [];
    for (let i = 0; i <= STAGES.length; i++) {
      seen.push(status);
      status = apply({ status, event: "advance" }).status;
    }
    expect(seen).toEqual(["new", ...STAGES]);
    expect(status).toBe("done");
  });

  it("goes nowhere from a terminal status", () => {
    for (const terminal of ["done", "escalated", "blocked", "failed", "cancelled"] as Status[]) {
      expect(apply({ status: terminal, event: "advance" }).status).toBe(terminal);
    }
  });
});

describe("fail", () => {
  it("returns to the writing stage that owns the failure", () => {
    expect(apply({ status: "spec", event: "fail", attemptsLeft: 2 }).status).toBe("spec");
    expect(apply({ status: "specReview", event: "fail", attemptsLeft: 2 }).status).toBe("spec");
    for (const stage of ["proof", "antiTamper", "codeReview", "merge", "postMerge"] as Status[]) {
      expect(apply({ status: stage, event: "fail", attemptsLeft: 2 }).status).toBe("proof");
    }
  });

  it("spends an attempt", () => {
    expect(apply({ status: "proof", event: "fail", attemptsLeft: 3 }).attemptsLeft).toBe(2);
  });

  it("escalates when attempts are gone", () => {
    expect(apply({ status: "proof", event: "fail", attemptsLeft: 0 }).status).toBe("escalated");
  });

  it("escalates on a repeat instead of looping", () => {
    const out = apply({ status: "proof", event: "fail", attemptsLeft: 3, repeatedFailure: true });
    expect(out.status).toBe("escalated");
    expect(out.reason).toContain("same failure twice");
  });

  it("never retries forward", () => {
    const order = ["new", ...STAGES] as Status[];
    for (const stage of order) {
      if (stage === "new") continue;
      const target = apply({ status: stage, event: "fail", attemptsLeft: 2 }).status;
      expect(order.indexOf(target)).toBeLessThanOrEqual(order.indexOf(stage));
    }
  });
});

describe("sideways", () => {
  it("cancels, blocks and escalates from any live status", () => {
    for (const status of ["new", ...STAGES] as Status[]) {
      expect(apply({ status, event: "cancel" }).status).toBe("cancelled");
      expect(apply({ status, event: "block" }).status).toBe("blocked");
      expect(apply({ status, event: "escalate" }).status).toBe("escalated");
    }
  });

  it("resumes an escalated run into the named stage", () => {
    expect(apply({ status: "escalated", event: "resume", resumeTo: "proof" }).status).toBe("proof");
    expect(apply({ status: "escalated", event: "resume" }).status).toBe("escalated");
  });
});

describe("helpers", () => {
  it("maps retry targets", () => {
    expect(retryTarget("specReview")).toBe("spec");
    expect(retryTarget("antiTamper")).toBe("proof");
    expect(nextStage("postMerge")).toBe("done");
    expect(isTerminal("blocked")).toBe(true);
    expect(isTerminal("spec")).toBe(false);
  });
});
