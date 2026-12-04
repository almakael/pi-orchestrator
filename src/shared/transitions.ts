// The only state logic: a pure function. No framework, no xstate.
import type { Status, Stage } from "./types.js";
import { STAGES } from "./types.js";

export const EVENTS = ["advance", "fail", "escalate", "block", "cancel", "resume", "hold"] as const;
export type Event = (typeof EVENTS)[number];

export interface NextInput {
  status: Status;
  event: Event;
  /** Attempts left for the stage that will run next. */
  attemptsLeft?: number;
  /** The same failure string occurred twice in a row. */
  repeatedFailure?: boolean;
  /** Stage to return to on "resume". */
  resumeTo?: Stage;
}

export interface NextResult {
  status: Status;
  /** Attempts left after this transition (only for "fail"). */
  attemptsLeft?: number;
  reason: string;
}

const TERMINAL: ReadonlySet<Status> = new Set(["done", "escalated", "blocked", "failed", "cancelled"]);

export function isTerminal(status: Status): boolean {
  return TERMINAL.has(status);
}

/** The stage that has to run again when a gate fails at `stage`. */
export function retryTarget(stage: Stage): Stage {
  switch (stage) {
    case "spec":
      return "spec";
    case "specReview":
      return "spec";
    case "postMerge":
      return "proof";
    default:
      return "proof";
  }
}

export function nextStage(stage: Stage): Status {
  const i = STAGES.indexOf(stage);
  return i === STAGES.length - 1 ? "done" : STAGES[i + 1]!;
}

export function apply(input: NextInput): NextResult {
  const { status, event } = input;
  if (isTerminal(status)) {
    const resumeTo = input.resumeTo;
    if (event === "resume" && resumeTo) return { status: resumeTo, reason: "resumed into " + resumeTo };
    return { status, reason: "terminal: no transition" };
  }
  if (event === "cancel") return { status: "cancelled", reason: "cancelled" };
  if (event === "escalate") return { status: "escalated", reason: "needs a person" };
  if (event === "block") return { status: "blocked", reason: "no progress" };
  if (event === "resume") return { status: status === "new" ? "spec" : status, reason: "resumed" };
  // A pause, not a move: the status stays, no attempt is spent, and a person is asked to look.
  if (event === "hold") return { status, reason: "held at " + status + ": a person has to look" };

  if (event === "advance") {
    if (status === "new") return { status: "spec", reason: "started" };
    return { status: nextStage(status as Stage), reason: "advanced from " + status };
  }

  // event === "fail"
  const stage = (status === "new" ? "spec" : status) as Stage;
  const target = retryTarget(stage);
  const left = input.attemptsLeft ?? 1;
  if (input.repeatedFailure) {
    return { status: "escalated", reason: "same failure twice at " + stage + ": " + target + " would repeat" };
  }
  if (left <= 0) {
    return { status: "escalated", reason: "attempts exhausted at " + stage };
  }
  return { status: target, attemptsLeft: left - 1, reason: "back to " + target };
}
