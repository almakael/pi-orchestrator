// Shell gates: declarations only. The program runs them and parses the verdict.
import type { GateRisk, GateVerdict, Profile } from "../shared/types.js";

export interface GateVars {
  repo: string;
  specFiles: string[];
  proofFiles: string[];
  anchors: string;
  probeFile: string;
  build: string;
  checkFile: string;
  lint: string;
  /** The project's own scripts: a ts-code item is gated by the project, not by our defaults. */
  localBuild: string;
  localTest: string;
  /** A report the item ships: it has to compile wherever the proof lives. */
  paperFiles: string[];
  /** Absolute path of this package's report gate; the target project does not vendor a copy. */
  reportGate?: string;
  /** The item whose work/<id>/ directory the report gates read and rerun. */
  itemId?: string;
  /** The Lean toolchain the report gate builds lean.json with; absent means PATH, then lean/lake. */
  lean?: string;
  lake?: string;
  /** The seed the evidence gate injects: numbers that ignore it are red. */
  reportSeed?: number;
}

export interface ShellGate {
  name: string;
  risk: GateRisk;
  timeoutMs: number;
  /** "fail" inverts the verdict: success means the gate is red (triviality probe). */
  expect?: "pass" | "fail";
  command: (v: GateVars) => string;
}

const quote = (files: string[]) => files.map(shq).join(" ");
const shq = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";

/** A probe that compiles proves the statement is trivial: success here is a red gate. */
const probeNotTrivial: ShellGate = {
  name: "probe_not_trivial",
  risk: "hard",
  expect: "fail",
  timeoutMs: 300_000,
  command: (v) => (v.probeFile ? v.checkFile + " '" + v.probeFile + "'" : "echo 'no probe file was written' && false"),
};

/** Spec modules the other stages import have to exist as build artifacts, not just as files. */
const specBuild: ShellGate = {
  name: "spec_build",
  risk: "hard",
  timeoutMs: 600_000,
  command: (v) => {
    const modules = v.specFiles.map((f) => f.replace(/\.lean$/, "").replace(/\//g, "."));
    return modules.length === 0 ? "echo 'no spec module to build' && false" : v.build + " " + modules.map((m) => "'" + m + "'").join(" ");
  },
};

const specTypecheck: ShellGate = {
  name: "spec_typecheck",
  risk: "hard",
  timeoutMs: 240_000,
  command: (v) => v.specFiles.map((f) => v.checkFile + " '" + f + "'").join(" && ") || "echo 'no spec file was written' && false",
};

const proofTypecheck: ShellGate = {
  name: "proof_typecheck",
  risk: "hard",
  timeoutMs: 600_000,
  command: (v) => v.proofFiles.map((f) => v.checkFile + " '" + f + "'").join(" && ") || "echo 'no proof file was written' && false",
};

const lintGate: ShellGate = {
  name: "lint",
  risk: "hard",
  timeoutMs: 180_000,
  // Mandatory and self-correcting: the formatter rewrites the proof, its lint rules apply their own
  // fixes, and only then does the check decide. Running before proof_typecheck means the file that
  // gets typechecked, committed and merged is the formatted one, not a version that dies later.
  // $HOME/.local/bin is where a hand-installed formatter lands and a non-login shell does not read
  // the profile; lean-fmt shells out to lean, so elan's directory matters as much as its own.
  command: (v) => {
    if (v.proofFiles.length === 0) return "true";
    const tool = v.lint;
    const files = quote(v.proofFiles);
    return (
      "PATH=$HOME/.local/bin:$HOME/.elan/bin:$PATH; command -v " + tool + " >/dev/null || { echo 'the lean-proof profile requires " + tool + "'; exit 1; }; " +
      tool + " format --check " + files + " || { " + tool + " format " + files + " && " + tool + " check --fix " + files + " && " + tool + " format --check " + files + "; }"
    );
  },
};

const paperBuild: ShellGate = {
  name: "paper_build",
  risk: "hard",
  timeoutMs: 600_000,
  // Nothing to build is not a failure: only an item that ships a paper is asked to compile it.
  command: (v) =>
    v.paperFiles.length === 0
      ? "true"
      : v.paperFiles
          .map((f) => "latexmk -pdf -halt-on-error -interaction=nonstopmode -outdir='" + ".paper-build/" + f.replace(/[^A-Za-z0-9._-]+/g, "-") + "' '" + f + "'")
          .join(" && "),
};

const fullBuild: ShellGate = {
  name: "build",
  risk: "hard",
  timeoutMs: 900_000,
  command: (v) => v.build,
};

const anchorsRun: ShellGate = {
  name: "anchors",
  risk: "hard",
  timeoutMs: 600_000,
  command: (v) => (v.anchors ? v.checkFile + " '" + v.anchors + "'" : "echo 'no anchors file was written' && false"),
};

const tsTypecheck: ShellGate = {
  name: "typecheck",
  risk: "hard",
  timeoutMs: 300_000,
  command: (v) => v.localBuild,
};

const tsTest: ShellGate = {
  name: "test",
  risk: "hard",
  timeoutMs: 600_000,
  command: (v) => v.localTest,
};

const tsConformance: ShellGate = {
  name: "conformance",
  risk: "hard",
  timeoutMs: 300_000,
  // The Lean model and the TypeScript table must agree; the proofs are worthless otherwise.
  // --if-present: a project without a conformance script is not silently failed by a missing file.
  command: () => "npm run --if-present -s conformance",
};

const tsNoTodo: ShellGate = {
  name: "no_todo",
  risk: "hard",
  timeoutMs: 60_000,
  // Only the files the item touched: a marker committed before it started is not its leftover, and a
  // worktree that changed nothing has nothing to answer for. The bracket keeps this declaration from
  // matching itself when the gate scans the file it lives in.
  command: () =>
    "label='TO''DO or FIX''ME'; changed=$(git status --porcelain --untracked-files=all) || { printf '{\"ok\":false,\"detail\":\"git status failed\"}\\n'; exit 0; }; " +
    "files=$(printf '%s\\n' \"$changed\" | sed 's/^...//;s/^.* -> //'); " +
    "offenders=''; for f in $files; do if [ -f \"$f\" ] && grep -qE 'TO[D]O|FIX[M]E' \"$f\"; then offenders=\"$offenders $f\"; fi; done; " +
    "if [ -n \"$offenders\" ]; then printf '{\"ok\":false,\"detail\":\"%s in%s\"}\\n' \"$label\" \"$offenders\"; else printf '{\"ok\":true,\"detail\":\"no %s in the changed files\"}\\n' \"$label\"; fi; exit 0",
};

/**
 * The project's own full check, when it declares one. This is what keeps a self-run honest: the shipped
 * bundle, the Lean enums generated from the TypeScript tables, the Lean audit of those enums and the
 * conformance walk all have to pass before an item that edited the orchestrator merges into it.
 */
const tsVerify: ShellGate = {
  name: "verify",
  risk: "hard",
  timeoutMs: 1_200_000,
  command: () => "npm run --if-present -s verify",
};

/** One report gate command: the script lives in this package, the item is the worktree's own. */
const reportGate = (v: GateVars, sub: string, args: string[]): string =>
  "node " + quote([v.reportGate ?? "scripts/report-gate.mjs"]) + " " + [sub, ...args].join(" ").trim();

/** The evidence exists and says what it measures: run.sh, numbers.json, a note with the seed. */
const reportSpec: ShellGate = {
  name: "report_spec",
  risk: "hard",
  timeoutMs: 60_000,
  command: (v) => reportGate(v, "spec", [v.itemId ?? ""]),
};

/**
 * The section compiles, its figures exist, every \num{key} is a recorded number, and every
 * declaration lean.json lists is built and found in the built environment.
 */
const reportProof: ShellGate = {
  name: "report_proof",
  risk: "hard",
  timeoutMs: 900_000,
  // A config that names a toolchain the PATH does not carry reaches the gate script this way.
  command: (v) => (v.lean === undefined || v.lake === undefined ? "" : "LEAN=" + shq(v.lean) + " LAKE=" + shq(v.lake) + " ") + reportGate(v, "proof", [v.itemId ?? ""]),
};

/** The numbers reproduce from the script and move with the seed: the one check prose cannot fake. */
const reportEvidence: ShellGate = {
  name: "report_evidence",
  risk: "hard",
  timeoutMs: 900_000,
  command: (v) => reportGate(v, "evidence", [String(v.reportSeed ?? 1), v.itemId ?? ""]),
};

/**
 * A figure is a picture: no rerun can tell a redrawn plot from the one that was reviewed, so a vision
 * model reviews it and the verdict is recorded in work/<item>/figures.review.json. An entry that is
 * missing, or unreviewed, is red: silence is not approval. No --allow-unreviewed here.
 */
const reportFigures: ShellGate = {
  name: "report_figures",
  risk: "hard",
  timeoutMs: 300_000,
  command: (v) => reportGate(v, "figures", [v.itemId ?? ""]),
};

const GATES: Record<Profile, Partial<Record<"spec" | "proof" | "antiTamper" | "postMerge", ShellGate[]>>> = {
  // Anchors are written by the spec stage, so they are typechecked there: a broken anchors file
  // that only fails after the merge has already polluted main.
  "lean-proof": { spec: [specBuild, probeNotTrivial, specTypecheck, anchorsRun], proof: [lintGate, proofTypecheck], antiTamper: [fullBuild, paperBuild], postMerge: [fullBuild, anchorsRun] },
  // Research: Mathlib and Physlib bring their own style, so formatting is not a criterion here.
  // Every correctness gate stays identical to lean-proof; only the cosmetic one is dropped.
  "lean-research": { spec: [specBuild, probeNotTrivial, specTypecheck, anchorsRun], proof: [proofTypecheck], antiTamper: [fullBuild, paperBuild], postMerge: [fullBuild, anchorsRun] },
  equivalence: { proof: [proofTypecheck], antiTamper: [fullBuild], postMerge: [fullBuild] },
  "ts-code": { proof: [tsTypecheck, tsNoTodo, tsConformance], antiTamper: [tsTest], postMerge: [tsTypecheck, tsTest, tsVerify, tsConformance] },
  // A report item is computed and written by two different runs, and the stages follow that split:
  // - spec runs the computing half, so the cheapest structural gate sits here: an item with no
  //   run.sh, no numbers.json or no note naming the seed has nothing for any later stage to check.
  // - proof runs the writing half, so the section gate sits here: it must build, its figures must
  //   exist and every \num{key} must name a number the evidence recorded.
  // - antiTamper reruns the script (twice, with different seeds) because this is the stage where the
  //   tree is already committed and the only thing left to distrust is the recorded copy itself.
  // - postMerge repeats the section gate, because a merge is where a figure path or a key breaks, and
  //   adds the figure review, so a merged report cannot carry an unreviewed figure silently.
  report: { spec: [reportSpec], proof: [reportProof], antiTamper: [reportEvidence], postMerge: [reportFigures, reportProof] },
};

/**
 * Stages that deliberately have no shell gate for a profile, and why. Without this table a missing
 * declaration is indistinguishable from "everything is fine", so the registry test demands one or
 * the other for every (profile, stage) pair.
 */
export const NO_SHELL_GATES: Record<Profile, Partial<Record<"spec" | "proof" | "antiTamper" | "postMerge", string>>> = {
  "lean-proof": {},
  "lean-research": {},
  equivalence: { spec: "the spec stage is the prover's own statement check, no shell command is defined for it" },
  "ts-code": { spec: "a ts-code spec is checked by pure gates: declared files, budget, at least three test cases" },
  report: {},
};

export function shellGates(profile: Profile, stage: "spec" | "proof" | "antiTamper" | "postMerge"): ShellGate[] {
  return GATES[profile][stage] ?? [];
}

export interface ShellResult {
  exitCode: number;
  output: string;
}

export interface Verdict {
  verdict: GateVerdict;
  detail: string;
}

/** A gate reports JSON on its last line: {"ok": true, "detail": "..."}. Exit code is authoritative otherwise. */
export function judgeShell(result: ShellResult, expect: "pass" | "fail" = "pass"): Verdict {
  const wantGreen = (passed: boolean) => (passed === (expect === "pass") ? "green" : "red");
  const lines = result.output.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 20); i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as { ok?: unknown; detail?: unknown };
      if (typeof parsed.ok === "boolean") {
        return {
          verdict: wantGreen(parsed.ok && result.exitCode === 0),
          detail: typeof parsed.detail === "string" ? parsed.detail.slice(0, 500) : "",
        };
      }
    } catch {
      // not the verdict line
    }
  }
  return { verdict: wantGreen(result.exitCode === 0), detail: tail(result.output) };
}

const NOT_A_REJECTION = /no such file|unknown module|cannot find|invalid import|unknown constant/i;

/** A probe is only evidence when Lean actually read it and refused the proof. */
export function judgeProbe(result: ShellResult): Verdict {
  if (result.exitCode === 0) return { verdict: "red", detail: "probe compiles: the statement is trivial" };
  if (NOT_A_REJECTION.test(result.output)) return { verdict: "red", detail: "probe did not run: " + tail(result.output) };
  return { verdict: "green", detail: "probe rejected the statement" };
}

/** A test run that reports zero passes proved nothing, whatever its exit code said. */
export function testsRan(output: string): { verdict: "green" | "red"; detail: string } {
  // node --test prints "pass N", vitest "Tests  N passed", jest "Tests: N passed".
  const counted = /pass (\d+)/.exec(output) ?? /Tests\s+(\d+) passed/.exec(output) ?? /Tests:\s+(\d+) passed/.exec(output);
  const ran = counted ? Number(counted[1]) : null;
  if (ran === null) return { verdict: "green", detail: "no test count in the output" };
  return { verdict: ran === 0 ? "red" : "green", detail: ran + " test(s) ran" };
}

export function tail(output: string, lines = 8): string {
  return output.trimEnd().split("\n").slice(-lines).join("\n").slice(-1500);
}
