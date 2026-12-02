import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, parseConfig } from "../src/shared/config.js";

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
