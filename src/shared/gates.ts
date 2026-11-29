// Shell gates: declarations only. The program runs them and parses the verdict.
import type { GateRisk, GateVerdict, Profile } from "../shared/types.js";

export interface GateVars {
  repo: string;
  specFiles: string[];
  proofFiles: string[];
  anchors: string;
  build: string;
  checkFile: string;
  lint: string;
}

export interface ShellGate {
  name: string;
  risk: GateRisk;
  /** "remote" runs on leanHost, "local" runs where Pi runs. */
  where: "local" | "remote";
  timeoutMs: number;
  command: (v: GateVars) => string;
}

const quote = (files: string[]) => files.map((f) => "'" + f + "'").join(" ");

const NOTHING_TO_LINT = "true";

/** lean-fmt prints problems and exits non-zero; run it only when there are files. */
const lintGate: ShellGate = {
  name: "lint",
  risk: "soft",
  where: "remote",
  timeoutMs: 120_000,
  command: (v) => (v.proofFiles.length === 0 ? NOTHING_TO_LINT : v.lint + " --check " + quote(v.proofFiles)),
};

/** Fast per-file elaboration: catches type errors without a full build. */
const specTypecheck: ShellGate = {
  name: "spec_typecheck",
  risk: "hard",
  where: "remote",
  timeoutMs: 240_000,
  command: (v) => v.specFiles.map((f) => v.checkFile + " '" + f + "'").join(" && ") || "false",
};

const proofTypecheck: ShellGate = {
  name: "proof_typecheck",
  risk: "hard",
  where: "remote",
  timeoutMs: 600_000,
  command: (v) => v.proofFiles.map((f) => v.checkFile + " '" + f + "'").join(" && ") || "false",
};

const fullBuild: ShellGate = {
  name: "build",
  risk: "hard",
  where: "remote",
  timeoutMs: 900_000,
  command: (v) => v.build,
};

const anchorsRun: ShellGate = {
  name: "anchors",
  risk: "hard",
  where: "remote",
  timeoutMs: 600_000,
  command: (v) => (v.anchors ? v.checkFile + " '" + v.anchors + "'" : "false"),
};

const tsTypecheck: ShellGate = {
  name: "typecheck",
  risk: "hard",
  where: "local",
  timeoutMs: 300_000,
  command: () => "npm run typecheck",
};

const tsTest: ShellGate = {
  name: "test",
  risk: "hard",
  where: "local",
  timeoutMs: 600_000,
  command: () => "npm test",
};

const GATES: Record<Profile, Partial<Record<"spec" | "proof" | "antiTamper" | "postMerge", ShellGate[]>>> = {
  "lean-proof": { spec: [specTypecheck], proof: [proofTypecheck, lintGate], antiTamper: [fullBuild], postMerge: [fullBuild, anchorsRun] },
  "lean-research": { spec: [specTypecheck], proof: [proofTypecheck, lintGate], antiTamper: [fullBuild], postMerge: [fullBuild, anchorsRun] },
  equivalence: { proof: [proofTypecheck], antiTamper: [fullBuild], postMerge: [fullBuild] },
  "ts-code": { proof: [tsTypecheck], antiTamper: [tsTest], postMerge: [tsTypecheck, tsTest] },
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
export function judgeShell(result: ShellResult): Verdict {
  const lines = result.output.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 20); i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as { ok?: unknown; detail?: unknown };
      if (typeof parsed.ok === "boolean") {
        return {
          verdict: parsed.ok && result.exitCode === 0 ? "green" : "red",
          detail: typeof parsed.detail === "string" ? parsed.detail.slice(0, 500) : "",
        };
      }
    } catch {
      // not the verdict line
    }
  }
  return { verdict: result.exitCode === 0 ? "green" : "red", detail: tail(result.output) };
}

export function tail(output: string, lines = 8): string {
  return output.trimEnd().split("\n").slice(-lines).join("\n").slice(-1500);
}
