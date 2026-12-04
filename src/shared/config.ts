// .pi/pipe/config.json: read, validate, default. No zod, no schema library.
import { PROFILES, type Profile, type RunState } from "./types.js";

export interface Config {
  profile: Profile;
  baseRef: string;
  /** ssh alias or user@host of the Debian box that owns Lean. */
  leanHost: string;
  /** Directory on leanHost holding the bare mirror and run worktrees. */
  remoteRoot: string;
  concurrency: number;
  maxTicks: number;
  deadlineHours: number;
  tickBudgetMs: number;
  agentTimeoutMs: number;
  /** Samples the proof stage may draw in one tick before the item fails. 1 = one shot, as before. */
  proofAttempts: number;
  /**
   * What the coding agent gets: "deny" refuses bash entirely, "unconfined" gives a shell that can write
   * anywhere the process can, "auto" refuses it for ts-code and allows it where a build needs iterating.
   */
  agentShell: "auto" | "deny" | "unconfined";
  attempts: { spec: number; specReview: number; proof: number; codeReview: number };
  model: { spec: string; review: string; prover: string };
  /** Review verdicts: a Jev model when available, a schema-bound agent otherwise. */
  review: { engine: "agent" | "jev" };
  commands: {
    /** Authoritative build, run on leanHost through flock. */
    build: string;
    /** Single-file check for fast iterations, run on leanHost. */
    checkFile: string;
    /** Formatter/linter, run on leanHost. */
    lint: string;
    /** Node/TS build for the ts-code profile, run locally. */
    localBuild: string;
    localTest: string;
  };
  /** "block" parks an item on every agent question; "default" lets it proceed and records the question. */
  questions: { mode: "block" | "default" };
  axioms: string[];
  /** Hard cap on the files one item may touch: a proof is a module, not a folder of experiments. */
  fileBudget: { spec: number; proof: number };
  /** Keep finished worktrees on disk for inspection instead of collecting them. */
  keepWorktrees: boolean;
  /** A numeric experiment before the spec: numbers arrive as Lean anchors the kernel re-checks. */
  hypothesis: { enabled: boolean };
  /** 'native_decide' trusts the compiler through Lean.ofReduceBool. Off unless a project asks. */
  allowNativeDecide: boolean;
  /** Extra extensions granted to research agents (e.g. donsetch). */
  agentExtensions: string[];
}

export const DEFAULT_CONFIG: Config = {
  profile: "lean-proof",
  baseRef: "main",
  // "local" means the Lean toolchain is on this machine. A personal ssh alias must never be a
  // shipped default: on any other host every Lean gate then fails with a DNS error that reads like
  // a broken proof. Set a host or user@host here, or in .pi/pipe/config.json, to build remotely.
  leanHost: "local",
  /** Relative to the project root: the pipeline never writes outside the repo it works on. */
  remoteRoot: ".pi/pipe/remote",
  concurrency: 2,
  maxTicks: 200,
  deadlineHours: 12,
  tickBudgetMs: 12 * 60 * 1000,
  agentTimeoutMs: 9 * 60 * 1000,
  proofAttempts: 1,
  agentShell: "auto",
  attempts: { spec: 2, specReview: 2, proof: 3, codeReview: 2 },
  model: { spec: "deepseek/deepseek-flash", review: "deepseek/deepseek-flash", prover: "deepseek/deepseek-flash" },
  review: { engine: "agent" },
  commands: {
    build: "lake build -j2",
    checkFile: "lake env lean",
    lint: "lean-fmt",
    localBuild: "npm run typecheck",
    localTest: "npm test",
  },
  questions: { mode: "default" },
  axioms: ["propext", "Classical.choice", "Quot.sound"],
  // spec = spec + probe + anchors + one helper; proof = module + check file + aggregator + one helper.
  fileBudget: { spec: 4, proof: 4 },
  keepWorktrees: false,
  // On by default: the scout never blocks the item (bad anchors are dropped, the text still guides),
  // and on discovery tasks it is the only stage that can invent the statement.
  hypothesis: { enabled: true },
  // native_decide is honest but weaker: the kernel trusts compiled code instead of re-checking it.
  allowNativeDecide: false,
  agentExtensions: ["donsetch"],
};


/** Minutes as the shortest label that keeps the value exact: 0m, 45m, 1h, 1h30m. */
export function formatMinutes(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.trunc(minutes)) : 0;
  const hours = Math.trunc(total / 60);
  const rest = total % 60;
  if (hours === 0) return rest + "m";
  return rest === 0 ? hours + "h" : hours + "h" + rest + "m";
}

function num(v: unknown, lo: number, hi: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}

/** Only known keys, only valid values; anything else is an error, never a silent default. */
export function parseConfig(raw: unknown): { ok: true; config: Config } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "config: expected an object" };
  const r = raw as Record<string, unknown>;
  const c: Config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));

  if (r.profile !== undefined) {
    if (!PROFILES.includes(r.profile as Profile)) return { ok: false, error: "config.profile: unknown profile" };
    c.profile = r.profile as Profile;
  }
  if (r.baseRef !== undefined) {
    const v = str(r.baseRef);
    if (!v) return { ok: false, error: "config.baseRef: expected a non-empty string" };
    c.baseRef = v;
  }
  for (const key of ["leanHost", "remoteRoot"] as const) {
    if (r[key] === undefined) continue;
    const v = str(r[key]);
    if (!v) return { ok: false, error: "config." + key + ": expected a non-empty string" };
    c[key] = v;
  }
  const bounded: Array<[keyof Config, number, number]> = [
    ["concurrency", 1, 4],
    ["maxTicks", 1, 2000],
    ["deadlineHours", 1, 168],
    ["tickBudgetMs", 60_000, 13 * 60 * 1000],
    ["agentTimeoutMs", 30_000, 12 * 60 * 1000],
    ["proofAttempts", 1, 3],
  ];
  for (const [key, lo, hi] of bounded) {
    if (r[key] === undefined) continue;
    const v = num(r[key], lo, hi);
    if (v === null) return { ok: false, error: "config." + String(key) + ": expected an integer in " + lo + ".." + hi };
    (c as unknown as Record<string, number>)[key as string] = v;
  }
  if (c.agentTimeoutMs >= c.tickBudgetMs) return { ok: false, error: "config: agentTimeoutMs must be below tickBudgetMs" };

  const mergeObj = (key: "attempts" | "model" | "commands", target: Record<string, unknown>) => {
    const v = r[key];
    if (v === undefined) return null;
    if (typeof v !== "object" || v === null) return "config." + key + ": expected an object";
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (!(k in target)) return "config." + key + "." + k + ": unknown key";
      if (typeof val !== "string" || val.trim() === "") return "config." + key + "." + k + ": expected a non-empty string";
      target[k] = val;
    }
    return null;
  };
  for (const key of ["attempts", "model", "commands"] as const) {
    const target = c[key] as unknown as Record<string, unknown>;
    const err = mergeObj(key, target);
    if (err) return { ok: false, error: err };
    if (key === "attempts") {
      for (const [k, v] of Object.entries(target)) {
        const n = num(v, 1, 9);
        if (n === null) return { ok: false, error: "config.attempts." + k + ": expected 1..9" };
        target[k] = n;
      }
    }
  }
  if (r.agentShell !== undefined) {
    if (r.agentShell !== "auto" && r.agentShell !== "deny" && r.agentShell !== "unconfined") {
      return { ok: false, error: "config.agentShell: expected auto, deny or unconfined" };
    }
    c.agentShell = r.agentShell;
  }
  if (r.review !== undefined) {
    const v = r.review;
    if (typeof v !== "object" || v === null) return { ok: false, error: "config.review: expected an object" };
    const engine = (v as Record<string, unknown>).engine;
    if (engine !== undefined) {
      if (engine !== "agent" && engine !== "jev") return { ok: false, error: "config.review.engine: expected agent or jev" };
      c.review.engine = engine;
    }
  }
  if (r.questions !== undefined) {
    const v = r.questions;
    const mode = typeof v === "object" && v !== null ? (v as Record<string, unknown>).mode : undefined;
    if (mode !== undefined) {
      if (mode !== "block" && mode !== "default") return { ok: false, error: "config.questions.mode: expected block or default" };
      c.questions.mode = mode;
    }
  }
  if (r.axioms !== undefined) {
    if (!Array.isArray(r.axioms) || r.axioms.some((a) => typeof a !== "string")) {
      return { ok: false, error: "config.axioms: expected an array of strings" };
    }
    c.axioms = [...(r.axioms as string[])];
  }
  if (r.fileBudget !== undefined) {
    const v = r.fileBudget as Record<string, unknown>;
    const spec = num(v?.spec, 1, 20);
    const proof = num(v?.proof, 1, 20);
    if (typeof v !== "object" || v === null || spec === null || proof === null) {
      return { ok: false, error: "config.fileBudget: expected { spec, proof } in 1..20" };
    }
    c.fileBudget = { spec, proof };
  }
  if (r.hypothesis !== undefined) {
    const v = r.hypothesis as Record<string, unknown>;
    if (typeof v !== "object" || v === null || typeof v.enabled !== "boolean") {
      return { ok: false, error: "config.hypothesis: expected { enabled: boolean }" };
    }
    c.hypothesis = { enabled: v.enabled };
  }
  if (r.keepWorktrees !== undefined) {
    if (typeof r.keepWorktrees !== "boolean") return { ok: false, error: "config.keepWorktrees: expected a boolean" };
    c.keepWorktrees = r.keepWorktrees;
  }
  if (r.allowNativeDecide !== undefined) {
    if (typeof r.allowNativeDecide !== "boolean") return { ok: false, error: "config.allowNativeDecide: expected a boolean" };
    c.allowNativeDecide = r.allowNativeDecide;
  }
  if (r.agentExtensions !== undefined) {
    if (!Array.isArray(r.agentExtensions) || r.agentExtensions.some((a) => typeof a !== "string")) {
      return { ok: false, error: "config.agentExtensions: expected an array of strings" };
    }
    c.agentExtensions = [...(r.agentExtensions as string[])];
  }
  return { ok: true, config: c };
}

/** A run with no tick for three budgets is dead: its session is gone, not thinking. */
export function stale(state: RunState, tickBudgetMs: number, now = Date.now()): boolean {
  if (state.status !== "active") return false;
  return now - (state.updatedAt || state.startedAt) > 3 * tickBudgetMs;
}

/**
 * The budget the note can assume: it has no repo to read, so it mirrors stale() at the documented
 * default pace — dead after three of those. Rendering only; the decision stays with stale().
 */
const NOTE_TICK_BUDGET_MS = DEFAULT_CONFIG.tickBudgetMs;

/** One line while rendering: empty unless the run is stale at the default budget. Pure. */
export function stallNote(state: RunState, now: number): string {
  if (!stale(state, NOTE_TICK_BUDGET_MS, now)) return "";
  return "STALLED: no tick for " + formatMinutes((now - (state.updatedAt || state.startedAt)) / 60_000);
}
