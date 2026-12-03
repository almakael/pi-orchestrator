// Node-side state IO: used by the extension and the tests, never bundled into the guest program.
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Profile, RunState } from "../shared/types.js";

export function sha256(text: string): string {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

export async function sha256File(file: string): Promise<string> {
  return sha256(await readFile(file, "utf8"));
}

export async function digestOf(repo: string, files: string[]): Promise<string> {
  const parts: string[] = [];
  for (const rel of [...files].sort()) {
    const abs = path.join(repo, rel);
    const exists = await stat(abs).then(() => true, () => false);
    parts.push(rel + " " + (exists ? await sha256File(abs) : "missing"));
  }
  return sha256(parts.join("\n"));
}

export function runsRoot(repo: string): string {
  return path.join(repo, ".pi", "pipe", "runs");
}

export function worktreePath(repo: string, run: string): string {
  return path.join(repo, ".pi", "pipe", "work", run);
}

export async function createRun(args: { repo: string; requirement: string; profile: Profile; baseRef: string; now?: number }) {
  const now = args.now ?? Date.now();
  const run = "r-" + now.toString(36);
  const runDir = path.join(runsRoot(args.repo), run);
  await mkdir(path.join(runDir, "logs"), { recursive: true });
  const state: RunState = {
    version: 1,
    run,
    profile: args.profile,
    requirement: args.requirement,
    repo: args.repo,
    baseRef: args.baseRef,
    branch: "pipe/" + run,
    ticks: 0,
    startedAt: now,
    updatedAt: now,
    status: "active",
    items: [],
    merge: { mergedInto: null, postMerge: null },
    questions: [],
  };
  await saveState(runDir, state);
  return { runDir, state };
}

export async function loadState(runDir: string): Promise<RunState> {
  const parsed = JSON.parse(await readFile(path.join(runDir, "state.json"), "utf8")) as RunState;
  if (parsed.version !== 1 || !Array.isArray(parsed.items)) throw new Error("state.json: unsupported shape at " + runDir);
  return parsed;
}

export async function saveState(runDir: string, state: RunState): Promise<void> {
  const file = path.join(runDir, "state.json");
  await writeFile(file + ".tmp", JSON.stringify(state, null, 2) + "\n", "utf8");
  await rename(file + ".tmp", file);
}

export async function appendEvent(runDir: string, event: Record<string, unknown>): Promise<void> {
  await appendFile(path.join(runDir, "events.ndjson"), JSON.stringify({ at: Date.now(), ...event }) + "\n", "utf8");
}
