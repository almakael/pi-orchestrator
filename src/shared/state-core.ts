// Pure state helpers: no fs, no crypto — the program (guest) uses these too.
import type { Item, RunState } from "./types.js";

export function makeItem(id: string, title: string, files: string[]): Item {
  return { id, title, files, status: "new", attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 }, digests: {}, gates: {}, lastFailure: null, blockedBy: [], assumptions: [] };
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

export function answerQuestion(state: RunState, id: string, value: string): boolean {
  const q = state.questions.find((x) => x.id === id && x.answer === null);
  if (!q) return false;
  q.answer = value;
  return true;
}

export function reportLine(state: RunState, item: Item | null, note: string): string {
  const head = item ? item.id + " " + item.status : state.run;
  return head + " · " + note;
}
