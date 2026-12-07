// Pure state helpers: no fs, no crypto — the program (guest) uses these too.
import { apply, isTerminal } from "./transitions.js";
import type { Attempts, Item, RunState, Stage, Status } from "./types.js";

/** The part of an item that a transition can touch. Mirrored by Pipe.stepItem in Lean. */
export interface ItemCore {
  status: Status;
  attempts: Attempts;
  lastFailure: string | null;
  blockedBy: string[];
  /** The stage that ran out of attempts; set by a step that escalates, cleared by a retry. */
  failedAt?: Status;
  /** Last human hint, kept across retries until a new one arrives. */
  hint?: string;
}

export function counterFor(status: Status): keyof Attempts {
  return status === "spec" ? "spec" : status === "specReview" ? "specReview" : status === "codeReview" ? "codeReview" : "proof";
}

/**
 * Advance or fail back, consuming exactly one attempt. This is the whole decision: no model, no fs.
 * Conformance rows compare it against Pipe.stepItem, so a change here has to be made twice on purpose.
 */
export function stepItem(core: ItemCore, event: "advance" | "fail", repeated: boolean, failure: string | null, limits: Attempts): ItemCore {
  if (event === "advance") {
    const next = apply({ status: core.status, event: "advance" });
    return { ...core, status: next.status, blockedBy: [] };
  }
  const counter = counterFor(core.status);
  const used = core.attempts[counter];
  const left = Math.min(limits[counter], 9) - used;
  const next = apply({ status: core.status, event: "fail", attemptsLeft: left, repeatedFailure: repeated });
  return {
    status: next.status,
    attempts: { ...core.attempts, [counter]: used + 1 },
    lastFailure: failure,
    blockedBy: next.status === "escalated" ? [failure ?? "unknown"] : core.blockedBy,
    // Escalation remembers where it happened; every other step keeps whatever was recorded.
    failedAt: next.status === "escalated" ? core.status : core.failedAt,
  };
}

/**
 * The whole retry decision, as a pure function: an item that ran out goes back to the stage that
 * escalated it, with a fresh budget and the new hint. Mirrored by Pipe.retryItem.
 */
export function retryCore(core: ItemCore, hint: string): ItemCore | null {
  if (!core.failedAt) return null;
  return {
    ...core,
    status: core.failedAt,
    attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 },
    lastFailure: null,
    blockedBy: [],
    failedAt: undefined,
    hint: hint || core.hint,
  };
}

/**
 * Two items must never own the same file: parallel work would collide and a merge would conflict for a
 * reason nobody can act on. Directories (a trailing slash) are not claims, they are hints.
 */
export function overlaps(a: string[], b: string[]): string[] {
  const right = new Set(b.filter((x) => !x.endsWith("/")));
  return a.filter((x) => !x.endsWith("/") && right.has(x));
}

/** Files a prover wrote that another item of the same run owns: they belong to that item, not to this one. */
export function foreignFiles(written: string[], items: Array<{ id: string; files: string[] }>, selfId: string): string[] {
  const others = items.filter((x) => x.id !== selfId);
  return written.filter((f) => others.some((x) => x.files.includes(f)));
}

/** Paths that more than one item claims, so the plan can be repaired instead of left to chance. */
export function sharedClaims(items: Array<{ id: string; files: string[] }>): Array<{ path: string; ids: string[] }> {
  const owners = new Map<string, string[]>();
  for (const item of items) {
    for (const file of item.files) {
      if (file.endsWith("/")) continue;
      owners.set(file, [...(owners.get(file) ?? []), item.id]);
    }
  }
  return [...owners.entries()].filter(([, ids]) => ids.length > 1).map(([path, ids]) => ({ path, ids }));
}

export interface Claim {
  id: string;
  files: string[];
}

/** Keeps a shared path on its first owner in plan order. Pure, and mirrored by Pipe.repairClaims. */
export function repairClaims<T extends Claim>(items: T[]): { items: T[]; notes: Array<{ path: string; keeper: string }> } {
  const shared = sharedClaims(items);
  const dropped = new Set(shared.map((s) => s.path));
  const firstOwner = new Map(shared.map((s) => [s.path, s.ids[0]!]));
  return {
    items: items.map((item) => ({
      ...item,
      files: item.files.filter((f) => !dropped.has(f) || firstOwner.get(f) === item.id),
    })),
    notes: shared.map((s) => ({ path: s.path, keeper: s.ids[0]! })),
  };
}

export function makeItem(id: string, title: string, files: string[]): Item {
  return { id, title, files, status: "new", attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 }, digests: {}, gates: {}, lastFailure: null, transportRetries: 0, lastReply: null, blockedBy: [], assumptions: [] };
}

export function openQuestions(state: RunState) {
  return state.questions.filter((q) => q.answer === null);
}

export function findItem(state: RunState, id: string): Item | undefined {
  return state.items.find((i) => i.id === id);
}

/** Next item that can progress: not finished, not parked on an open question. */
export function nextReadyItem(state: RunState): Item | undefined {
  const parked = new Set(openQuestions(state).map((q) => q.item).filter((x): x is string => typeof x === "string"));
  return state.items.find((i) => !["done", "escalated", "blocked", "cancelled"].includes(i.status) && !parked.has(i.id));
}

export function allDone(state: RunState): boolean {
  return state.items.length > 0 && state.items.every((i) => i.status === "done");
}

/** 64-bit FNV-1a, hex. Guest-safe: detects change, not a security boundary. */
export function digest(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return "fnv:" + h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

export interface RetryResult {
  ok: boolean;
  error?: string;
  stage?: Status;
}

/**
 * Sends an item that ran out of attempts back to the stage that escalated it, with a fresh budget.
 * The hint stays on the item and reaches the agents through the prompt; nothing else is touched.
 */
export function retryItem(state: RunState, id: string, hint: string): RetryResult {
  const item = state.items.find((i) => i.id === id);
  if (!item) return { ok: false, error: "no item " + id };
  if (!item.failedAt) return { ok: false, error: "item " + id + " did not run out of attempts" };
  const next = retryCore(item, hint);
  if (!next) return { ok: false, error: "item " + id + " did not run out of attempts" };
  const stage = next.status;
  Object.assign(item, next);
  item.gates = {};
  return { ok: true, stage };
}

export function answerQuestion(state: RunState, id: string, value: string): boolean {
  const q = state.questions.find((x) => x.id === id && x.answer === null);
  if (!q) return false;
  q.answer = value;
  // An answered question no longer blocks its item: leaving it there made a finished run look parked,
  // and the eval harness read that stale marker as "settled" while the pipeline kept working.
  const open = new Set(state.questions.filter((x) => x.answer === null).map((x) => x.id));
  for (const item of state.items) item.blockedBy = item.blockedBy.filter((qid) => open.has(qid));
  return true;
}

/** Mathlib and Physlib own their style: a formatter that disagrees with their linter is churn. */
export function foreignStyleOf(...texts: string[]): boolean {
  return texts.some((t) => /mathlib|physlib/i.test(t));
}

/** A report item's numbers, as the gate and the writer read them: a flat map, or null when the file
 *  is absent or not one. */
export function reportNumbers(text: string): Record<string, number> | null {
  if (text.trim() === "") return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const map = raw as Record<string, unknown>;
    return Object.values(map).every((v) => typeof v === "number" && Number.isFinite(v)) ? (map as Record<string, number>) : null;
  } catch {
    return null;
  }
}

/** The keys a section quotes through \num{key}; a commented-out citation is not one. */
export function citedKeys(tex: string): string[] {
  const live = tex.split(String.fromCharCode(10)).map((line) => line.replace(/(^|[^\\])%.*$/, "$1")).join(String.fromCharCode(10));
  const keys: string[] = [];
  for (const match of live.matchAll(/\\num\{([^}]*)\}/g)) keys.push((match[1] ?? "").trim());
  return [...new Set(keys)];
}

/** Where a report item keeps the evidence both halves of its profile read. */
export const reportWork = (id: string) => "work/" + id;

export interface SpecLayout {
  spec: string[];
  probe: string | null;
  anchors: string | null;
  proof: string[];
}

const isSpec = (f: string) => f.startsWith("Spec/") || f.includes("/Spec/");

/** Paths decide what the gates check: a lying agent cannot change the set of gated files. */
export function layout(files: string[]): SpecLayout {
  const spec: string[] = [];
  const proof: string[] = [];
  let probe: string | null = null;
  let anchors: string | null = null;
  for (const f of files.filter((x) => x.endsWith(".lean"))) {
    if (f.endsWith(".Probe.lean")) probe = f;
    else if (f.endsWith("Anchors.lean")) anchors = f;
    else if (isSpec(f)) spec.push(f);
    // Check files print axioms; the pipeline addresses them by name and they are not proof modules.
    else if (/(^|\/)Check[^/]*\.lean$/.test(f)) continue;
    else proof.push(f);
  }
  return { spec: spec.sort(), probe, anchors, proof: proof.sort() };
}

/**
 * Parse `git status --porcelain -uall` into changed paths.
 * shortcut: rename lines ("old -> new") are read as the whole text; add parsing when renames matter.
 */
export function parseStatus(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split(String.fromCharCode(10))) {
    const path = line.slice(3).trim().replace(/^"|"$/g, "");
    if (!path || path.endsWith("/")) continue;
    out.push(path);
  }
  return out.sort();
}

/**
 * Paths git reports as changed in place. The spec stage may only add files: rewriting a tracked file
 * means the agent is editing somebody else's artifact, which is how a run silently breaks an earlier one.
 */
export function modified(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split(String.fromCharCode(10))) {
    const code = line.slice(0, 2);
    const path = line.slice(3).trim();
    if (!path || path.endsWith("/")) continue;
    if (code.includes("M") || code.includes("D") || code.includes("R")) out.push(path);
  }
  return out;
}

/**
 * Items that may advance in one tick: plan order, merge alone, parked items never, cap four.
 * Pure and mirrored by Pipe.batch, so more than one item may advance at the same time safely.
 */
export function readyBatch<T extends { id: string; status: string }>(items: T[], parked: string[], limit: number): T[] {
  const skip = new Set(parked);
  const ready = items.filter((i) => !isTerminal(i.status as Status) && !skip.has(i.id));
  const exclusive = ready.find((i) => i.status === "merge" || i.status === "postMerge");
  if (exclusive) return [exclusive];
  return ready.slice(0, Math.max(1, Math.min(limit, 4)));
}

/** What the pipeline will do next, in the human's words. Deterministic: no model, no guessing. */
/**
 * Repo-relative path, or null when the agent named something outside the worktree. A model that
 * answers with an absolute path would otherwise make every later read empty and the globs invalid.
 */
export function relativePath(worktree: string, file: string): string | null {
  const clean = file.trim().replace(/^\.\//, "");
  const root = worktree.endsWith("/") ? worktree : worktree + "/";
  if (clean.startsWith(root)) return clean.slice(root.length);
  if (clean.startsWith("/") || /^[A-Za-z]:[\\/]/.test(clean)) return null;
  return clean;
}

/** A model call that never produced an answer: the network, not the model, said no. */
export function transportError(error: string): boolean {
  return /timed out|timeout|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|connect timeout/i.test(error);
}

export function nextPlan(state: RunState): string {
  const action: Record<string, string> = {
    spec: "write the spec",
    specReview: "review the spec",
    proof: "prove",
    antiTamper: "run the anti-tamper gates",
    codeReview: "review the code",
    merge: "merge into " + state.baseRef,
    postMerge: "run the post-merge gates",
    escalated: "waiting for \"/pipe retry <id>\"",
    waiting_human: "waiting for an answer",
  };
  const open = state.items.filter((i) => i.status !== "done");
  if (open.length === 0) return "nothing left, the run is done";
  return open.map((i) => i.id + ": " + (action[i.status] ?? i.status)).join("; ");
}

export function reportLine(state: RunState, item: Item | null, note: string): string {
  const head = item ? item.id + " " + item.status : state.run;
  return head + " · " + note;
}
