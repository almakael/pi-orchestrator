import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, formatMinutes, parseConfig, stallNote } from "../src/shared/config.js";

import type { RunState } from "../src/shared/types.js";

const MINUTE = 60_000;

function runState(over: Partial<RunState> = {}): RunState {
  return { version: 1, run: "r-1", profile: "ts-code", requirement: "add stallNote", repo: "/repo", baseRef: "main", branch: "pipe/r-1/t1", ticks: 3, startedAt: 0, updatedAt: 0, status: "active", items: [], merge: { mergedInto: null, postMerge: null }, questions: [], ...over } as RunState;
}

/** A run whose heartbeat is `minutes` old, measured against a fixed clock far from zero. */
function idleFor(minutes: number, over: Partial<RunState> = {}): { state: RunState; now: number } {
  const now = 1_000 * MINUTE;
  const beat = now - minutes * MINUTE;
  return { state: runState({ startedAt: beat, updatedAt: beat, ...over }), now };
}

describe("defaults that guard honesty", () => {
  it("refuses native_decide and keeps the axiom list to the three standard ones", () => {
    expect(DEFAULT_CONFIG.allowNativeDecide).toBe(false);
    expect(DEFAULT_CONFIG.fileBudget).toEqual({ spec: 4, proof: 4 });
    expect(DEFAULT_CONFIG.keepWorktrees).toBe(false);
    expect(DEFAULT_CONFIG.hypothesis.enabled).toBe(true);
    expect(DEFAULT_CONFIG.axioms).toEqual(["propext", "Classical.choice", "Quot.sound"]);
  });
});

describe("parseConfig", () => {
  it("accepts an empty object and returns defaults", () => {
    const out = parseConfig({});
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.config).toEqual(DEFAULT_CONFIG);
  });

  it("rejects an unknown profile", () => {
    expect(parseConfig({ profile: "haskell" })).toEqual({ ok: false, error: "config.profile: unknown profile" });
  });

  it("rejects an unknown nested key", () => {
    const out = parseConfig({ attempts: { specc: 2 } });
    expect(out.ok).toBe(false);
  });

  it("rejects out-of-range numbers", () => {
    expect(parseConfig({ concurrency: 9 }).ok).toBe(false);
    expect(parseConfig({ concurrency: 2.5 }).ok).toBe(false);
  });

  it("rejects an agent timeout that cannot fit a tick", () => {
    const out = parseConfig({ agentTimeoutMs: 700_000, tickBudgetMs: 600_000 });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toContain("below tickBudgetMs");
  });

  it("accepts an explicit review engine and rejects an unknown one", () => {
    const jev = parseConfig({ review: { engine: "jev" } });
    expect(jev.ok && jev.config.review.engine).toBe("jev");
    expect(parseConfig({ review: { engine: "gpt" } }).ok).toBe(false);
    expect(parseConfig({}).ok && (parseConfig({}) as { config: { review: { engine: string } } }).config.review.engine).toBe("agent");
  });

  it("merges partial overrides", () => {
    const out = parseConfig({ concurrency: 1, model: { prover: "anthropic/claude" }, axioms: ["propext"] });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.config.concurrency).toBe(1);
      expect(out.config.model.prover).toBe("anthropic/claude");
      expect(out.config.model.spec).toBe(DEFAULT_CONFIG.model.spec);
      expect(out.config.axioms).toEqual(["propext"]);
    }
  });
});

describe("formatMinutes", () => {
  it("renders zero minutes as 0m", () => {
    expect(formatMinutes(0)).toBe("0m");
  });

  it("renders a whole hour with no minutes part", () => {
    expect(formatMinutes(60)).toBe("1h");
  });

  it("renders a mixed value as hours followed by minutes", () => {
    expect(formatMinutes(90)).toBe("1h30m");
  });

  it("renders a value below one hour with the minute suffix only", () => {
    expect(formatMinutes(1)).toBe("1m");
    expect(formatMinutes(59)).toBe("59m");
  });

  it("keeps the leftover minute after the hour and drops it when there is none", () => {
    expect(formatMinutes(61)).toBe("1h1m");
    expect(formatMinutes(125)).toBe("2h5m");
    expect(formatMinutes(120)).toBe("2h");
  });

  it("always answers with a string, never a number", () => {
    expect(typeof formatMinutes(0)).toBe("string");
    expect(typeof formatMinutes(90)).toBe("string");
  });
});

describe("stallNote", () => {
  it("says nothing about a fresh run whose heartbeat is the moment being asked about", () => {
    const { state, now } = idleFor(0);
    expect(stallNote(state, now)).toBe("");
  });

  // The threshold is the default pace, not the shortest budget parseConfig accepts: a one-minute
  // base would pass the cases above and still contradict the /pipe status line 12 times over.
  it("says nothing at exactly three default budgets of silence", () => {
    const { state, now } = idleFor((3 * DEFAULT_CONFIG.tickBudgetMs) / MINUTE);
    expect(stallNote(state, now)).toBe("");
  });

  it("reports the first minute past three default budgets", () => {
    const { state, now } = idleFor((3 * DEFAULT_CONFIG.tickBudgetMs) / MINUTE + 1);
    expect(stallNote(state, now)).toBe("STALLED: no tick for 37m");
  });

  it("says nothing when the clock is earlier than the last tick, so the gap would be negative", () => {
    const { state, now } = idleFor(45);
    expect(stallNote(state, now - 90 * MINUTE)).toBe("");
  });

  it("renders past an hour as hours and minutes", () => {
    const { state, now } = idleFor(16 * 60);
    expect(stallNote(state, now)).toBe("STALLED: no tick for 16h");
  });
});
