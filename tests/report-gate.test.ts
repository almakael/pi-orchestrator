import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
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
  tolerance?: Record<string, number | { rtol?: number; atol?: number }>;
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
  /** The claim the item proves in Lean, written to lean.json with the file it names. */
  lean?: { file: string; declarations: string[] } | null;
  /** A lakefile above the proof, so the gate builds the project instead of the single file. */
  lakefile?: boolean;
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
  // A claim is a lemma: lean.json names the file, and the gate has to build what it lists.
  if (over.lean !== null && over.lean !== undefined) {
    put(root, "work/t1/lean.json", JSON.stringify(over.lean) + "\n");
    if (over.lean.file !== "") put(root, "work/t1/" + over.lean.file, "def dosCrho (nu : Float) : Float := nu\n");
    if (over.lakefile === true) put(root, "work/t1/proof/lakefile.toml", 'name = "dos"\n');
  }
  put(root, "report/report.tex", over.tex ?? TEX);
  return root;
}

function gate(root: string, ...args: string[]): { ok: boolean; detail: string } {
  return gateWith(root, {}, args);
}

/** The same gate with an environment of its own: $LEAN and $LAKE are how a toolchain is named. */
function gateWith(root: string, env: Record<string, string>, args: string[]): { ok: boolean; detail: string } {
  // A stand-in toolchain lives in <root>/bin, ahead of whatever the machine really has.
  const path = join(root, "bin") + delimiter + (process.env.PATH ?? "");
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: "utf8", timeout: 300_000, env: { ...process.env, ...env, PATH: path } });
  const line = (run.stdout ?? "").trimEnd().split("\n").filter((l) => l.startsWith("{")).pop();
  if (line === undefined) throw new Error("no verdict line from the gate: " + (run.stdout ?? "") + (run.stderr ?? ""));
  return JSON.parse(line) as { ok: boolean; detail: string };
}

/** A toolchain the gate cannot tell from the real one: it only reads the exit status and the words. */
function fakeTool(root: string, name: string, body: string): void {
  const path = join(root, "bin", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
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

  it("accepts an absolute floor for a stochastic estimate", () => {
    // The default run writes energy = 4.5 at seed 7; only atol can admit this difference.
    const root = fixture({
      numbers: { energy: 4.5000001, count: 42 },
      tolerance: { energy: { rtol: 1e-9, atol: 1e-3 } },
    });
    expect(gate(root, "evidence", "7", "t1").ok).toBe(true);
  });

  it("still rejects a difference larger than the absolute floor", () => {
    const root = fixture({ numbers: { energy: 4.6, count: 42 }, tolerance: { energy: { rtol: 1e-9, atol: 1e-3 } } });
    const verdict = gate(root, "evidence", "7", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("atol 0.001");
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
});

describe("report gate: the claim is built", () => {
  const PROOF = { file: "proof/Dos/Basic.lean", declarations: ["dosCrho"] };
  /** The compiler's own words: they are what the detail has to carry back. */
  const BROKEN = "echo 'Basic.lean:3:0: error: unknown identifier dosCrho' >&2\nexit 1";

  it("goes red on a failing build, and the detail carries the compiler's output", () => {
    const root = fixture({ lean: PROOF });
    fakeTool(root, "lean", BROKEN);
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("proof/Dos/Basic.lean");
    expect(verdict.detail).toContain("unknown identifier dosCrho");
  });

  it("accepts a build in which every listed declaration exists", () => {
    const root = fixture({ lean: PROOF });
    fakeTool(root, "lean", "exit 0");
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("1 declaration(s) in proof/Dos/Basic.lean");
    expect(verdict.detail).toContain("found by #check");
  });

  it("names a missing toolchain instead of skipping the proof", () => {
    const root = fixture({ lean: PROOF });
    const verdict = gateWith(root, { LEAN: "no-such-lean-compiler" }, ["proof", "t1"]);
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("is not installed on this machine");
    expect(verdict.detail).toContain("no-such-lean-compiler");
  });

  it("builds the project when a lakefile is present", () => {
    const root = fixture({ lean: PROOF, lakefile: true });
    fakeTool(root, "lake", "exit 0");
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("built by lake build");
  });

  it("goes red when the declared name is not in the environment the build produced", () => {
    // The project builds; lean.json names a declaration the kernel has never heard of.
    const root = fixture({ lean: PROOF, lakefile: true });
    fakeTool(root, "lake", 'case "$1" in build) exit 0;; esac\necho "unknown identifier dosCrho" >&2\nexit 1');
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("is not in its environment");
    expect(verdict.detail).toContain("unknown identifier dosCrho");
  });

  it("keeps no-lean.json as the whole requirement when lean.json lists nothing", () => {
    const root = fixture({ lean: { file: "", declarations: [] } });
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("no lean.json declarations");
  });

  it("refuses a declaration list that is not a list of Lean names", () => {
    const root = fixture({ lean: { file: "proof/Dos/Basic.lean", declarations: ["dos Crho"] } });
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("is not a Lean name");
  });

  it("refuses a lean.json that names a file the item does not have", () => {
    const root = fixture();
    put(root, "work/t1/lean.json", JSON.stringify({ file: "proof/Gone.lean", declarations: ["dosCrho"] }));
    const verdict = gate(root, "proof", "t1");
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("proof/Gone.lean");
  });
});

describe("report gate: proof without a claim", () => {
  it("fails an item that ships no section", () => {
    const root = fixture();
    rmSync(join(root, "report/report.tex"));
    expect(gate(root, "proof", "t1").detail).toContain("report/report.tex is missing");
  });
});

describe("report gate: figures", () => {
  const reviewed = (root: string, entries: unknown[]): string => {
    put(root, "work/t1/figures.review.json", JSON.stringify({ figures: entries }, null, 2) + "\n");
    return root;
  };
  // No PDF is rendered here: the gate is about the recorded review, not about poppler.
  const figures = (root: string, ...args: string[]) => gateWith(root, { FIG_RENDER: "noop" }, ["figures", "t1", ...args]);

  it("goes red when no review was recorded at all", () => {
    const verdict = figures(fixture());
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("figures.review.json is missing");
  });

  it("goes red when a figure has no entry in the review", () => {
    const verdict = figures(reviewed(fixture(), []));
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("report/figs/sum.pdf has no entry");
  });

  it("goes red on a mismatch that does not say why", () => {
    const root = reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "", model: "openrouter/some-vision", verdict: "mismatch", note: "no axes" }]);
    const verdict = figures(root);
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("without a why");
  });

  it("accepts a mismatch that explains the deviation", () => {
    const root = reviewed(fixture(), [
      { figure: "figs/sum.pdf", caption: "", model: "openrouter/some-vision", verdict: "mismatch", note: "no axes", why: "the page shows a straight line where the caption claims a peak" },
    ]);
    expect(figures(root).ok).toBe(true);
  });

  it("treats an unreviewed figure as red, and names the command that reviews it", () => {
    const verdict = figures(reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "", model: "", verdict: "unreviewed", note: "not looked at" }]));
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("is unreviewed");
    expect(verdict.detail).toContain("figure-review.mjs t1");
  });

  it("accepts an unreviewed figure only when the operator says so", () => {
    const root = reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "", model: "", verdict: "unreviewed", note: "not looked at" }]);
    const verdict = figures(root, "--allow-unreviewed");
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("allowed by --allow-unreviewed");
  });

  it("is green when every figure was reviewed ok, and says rendering was skipped", () => {
    const root = reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "Total energy.", model: "openrouter/some-vision", verdict: "ok", note: "a curve with axes" }]);
    const verdict = figures(root);
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("1 of 1 figure(s) reviewed ok");
    expect(verdict.detail).toContain("rendering skipped: FIG_RENDER=noop");
  });

  it("refuses a verdict nobody signed", () => {
    const root = reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "", model: "", verdict: "ok", note: "trust me" }]);
    const verdict = figures(root);
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("names no model");
  });

  it("refuses a verdict that is not one of the three", () => {
    const root = reviewed(fixture(), [{ figure: "figs/sum.pdf", caption: "", model: "openrouter/some-vision", verdict: "fine", note: "" }]);
    expect(figures(root).detail).toContain('has verdict "fine"');
  });

  it("does not ask for a review when the report ships no figure", () => {
    const verdict = figures(fixture({ figure: false }));
    expect(verdict.ok).toBe(true);
    expect(verdict.detail).toContain("no report/figs/*.pdf");
  });
});

