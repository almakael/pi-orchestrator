// Thin control surface: commands, the tick chain, and one line per stage. No pipeline logic here.
import { appendFileSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FABRIC_DECISION_REQUEST_EVENT,
  FABRIC_PROGRAM_RUN_EVENT,
  type FabricDecisionResultV1,
  type FabricProgramRunReplyV1,
} from "pi-fabric/protocol";
import { createRun, loadState, runsRoot, saveState } from "../node/state-io.js";
import { DEFAULT_CONFIG, stallNote, stale } from "../shared/config.js";

/** The project's own budget wins: a slow project must not look dead at the default pace. */
function tickBudget(repo: string): number {
  try {
    const raw = JSON.parse(readFileSync(path.join(repo, ".pi/pipe/config.json"), "utf8")) as { tickBudgetMs?: number };
    return Number(raw.tickBudgetMs) || DEFAULT_CONFIG.tickBudgetMs;
  } catch {
    return DEFAULT_CONFIG.tickBudgetMs;
  }
}
import type { Profile, Question, TickOutput } from "../shared/types.js";

const HOME = fileURLToPath(new URL("../../", import.meta.url));
const CODE = readFileSync(new URL("../program/pipeline.ts.txt", import.meta.url), "utf8");

interface Ctx {
  cwd: string;
  ui: { notify(text: string, level?: "info" | "warn" | "error"): void };
}

/** A headless `pi -p "/pipe ..."` has no UI to notify, so the same line also goes to stdout. */
function say(ctx: Ctx, text: string, level: "info" | "warn" | "error"): void {
  ctx.ui.notify(text, level);
  if (!process.stdout.isTTY) console.log(text);
}

interface PiApi {
  events: { emit(name: string, payload: unknown): unknown };
  registerCommand(name: string, options: { description: string; handler: (args: string, ctx: Ctx) => void | Promise<void> }): void;
}

interface Chain {
  stopped: boolean;
}

const chains = new Map<string, Chain>();

/** Project config is optional; a missing or broken file never blocks a run. */
function projectProfile(repo: string): Profile {
  try {
    const raw = JSON.parse(readFileSync(path.join(repo, ".pi", "pipe", "config.json"), "utf8")) as { profile?: string };
    return raw.profile && ["lean-proof", "lean-research", "ts-code", "equivalence"].includes(raw.profile) ? (raw.profile as Profile) : "lean-proof";
  } catch {
    return "lean-proof";
  }
}

function projectBaseRef(repo: string): string {
  try {
    const raw = JSON.parse(readFileSync(path.join(repo, ".pi", "pipe", "config.json"), "utf8")) as { baseRef?: string };
    return typeof raw.baseRef === "string" && raw.baseRef ? raw.baseRef : "main";
  } catch {
    return "main";
  }
}

let API: PiApi;

type Retry = { item?: string; hint?: string };

function fire(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }, retry?: Retry): Promise<TickOutput | null> {
  const log = (line: string) => {
    try {
      appendFileSync(path.join(runDir, "report.log"), "fire " + line + "\n");
    } catch {
      // logging never breaks a run
    }
  };
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: TickOutput | null, why: string) => {
      if (settled) return;
      settled = true;
      log(why);
      resolve(value);
    };
    // A tick may spend minutes inside an agent call; the executor deadline (15 min) is the real bound.
    const timer = setTimeout(() => done(null, "no reply for " + action + " after 15m"), 15 * 60_000);
    const finish = (value: TickOutput | null, why: string) => {
      clearTimeout(timer);
      done(value, why);
    };
    log("emit " + action);
    try {
      API.events.emit(FABRIC_PROGRAM_RUN_EVENT, {
        code: CODE,
        input: { home: HOME, runDir, action, ...(answer ? { answer } : {}), ...(retry ? { retry } : {}) },
        reply: (result: FabricProgramRunReplyV1) => {
          if (!result.ok) {
            say(ctx, "pipe: " + result.error, "error");
            finish(null, "reply error: " + result.error);
            return;
          }
          finish(result.value as TickOutput, "reply ok");
        },
      });
    } catch (error) {
      finish(null, "emit threw: " + String(error));
    }
  });
}
async function latestRun(repo: string): Promise<string | null> {
  const root = runsRoot(repo);
  const names = await readdir(root).catch(() => [] as string[]);
  const runs = names.filter((n) => n.startsWith("r-")).sort();
  return runs.length > 0 ? path.join(root, runs[runs.length - 1]!) : null;
}

/** Open decisions by run and question: aborting one cancels the decision instead of leaving it to expire. */
const pendingDecisions = new Map<string, AbortController>();

function raiseQuestions(ctx: Ctx, runDir: string, questions: Question[]): void {
  for (const q of questions) {
    const key = runDir + "|" + q.id;
    if (pendingDecisions.has(key)) continue; // the same question across ticks is asked once
    const controller = new AbortController();
    pendingDecisions.set(key, controller);
    API.events.emit(FABRIC_DECISION_REQUEST_EVENT, {
      version: 1,
      context: ctx,
      source: "pi-orchestrator",
      signal: controller.signal,
      question: { title: "pipe " + q.id + ": " + q.text.slice(0, 120), body: q.text, input: "text" },
      claim: () => true,
      respond: (result: FabricDecisionResultV1) => {
        pendingDecisions.delete(key);
        if (!result.ok) {
          say(ctx, "pipe " + q.id + ": " + result.error, "warn");
          return;
        }
        if (result.status !== "answered") {
          say(ctx, "pipe " + q.id + " " + result.status, "warn");
          return;
        }
        const value = result.answer.text ?? result.answer.optionId ?? "";
        void chain(ctx, runDir, "answer", { id: q.id, value });
      },
    });
  }
}

/** One chain per run: ticks are separate host runs, so a crash loses at most one tick. */
async function chain(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }, retry?: Retry): Promise<void> {
  const existing = chains.get(runDir);
  if (existing && !existing.stopped && action !== "answer" && action !== "retry") {
    say(ctx, "pipe: " + path.basename(runDir) + " is already running", "warn");
    return;
  }
  const run: Chain = { stopped: false };
  chains.set(runDir, run);
  for (let guard = 0; guard < 200; guard++) {
    if (run.stopped) return;
    const out = await fire(ctx, runDir, action, answer, retry);
    action = "tick";
    answer = undefined;
    retry = undefined;
    if (!out) return;
    say(ctx, out.report, out.status === "failed" ? "error" : "info");
    try {
      appendFileSync(path.join(runDir, "report.log"), out.status + " " + out.report + "\n");
    } catch {
      // a missing run dir is reported by the next tick, not here
    }
    if (out.status === "waiting_human") {
      raiseQuestions(ctx, runDir, out.questions);
      return;
    }
    if (!out.nextTick) return;
  }
  say(ctx, "pipe: chain limit reached, use /pipe resume", "warn");
}

async function start(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }, wait = false, retry?: Retry): Promise<void> {
  chains.forEach((c) => (c.stopped = false));
  const running = chain(ctx, runDir, action, answer, retry).finally(() => chains.delete(runDir));
  if (wait) await running;
  else void running;
}

export default function (pi: PiApi) {
  API = pi;
  pi.registerCommand("pipe", {
    description: "Deterministic pipeline: /pipe new <requirement> | runs | status | retry [item] [hint] | answer <id> <text> | abort | selftest",
    handler: async (args, ctx) => {
      // "/pipe --profile ts-code new ..." reads naturally but the verb has to come first. Hoist the
      // leading flags instead of printing the usage line, which said nothing about the order.
      let tokens = args.trim().split(/\s+/);
      for (let moved = 0; moved < tokens.length && tokens[0]?.startsWith("--"); moved++) {
        const take = tokens[0] === "--profile" ? 2 : 1;
        tokens = [...tokens.slice(take), ...tokens.slice(0, take)];
      }
      const [sub = "status", ...rest] = tokens;
      const repo = ctx.cwd;
      if (sub === "new") {
        const words = [...rest];
        let profile: Profile = "lean-proof";
        let wait = false;
        const waitAt = words.indexOf("--wait");
        if (waitAt >= 0) {
          wait = true;
          words.splice(waitAt, 1);
        }
        const flag = words.indexOf("--profile");
        if (flag >= 0) {
          const value = words[flag + 1] as Profile | undefined;
          if (!value || !["lean-proof", "lean-research", "ts-code", "equivalence"].includes(value)) {
            say(ctx, "pipe: --profile needs one of lean-proof, lean-research, ts-code, equivalence", "warn");
            return;
          }
          profile = value;
          words.splice(flag, 2);
        } else {
          profile = projectProfile(repo);
        }
        const requirement = words.join(" ").trim();
        if (!requirement) {
          say(ctx, "usage: /pipe new [--profile <p>] [--wait] <requirement text>", "warn");
          return;
        }
        const { runDir, state } = await createRun({ repo, requirement, profile, baseRef: projectBaseRef(repo) });
        say(ctx, "pipe: started " + state.run + " (" + profile + ") in " + runDir, "info");
        await start(ctx, runDir, "start", undefined, wait);
        return;
      }
      if (sub === "status") {
        const runDir = rest[0] ? path.join(runsRoot(repo), rest[0]) : await latestRun(repo);
        if (!runDir) {
          say(ctx, "pipe: no runs in this project", "warn");
          return;
        }
        const state = await loadState(runDir);
        const items = state.items.map((i) => i.id + ":" + i.status).join(" ") || "(planned yet?)";
        const dead = stale(state, tickBudget(repo));
        const note = dead ? " · " + stallNote(state, Date.now()) + ", resume or cancel it" : "";
        say(ctx, state.run + " [" + state.status + "] ticks=" + state.ticks + " · " + items + note, dead ? "warn" : "info");
        return;
      }
      if (sub === "runs") {
        // Every run in the project, newest last: a swarm is several runs at once, not just the latest.
        const root = runsRoot(repo);
        const dirs = (await readdir(root).catch(() => [] as string[])).sort();
        const rows: string[] = [];
        for (const name of dirs) {
          const state = await loadState(path.join(root, name)).catch(() => null);
          if (!state) continue;
          const live = state.items.filter((i) => !["done", "escalated", "blocked", "cancelled"].includes(i.status));
          const note = " · " + stallNote(state, Date.now());
          rows.push(state.run + " [" + state.status + "] ticks=" + state.ticks + note + " · " + (live.map((i) => i.id + ":" + i.status).join(" ") || "-"));
        }
        say(ctx, rows.join("\n") || "pipe: no runs in this project", rows.length > 0 ? "info" : "warn");
        return;
      }
      if (sub === "retry") {
        const runDir = await latestRun(repo);
        if (!runDir) {
          say(ctx, "pipe: no runs in this project", "warn");
          return;
        }
        // No item id: the first item that ran out of attempts, which is the usual case.
        const [item, ...hint] = rest;
        void start(ctx, runDir, "retry", undefined, false, { item, hint: hint.join(" ") });
        return;
      }
      if (sub === "resume") {
        const runDir = rest[0] ? path.join(runsRoot(repo), rest[0]) : await latestRun(repo);
        if (!runDir) {
          say(ctx, "pipe: no runs in this project", "warn");
          return;
        }
        void start(ctx, runDir, "resume");
        return;
      }
      if (sub === "answer") {
        const [id, ...value] = rest;
        const runDir = await latestRun(repo);
        if (!id || !runDir) {
          say(ctx, "usage: /pipe answer <question-id> <text>", "warn");
          return;
        }
        void start(ctx, runDir, "answer", { id, value: value.join(" ") });
        return;
      }
      if (sub === "selftest") {
        const runDir = await latestRun(repo);
        if (!runDir) {
          say(ctx, "pipe: create a run first", "warn");
          return;
        }
        const out = await fire(ctx, runDir, "selftest");
        say(ctx, out ? out.report : "pipe: selftest failed", out ? "info" : "error");
        return;
      }
      if (sub === "abort") {
        chains.forEach((c) => (c.stopped = true));
        const runDir = await latestRun(repo);
        if (!runDir) {
          say(ctx, "pipe: no runs in this project", "warn");
          return;
        }
        const state = await loadState(runDir);
        state.status = "cancelled";
        await saveState(runDir, state);
        // Aborting the signal cancels the stored decision, so a cancelled run leaves nothing to answer.
        for (const [key, controller] of pendingDecisions) {
          if (!key.startsWith(runDir + "|")) continue;
          controller.abort();
          pendingDecisions.delete(key);
        }
        say(ctx, "pipe: " + state.run + " cancelled", "warn");
        return;
      }
      say(ctx, "pipe: new | runs | status | retry | resume | answer | abort | selftest", "info");
    },
  });
}
