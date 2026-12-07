// Contract types. One source of truth for state.json and the tick I/O.
export const PROFILES = ["lean-proof", "lean-research", "equivalence", "ts-code", "report"] as const;
export type Profile = (typeof PROFILES)[number];

export const STAGES = ["spec", "specReview", "proof", "antiTamper", "codeReview", "merge", "postMerge"] as const;
export type Stage = (typeof STAGES)[number];

// Runtime-readable list: the Lean model is generated from it, so a new status cannot stay invisible.
export const STATUSES = ["new", ...STAGES, "done", "escalated", "blocked", "failed", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export type GateRisk = "hard" | "soft";
export type GateVerdict = "green" | "red" | "skipped";
export interface GateResult {
  name: string;
  risk: GateRisk;
  verdict: GateVerdict;
  detail: string;
}

export interface Attempts {
  spec: number;
  specReview: number;
  proof: number;
  codeReview: number;
}

export interface Item {
  id: string;
  title: string;
  /** Repo-relative paths this item owns. Disjoint across items: parallel edits must not overlap. */
  files: string[];
  status: Status;
  attempts: Attempts;
  /** sha256 of the stage artifacts the next stage must not change. */
  digests: Record<string, string>;
  gates: Record<string, GateResult>;
  lastFailure: string | null;
  /** Transport errors (a model API timeout) are retried without charging an attempt. */
  transportRetries: number;
  /** Last thing the writing agent said, kept so an empty stage can be explained instead of guessed. */
  lastReply: string | null;
  /** The stage that ran out of attempts: a retry sends the item back there with a fresh budget. */
  failedAt?: Status;
  /** Last human hint for this item, passed to the agents through the prompt. */
  hint?: string;
  blockedBy: string[];
  /** Choices an agent made instead of asking. Visible in the report, never a gate. */
  assumptions: string[];
}

export interface Question {
  id: string;
  item: string | null;
  text: string;
  options: string[];
  fallback: string | null;
  answer: string | null;
}

export interface MergeState {
  mergedInto: string | null;
  postMerge: "green" | "red" | null;
}

export interface RunState {
  version: 1;
  run: string;
  profile: Profile;
  /** The requirement text exactly as it arrived. No markdown file is created for it. */
  requirement: string;
  repo: string;
  baseRef: string;
  branch: string;
  ticks: number;
  startedAt: number;
  /** Written on every save: a run whose heartbeat is old is dead, not slow. */
  updatedAt: number;
  status: "active" | "waiting" | "done" | "failed" | "cancelled";
  items: Item[];
  merge: MergeState;
  questions: Question[];
}

export type TickAction = "start" | "tick" | "answer" | "resume" | "retry" | "selftest";

export interface TickInput {
  /** Absolute path of the installed package, for resolving prompts/. */
  home: string;
  runDir: string;
  action: TickAction;
  answer?: { id: string; value: string };
  retry?: { item?: string; hint?: string };
}

export interface TickOutput {
  status: "progress" | "waiting_human" | "done" | "failed" | "cancelled";
  /** One line for the transcript: stage, item, gate, what happens next. */
  report: string;
  questions: Question[];
  nextTick: boolean;
}
