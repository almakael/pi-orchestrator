import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The gate is a command the pipeline runs, not a library: the tests run it the same way, in a fixture
// worktree, and read the verdict line the pipeline reads.
const SCRIPT = fileURLToPath(new URL("../scripts/report-gate.mjs", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const put = (root: string, path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

interface Fixture {
  noLean?: { claims: { text: string; why: string }[] } | null;
  /** The recorded numbers. The default is what run.sh prints for seed 1. */
  numbers?: Record<string, number>;
  tolerance?: Record<string, number>;
  note?: string;
  tex?: string;
  /** A figure under report/figs/ and a producer that regenerates it. */
  figure?: boolean;
  /** What the producer writes: this many bytes, or nothing at all, or it dies. */
  producer?: number | "silent" | "fail";
  /** The producer script exists but never names the figure. */
  namelessProducer?: boolean;
  /** The script ignores $SEED, so both seeds produce the same numbers. */
  fixed?: boolean;
}

const RUN_SCRIPT = "#!/bin/sh\nset -eu\nnode run.mjs\n";
const SEEDED = [
  'import { writeFileSync } from "node:fs";',
  "const seed = Number(process.env.SEED ?? 0);",
  'writeFileSync("numbers.json", JSON.stringify({ energy: 1.5 + (seed - 1) * 0.5, count: 42 }));',
  "",
].join("\n");
const FIXED = [
  'import { writeFileSync } from "node:fs";',
  'writeFileSync("numbers.json", JSON.stringify({ energy: 1.5, count: 42 }));',
  "",
].join("\n");

/** A producer that honours FIG_OUT and writes the figure it names: provenance is a regeneration. */
const PRODUCER = (bytes: number): string =>
  [
    'import { writeFileSync } from "node:fs";',
    "// writes sum.pdf: the energy curve the section includes",
    'writeFileSync(process.env.FIG_OUT ?? "", "%PDF-1.4\\n" + "x".repeat(' + bytes + "));",
    "",
  ].join("\n");
/** It names the figure and writes nothing: the old name match called this a producer. */
const SILENT = "// sum.pdf would go here, but this producer writes nothing\nprocess.exit(0);\n";
/** A producer that cannot run at all. */
const FAILING = "// sum.pdf: a producer that dies before it writes\nprocess.exit(3);\n";

const TEX = [
  "\\documentclass{article}",
  "\\usepackage{graphicx}",
  "\\providecommand{\\num}[1]{#1}",
  "\\begin{document}",
  "The total energy is \\num{energy} over \\num{count} samples.",
  "\\begin{figure}\\includegraphics{figs/sum.pdf}\\end{figure}",
  "\\end{document}",
  "",
].join("\n");

function fixture(over: Fixture = {}): string {
  const root = mkdtempSync(join(tmpdir(), "pipe-report-gate-"));
  roots.push(root);
  put(root, "work/t1/run.sh", RUN_SCRIPT);
  put(root, "work/t1/run.mjs", over.fixed ? FIXED : SEEDED);
  put(root, "work/t1/numbers.json", JSON.stringify(over.numbers ?? { energy: 1.5, count: 42 }, null, 2) + "\n");
  put(root, "work/t1/spec.md", over.note ?? "# Spec\n\nquantity: total energy, E in J\ntolerance: rtol 1e-6\nseed: $SEED\n");
  if (over.tolerance !== undefined) put(root, "work/t1/numbers.tolerance.json", JSON.stringify(over.tolerance));
  if (over.figure !== false) put(root, "report/figs/sum.pdf", "%PDF-1.4\n");
  if (over.figure !== false) {
    const producer = over.namelessProducer
      ? "// draws the energy curve\n"
      : over.producer === "silent"
        ? SILENT
        : over.producer === "fail"
          ? FAILING
          : PRODUCER(over.producer ?? 2048);
    put(root, "work/t1/figs.mjs", producer);
  }
  // Analytics first: the gate refuses an item that neither proves nor names its claims.
  if (over.noLean !== null) put(root, "work/t1/no-lean.json", JSON.stringify(over.noLean ?? { claims: [] }) + "\n");
  put(root, "report/report.tex", over.tex ?? TEX);
  return root;
}

function gate(root: string, ...args: string[]): { ok: boolean; detail: string } {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: "utf8", timeout: 300_000 });
  const line = (run.stdout ?? "").trimEnd().split("\n").filter((l) => l.startsWith("{")).pop();
  if (line === undefined) throw new Error("no verdict line from the gate: " + (run.stdout ?? "") + (run.stderr ?? ""));
  return JSON.parse(line) as { ok: boolean; detail: string };
}

describe("report gate: spec", () => {
  it("accepts run.sh, numbers.json and a note that names quantity, tolerance and seed", () => {
    const verdict = gate(fixture(), "spec", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("2 number(s)");
  });

  it("names run.sh as the first missing piece", () => {
    const root = fixture();
    rmSync(join(root, "work/t1/run.sh"));
    const verdict = gate(root, "spec", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("run.sh is missing");
  });

  it("names numbers.json and refuses a value that is not a number", () => {
    const root = fixture();
    rmSync(join(root, "work/t1/numbers.json"));
    expect(gate(root, "spec", "t1").detail).toContain("numbers.json is missing");

    const broken = fixture({ numbers: { energy: 1.5 } });
    put(broken, "work/t1/numbers.json", '{"energy": 1.5, "count": "42"}');
    const verdict = gate(broken, "spec", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("count is not a finite number");
  });

  it("names the field the spec note leaves out", () => {
    const root = fixture({ note: "# Spec\n\nquantity: total energy\nseed: $SEED\n" });
    const verdict = gate(root, "spec", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("tolerance");
  });
});

describe("report gate: evidence", () => {
  it("reproduces the recorded numbers with the configured seed", () => {
    const verdict = gate(fixture(), "evidence", "1", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("change with seed 2");
  });

  it("goes red when a number does not reproduce", () => {
    const verdict = gate(fixture({ numbers: { energy: 2.0, count: 42 } }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("does not reproduce");
    expect(verdict.detail).toContain("energy");
  });

  it("defaults to a 1e-6 relative tolerance", () => {
    expect(gate(fixture({ numbers: { energy: 1.5000005, count: 42 } }), "evidence", "1", "t1").ok).toBe(true);
    expect(gate(fixture({ numbers: { energy: 1.501, count: 42 } }), "evidence", "1", "t1").ok).toBe(false);
  });

  it("takes a per-key tolerance from numbers.tolerance.json", () => {
    const verdict = gate(fixture({ numbers: { energy: 1.501, count: 42 }, tolerance: { energy: 1e-2 } }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(true);
  });

  it("fails when the numbers do not depend on the seed", () => {
    const verdict = gate(fixture({ fixed: true }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toBe("numbers do not depend on the seed: seed 1 and seed 2 gave the same numbers");
  });

  it("fails a figure that no producer mentions", () => {
    const verdict = gate(fixture({ namelessProducer: true }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("report/figs/sum.pdf has no producer");
  });

  it("fails a producer that writes nothing", () => {
    const verdict = gate(fixture({ producer: "silent" }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("report/figs/sum.pdf");
    expect(verdict.detail).toContain("produced 0 bytes");
  });

  it("fails a producer whose file is too small to be a figure", () => {
    const verdict = gate(fixture({ producer: 100 }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("report/figs/sum.pdf");
    expect(verdict.detail).toContain("need more than 1024");
  });

  it("names the producer that died, and its exit code", () => {
    const verdict = gate(fixture({ producer: "fail" }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("figs.mjs exited 3");
  });

  it("regenerates the figure from a copy of the item", () => {
    const verdict = gate(fixture({ producer: 2048 }), "evidence", "1", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("1 figure(s) regenerated");
  });

  it("does not take the recorded copy as proof of a rerun", () => {
    // A run.sh that writes nothing leaves no numbers.json, whatever the recorded file said.
    const root = fixture();
    put(root, "work/t1/run.sh", "#!/bin/sh\nexit 0\n");
    const verdict = gate(root, "evidence", "1", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("the rerun's numbers.json is missing");
  });
});

describe("report gate: proof", () => {
  it("accepts a section whose figures exist and whose keys are recorded", () => {
    const verdict = gate(fixture(), "proof", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("2 cited key(s)");
    expect(verdict.detail).toContain("not checked");
  });

  it("rejects a \\num{key} that numbers.json does not record", () => {
    const tex = TEX.replace("\\num{count}", "\\num{invented}");
    const verdict = gate(fixture({ tex }), "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("invented");
  });

  it("refuses an item that neither proves a claim in Lean nor names it", () => {
    const root = fixture({ noLean: null });
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("no-lean.json is missing");
  });

  it("refuses a listed claim that gives no reason worth reading", () => {
    const root = fixture({ noLean: { claims: [{ text: "the leading term is exact", why: "none" }] } });
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("needs a why of at least 12 characters");
  });

  it("rejects an \\includegraphics target that does not exist", () => {
    const root = fixture();
    rmSync(join(root, "report/figs/sum.pdf"));
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("figs/sum.pdf");
  });

  it("reports numbers typed outside \\num{} without failing on them", () => {
    const tex = TEX.replace("samples.", "samples, measured 42 times.");
    const verdict = gate(fixture({ tex }), "proof", "t1");
    expect(verdict.ok).toBe(true);
    // It counts every digit run outside \num{}: a macro parameter counts too, and that is honest —
    // the number is reported, never gated.
    expect(verdict.detail).toMatch(/[1-9]\d* plain number\(s\) outside/);
  });

  it("fails an item that ships no section", () => {
    const root = fixture();
    rmSync(join(root, "report/report.tex"));
    expect(gate(root, "proof", "t1").detail).toContain("report/report.tex is missing");
  });
});
