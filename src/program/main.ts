import { parseConfig, type Config } from "../shared/config.js";
import { judgeProbe, judgeShell, shellGates, tail, type GateVars, type ShellGate } from "../shared/gates.js";
import { checkAxioms, checkProbes, extractTheorems, findAxioms, findSorry, theoremNames } from "../shared/leanstmt.js";
import { scanProof } from "../shared/tamper.js";
import { apply } from "../shared/transitions.js";
import { allDone, answerQuestion, digest, layout, modified, openQuestions, overlaps, parseStatus, readyBatch, repairClaims, reportLine, retryItem, stepItem } from "../shared/state-core.js";
import { specImports, withSpecGlobs } from "../shared/lakefile.js";
import type { GateResult, Item, RunState, Stage, TickOutput } from "../shared/types.js";
import {
  START, SLACK_MS, makeItem, q, sh, readText, writeText, slug, worktree, branchOf, loadConfig, loadState, saveState, event, ensureWorktree, runGate, gateVars, stageGates, hardRed, record, move, selftest, absorbQuestions, assumed, question, commit, changed, rewritten, wireSpec, prompt, promptBody, SPEC_VERDICTS, specVerdict, changeVerdict, nextPlan, setLimits } from "./runtime.js";
import { runAgent } from "./runtime.js";
import { stageSpec, stageSpecReview } from "./stages/spec.js";
import { stageProof, stageAntiTamper } from "./stages/proof.js";
import { stageCodeReview, stageMerge, stagePostMerge } from "./stages/merge.js";
async function plan(state: RunState, cfg: Config, home: string): Promise<TickOutput> {
  const tpl = await prompt(home, "plan");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, repo: state.repo }),
    name: "plan",
    model: cfg.model.spec,
    tools: ["read", "grep", "find", "ls"],
    cwd: state.repo,
    readOnly: true,
    timeoutMs: Math.min(cfg.agentTimeoutMs, 240_000),
    schema: {
      type: "object",
      required: ["items"],
      additionalProperties: false,
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            required: ["id", "title", "files"],
            // Extra fields are ignored: losing a whole run over a stray key is worse than ignoring it.
            additionalProperties: true,
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              files: { type: "array", items: { type: "string" } },
            },
          },
        },
        questions: { type: "array", items: { type: "string" } },
        assumptions: { type: "array", items: { type: "string" } },
        contradiction: { type: "array", maxItems: 2, items: { type: "string" } },
      },
    },
  });
  const value = result.value as { items: Array<{ id: string; title: string; files: string[] }>; questions?: string[]; assumptions?: string[]; contradiction?: string[] } | undefined;
  if (result.status !== "completed" || !value?.items?.length) {
    // A rejected plan is retried while the run is young; a plan that keeps failing is a real dead end.
    if (state.ticks < 3) {
      return { status: "progress", report: reportLine(state, null, "plan rejected, trying again: " + String(result.error ?? "no items").slice(0, 200)), questions: [], nextTick: true };
    }
    state.status = "failed";
    return { status: "failed", report: "plan failed: " + (result.error ?? "no items"), questions: [], nextTick: false };
  }
  // A TypeScript item that owns only test files can never be proven alone: its prover must write the
  // implementation, which belongs to another item. Reject the plan instead of discovering it at merge.
  if (cfg.profile === "ts-code" && value.items.length > 1) {
    const isTest = (f: string) => /(^|\/)(test|tests|__tests__)\//.test(f) || /\.test\.[cm]?[jt]sx?$/.test(f);
    const onlyTests = value.items.filter((x) => x.files.length > 0 && x.files.every(isTest));
    if (onlyTests.length > 0) {
      if (state.ticks < 3) {
        return { status: "progress", report: reportLine(state, null, "plan rejected: " + onlyTests.map((x) => x.id).join(", ") + " own only test files; code and tests are one item"), questions: [], nextTick: true };
      }
      return { status: "failed", report: "plan keeps splitting code from tests: " + onlyTests.map((x) => x.id).join(", "), questions: [], nextTick: false };
    }
  }
  const seen = new Set<string>();
  for (const raw of value.items) {
    const id = raw.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "t" + (state.items.length + 1);
    if (seen.has(id)) continue;
    seen.add(id);
    state.items.push({ ...makeItem(id, raw.title, raw.files), status: "spec" });
  }
  const first = state.items[0]!;
  first.assumptions = value.assumptions ?? [];
  // A shared claim is repaired here, not at merge time: the first item in plan order keeps the file.
  // The loser gets a visible red gate, so "this item lost a file" is never silent.
  const before = new Map(state.items.map((x) => [x.id, x.files]));
  const repaired = repairClaims(state.items);
  for (const it of repaired.items) {
    const item = state.items.find((x) => x.id === it.id)!;
    const lost = (before.get(it.id) ?? []).filter((f) => !it.files.includes(f));
    item.files = it.files;
    if (lost.length > 0) {
      item.gates["claims_shared"] = { name: "claims_shared", risk: "hard", verdict: "red", detail: lost.join(", ") };
    }
  }
  for (const note of repaired.notes) first.assumptions.push("shared claim kept by " + note.keeper + ": " + note.path);
  // A requirement that cannot be satisfied must not be merged as a guess. The plan agent quotes the
  // two clauses that cannot both hold, and both quotes have to appear in the requirement itself: an
  // invented contradiction then cannot park a real task, which is what a free-form judgment did before.
  const quotes = (value.contradiction ?? []).map((s) => s.trim()).filter((s) => s.length >= 8);
  const contradictory =
    quotes.length === 2 && quotes[0] !== quotes[1] && quotes.every((s) => state.requirement.includes(s));
  if (contradictory) {
    await question(state, first, "The requirement contradicts itself: \"" + quotes[0] + "\" and \"" + quotes[1] + "\". Which reading is correct?", null);
  }
  const blocked = contradictory || (await absorbQuestions(state, first, cfg, value.questions ?? []));
  await event(input.runDir, { kind: "plan", items: state.items.length, assumptions: first.assumptions });
  return {
    status: blocked ? "waiting_human" : "progress",
    report: reportLine(state, first, "planned " + state.items.length + " item(s)" + assumed(first)),
    questions: openQuestions(state),
    nextTick: !blocked,
  };
}

async function tick(state: RunState, cfg: Config, home: string): Promise<TickOutput> {
  if (state.items.length === 0) return plan(state, cfg, home);
  const parked = openQuestions(state).map((q) => q.item).filter((x): x is string => typeof x === "string");
  const batch = readyBatch(state.items, parked, cfg.concurrency);
  if (batch.length === 0) {
    if (allDone(state)) {
      state.status = "done";
      return { status: "done", report: reportLine(state, null, "all items done"), questions: [], nextTick: false };
    }
    return { status: "waiting_human", report: reportLine(state, null, "every item is parked or escalated"), questions: openQuestions(state), nextTick: false };
  }
  if (Date.now() - START > cfg.tickBudgetMs - SLACK_MS) {
    return { status: "progress", report: reportLine(state, batch[0]!, "tick budget spent, continuing next tick"), questions: [], nextTick: true };
  }

  // git worktree add writes one shared admin directory, so the checkouts are created one at a time.
  for (const it of batch) {
    const ready = await ensureWorktree(state, it);
    if (!ready.ok) {
      await question(state, it, "worktree could not be created: " + ready.detail, "retry");
      return { status: "waiting_human", report: reportLine(state, it, "worktree failed"), questions: openQuestions(state), nextTick: false };
    }
  }
  if (batch.length === 1) return runStage(state, cfg, home, batch[0]!);

  // Each item works on its own clone, so no await can interleave two mutations of the same state.
  const results = await Promise.all(
    batch.map(async (it) => {
      const clone = cloneState(state);
      const out = await runStage(clone, cfg, home, clone.items.find((x) => x.id === it.id)!);
      return { item: clone.items.find((x) => x.id === it.id)!, questions: clone.questions, out };
    }),
  );
  // Patches land in plan order, not in completion order: the same plan always produces the same run.
  for (const r of results) {
    Object.assign(state.items.find((x) => x.id === r.item.id)!, r.item);
    for (const q of r.questions) if (!state.questions.some((x) => x.id === q.id)) state.questions.push(q);
  }
  return {
    status: results.some((r) => r.out.status === "failed") ? "failed" : "progress",
    report: results.map((r) => r.out.report).join(" · "),
    questions: openQuestions(state),
    nextTick: results.some((r) => r.out.nextTick),
  };
}

function cloneState(state: RunState): RunState {
  return JSON.parse(JSON.stringify(state)) as RunState;
}

/** One stage for one item. Mutates only the state and the item it is given, which is what makes batching safe. */
async function runStage(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const stage = item.status as Stage;
  if (stage === "spec") return stageSpec(state, cfg, home, item);
  if (stage === "specReview") return stageSpecReview(state, cfg, home, item);
  if (stage === "proof") return stageProof(state, cfg, home, item);
  if (stage === "antiTamper") return stageAntiTamper(state, cfg, home, item);
  if (stage === "codeReview") return stageCodeReview(state, cfg, home, item);
  if (stage === "merge") return stageMerge(state, cfg, home, item);
  if (stage === "postMerge") return stagePostMerge(state, cfg, home, item);

  state.status = "failed";
  return { status: "failed", report: reportLine(state, item, "unknown stage " + String(stage)), questions: [], nextTick: false };
}

export async function main(): Promise<TickOutput> {
  const state = await loadState(input.runDir);
  const cfg = await loadConfig(state.repo);
  setLimits(cfg.attempts);
  // The run profile is authoritative: a run created with --profile must not fall back to the
  // project default just because the project ships no .pi/pipe/config.json.
  cfg.profile = state.profile;
  if (input.action === "answer" && input.answer) answerQuestion(state, input.answer.id, input.answer.value);
  if (input.action === "retry") {
    const id = input.retry?.item ?? state.items.find((i) => i.failedAt)?.id ?? "";
    const res = retryItem(state, id, input.retry?.hint ?? "");
    // A refusal is not a run failure: the run keeps the state it had, and the human reads why.
    // A run with live items keeps ticking, otherwise a wrong retry id parks the whole run.
    if (!res.ok) {
      const live = state.items.some((i) => i.status !== "done" && i.status !== "escalated");
      return { status: "progress", report: "retry: " + res.error, questions: openQuestions(state), nextTick: live };
    }
  }
  if (input.action === "selftest") {
    const log = await selftest(state, cfg);
    const failed = log.some((l) => l.includes("NO") || l.includes("RED ("));
    return { status: failed ? "failed" : "done", report: "selftest: " + log.join(" | "), questions: [], nextTick: false };
  }

  if (Date.now() - state.startedAt > cfg.deadlineHours * 3600_000) {
    state.status = "failed";
    await saveState(input.runDir, state);
    return { status: "failed", report: state.run + " \u00b7 deadline " + cfg.deadlineHours + "h exceeded", questions: [], nextTick: false };
  }
  if (state.ticks >= cfg.maxTicks) {
    state.status = "failed";
    await saveState(input.runDir, state);
    return { status: "failed", report: state.run + " \u00b7 " + cfg.maxTicks + " ticks spent", questions: [], nextTick: false };
  }

  state.ticks += 1;
  state.status = "active";
  const out = await tick(state, cfg, input.home).catch(async (error: unknown) => {
    state.status = "failed";
    return { status: "failed" as const, report: state.run + " \u00b7 tick crashed: " + String(error).slice(0, 300), questions: [], nextTick: false };
  });
  // Every report carries the next step: a human reading one line knows what the pipeline will do.
  out.report = out.report + " · next: " + nextPlan(state);
  if (out.status === "failed") state.status = "failed";
  else if (out.status === "done") state.status = "done";
  else if (out.status === "waiting_human") state.status = "waiting";
  await saveState(input.runDir, state);
  await event(input.runDir, { kind: "tick", ticks: state.ticks, status: out.status, report: out.report });
  return out;
}
