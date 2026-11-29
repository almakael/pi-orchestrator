// Thin control surface: commands, the tick chain, and one line per stage. No pipeline logic here.
import { readFileSync } from "node:fs";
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
import type { Question, TickOutput } from "../shared/types.js";

const HOME = fileURLToPath(new URL("../../", import.meta.url));
const CODE = readFileSync(new URL("../program/pipeline.ts.txt", import.meta.url), "utf8");

interface Ctx {
  cwd: string;
  ui: { notify(text: string, level?: "info" | "warn" | "error"): void };
}

interface PiApi {
  events: { emit(name: string, payload: unknown): unknown };
  registerCommand(name: string, options: { description: string; handler: (args: string, ctx: Ctx) => void | Promise<void> }): void;
}

interface Chain {
  stopped: boolean;
}

const chains = new Map<string, Chain>();

let API: PiApi;

function fire(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }): Promise<TickOutput | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: TickOutput | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    API.events.emit(FABRIC_PROGRAM_RUN_EVENT, {
      code: CODE,
      input: answer ? { home: HOME, runDir, action, answer } : { home: HOME, runDir, action },
      reply: (result: FabricProgramRunReplyV1) => {
        if (!result.ok) {
          ctx.ui.notify("pipe: " + result.error, "error");
          done(null);
          return;
        }
        done(result.value as TickOutput);
      },
    });
  });
}

async function latestRun(repo: string): Promise<string | null> {
  const root = runsRoot(repo);
  const names = await readdir(root).catch(() => [] as string[]);
  const runs = names.filter((n) => n.startsWith("r-")).sort();
  return runs.length > 0 ? path.join(root, runs[runs.length - 1]!) : null;
}

function raiseQuestions(ctx: Ctx, runDir: string, questions: Question[]): void {
  for (const q of questions) {
    API.events.emit(FABRIC_DECISION_REQUEST_EVENT, {
      version: 1,
      context: ctx,
      source: "pi-orchestrator",
      question: { title: "pipe " + q.id + ": " + q.text.slice(0, 120), body: q.text, input: "text" },
      claim: () => true,
      respond: (result: FabricDecisionResultV1) => {
        if (!result.ok) {
          ctx.ui.notify("pipe " + q.id + ": " + result.error, "warn");
          return;
        }
        if (result.status !== "answered") {
          ctx.ui.notify("pipe " + q.id + " " + result.status, "warn");
          return;
        }
        const value = result.answer.text ?? result.answer.optionId ?? "";
        void chain(ctx, runDir, "answer", { id: q.id, value });
      },
    });
  }
}

/** One chain per run: ticks are separate host runs, so a crash loses at most one tick. */
async function chain(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }): Promise<void> {
  const existing = chains.get(runDir);
  if (existing && !existing.stopped && action !== "answer") {
    ctx.ui.notify("pipe: " + path.basename(runDir) + " is already running", "warn");
    return;
  }
  const run: Chain = { stopped: false };
  chains.set(runDir, run);
  for (let guard = 0; guard < 200; guard++) {
    if (run.stopped) return;
    const out = await fire(ctx, runDir, action, answer);
    action = "tick";
    answer = undefined;
    if (!out) return;
    ctx.ui.notify(out.report, out.status === "failed" ? "error" : "info");
    if (out.status === "waiting_human") {
      raiseQuestions(ctx, runDir, out.questions);
      return;
    }
    if (!out.nextTick) return;
  }
  ctx.ui.notify("pipe: chain limit reached, use /pipe resume", "warn");
}

async function start(ctx: Ctx, runDir: string, action: string, answer?: { id: string; value: string }): Promise<void> {
  chains.forEach((c) => (c.stopped = false));
  void chain(ctx, runDir, action, answer).finally(() => chains.delete(runDir));
}

export default function (pi: PiApi) {
  API = pi;
  pi.registerCommand("pipe", {
    description: "Deterministic pipeline: /pipe new <requirement> | status | resume | answer <id> <text> | abort | selftest",
    handler: async (args, ctx) => {
      const [sub = "status", ...rest] = args.trim().split(/\s+/);
      const repo = ctx.cwd;
      if (sub === "new") {
        const requirement = rest.join(" ").trim();
        if (!requirement) {
          ctx.ui.notify("usage: /pipe new <requirement text>", "warn");
          return;
        }
        const { runDir, state } = await createRun({ repo, requirement, profile: "lean-proof", baseRef: "main" });
        ctx.ui.notify("pipe: started " + state.run + " in " + runDir, "info");
        void start(ctx, runDir, "start");
        return;
      }
      if (sub === "status") {
        const runDir = rest[0] ? path.join(runsRoot(repo), rest[0]) : await latestRun(repo);
        if (!runDir) {
          ctx.ui.notify("pipe: no runs in this project", "warn");
          return;
        }
        const state = await loadState(runDir);
        const items = state.items.map((i) => i.id + ":" + i.status).join(" ") || "(planned yet?)";
        ctx.ui.notify(state.run + " [" + state.status + "] ticks=" + state.ticks + " · " + items, "info");
        return;
      }
      if (sub === "resume") {
        const runDir = rest[0] ? path.join(runsRoot(repo), rest[0]) : await latestRun(repo);
        if (!runDir) {
          ctx.ui.notify("pipe: no runs in this project", "warn");
          return;
        }
        void start(ctx, runDir, "resume");
        return;
      }
      if (sub === "answer") {
        const [id, ...value] = rest;
        const runDir = await latestRun(repo);
        if (!id || !runDir) {
          ctx.ui.notify("usage: /pipe answer <question-id> <text>", "warn");
          return;
        }
        void start(ctx, runDir, "answer", { id, value: value.join(" ") });
        return;
      }
      if (sub === "selftest") {
        const runDir = await latestRun(repo);
        if (!runDir) {
          ctx.ui.notify("pipe: create a run first", "warn");
          return;
        }
        const out = await fire(ctx, runDir, "selftest");
        ctx.ui.notify(out ? out.report : "pipe: selftest failed", out ? "info" : "error");
        return;
      }
      if (sub === "abort") {
        chains.forEach((c) => (c.stopped = true));
        const runDir = await latestRun(repo);
        if (!runDir) {
          ctx.ui.notify("pipe: no runs in this project", "warn");
          return;
        }
        const state = await loadState(runDir);
        state.status = "cancelled";
        await saveState(runDir, state);
        ctx.ui.notify("pipe: " + state.run + " cancelled", "warn");
        return;
      }
      ctx.ui.notify("pipe: new | status | resume | answer | abort | selftest", "info");
    },
  });
}
