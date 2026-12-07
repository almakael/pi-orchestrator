// The pipeline tick. Deterministic control flow; models only inside the four roles.
import { parseConfig, type Config } from "../shared/config.js";
import { foreignStyleOf, transportError } from "../shared/state-core.js";
import { judgeProbe, judgeShell, shellGates, tail, type GateVars, type ShellGate } from "../shared/gates.js";
// Stages import one facade: whatever the runtime does not own itself, it re-exports.
export { allDone, answerQuestion, citedKeys, digest, foreignFiles, foreignStyleOf, layout, makeItem, modified, nextPlan, openQuestions, overlaps, parseStatus, readyBatch, relativePath, repairClaims, reportLine, reportNumbers, reportWork, retryItem, stepItem, transportError } from "../shared/state-core.js";
export { checkAxioms, checkProbes, extractTheorems, findAxioms, findSorry, paperRefs, theoremNames } from "../shared/leanstmt.js";
export { tail } from "../shared/gates.js";
export { scanProof } from "../shared/tamper.js";
import { checkAxioms, checkProbes, extractTheorems, findAxioms, findSorry, theoremNames } from "../shared/leanstmt.js";
import { scanProof } from "../shared/tamper.js";
import { apply } from "../shared/transitions.js";
import { allDone, answerQuestion, digest, layout, modified, openQuestions, overlaps, parseStatus, readyBatch, repairClaims, reportLine, retryItem, stepItem } from "../shared/state-core.js";
import { specImports, withSpecGlobs } from "../shared/lakefile.js";
import type { GateResult, Item, RunState, Stage, TickOutput } from "../shared/types.js";

export const START = Date.now();
let LIMITS: Config["attempts"] = { spec: 2, specReview: 2, proof: 3, codeReview: 2 };
export const SLACK_MS = 40_000;

export const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

export async function sh(command: string, timeoutMs = 120_000): Promise<{ exitCode: number; output: string }> {
  const raw = await pi.bash({ command, settle: true, timeoutMs }).catch(() => pi.bash({ cmd: command, settle: true, timeoutMs }));
  // The host prints this literal when a command says nothing. Left in place it is read as data: a
  // file list became "output)", because parseStatus stripped the status column off "(no output)".
  const text = String(raw.output ?? "");
  const output = text.trim() === "(no output)" ? "" : text;
  const exitCode = typeof raw.exitCode === "number" ? raw.exitCode : raw.ok ? 0 : 1;
  return { exitCode, output };
}

export async function readText(file: string): Promise<string> {
  return String(await pi.read({ path: file })).valueOf();
}

export async function writeText(file: string, text: string): Promise<void> {
  await pi.write({ path: file, text });
}

export function slug(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, "-");
}

/** One worktree and one branch per item: two items never share a checkout. */
/** A directory link the platform can really make. Windows junctions need no privilege and are
 *  instant; Git Bash's `ln -s` without the symlink right silently *copies* the tree instead, which
 *  for node_modules is thousands of files and a timeout. */
let windows: boolean | undefined;
/** `process` is not defined inside the kernel, so ask the shell once. */
async function onWindows(): Promise<boolean> {
  if (windows === undefined) {
    const out = await sh("uname -s 2>/dev/null || echo none", 15_000);
    windows = /mingw|msys|cygwin/i.test(out.output);
  }
  return windows;
}

export async function linkDir(target: string, link: string, timeoutMs = 60_000): Promise<{ exitCode: number; output: string }> {
  const winPath = (p: string) => '"' + p.replace(/\//g, "\\") + '"';
  const command = (await onWindows())
    ? "cmd //c mklink //J " + winPath(link) + " " + winPath(target) + " 2>&1"
    : "ln -sfn " + q(target) + " " + q(link);
  return sh(command, timeoutMs);
}

/** node_modules is untracked, so a fresh worktree has none: tsc and vitest are then "not found"
 *  and every gate reads as a broken change. Share the main checkout's copy, as the selftest does. */
async function shareNodeModules(state: RunState, dir: string): Promise<void> {
  if (state.profile !== "ts-code") return;
  await linkDir(state.repo + "/node_modules", dir + "/node_modules");
}

export function worktree(state: RunState, item: Item): string {
  return state.repo + "/.pi/pipe/work/" + state.run + "/" + slug(item.id);
}

export function branchOf(state: RunState, item: Item): string {
  return "pipe/" + state.run + "/" + slug(item.id);
}

export async function loadConfig(repo: string): Promise<Config> {
  const raw = await readText(repo + "/.pi/pipe/config.json").catch(() => "");
  const parsed = parseConfig(raw.trim() ? JSON.parse(raw) : {});
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

export async function loadState(runDir: string): Promise<RunState> {
  return JSON.parse(await readText(runDir + "/state.json")) as RunState;
}

/**
 * A bounded agent call. Fabric's per-run timeoutMs did not stop a child that kept working — measured:
 * a 5-second budget ran 37 seconds and still reported completed — so the deadline lives here: poll the
 * run, stop it when the deadline passes, and hand the caller an honest "timed_out".
 */
export async function runAgent(req: AgentRequest): Promise<AgentResult> {
  // The caller already states its budget per call; 10 minutes is the backstop when it does not.
  const timeoutMs = Number((req as { timeoutMs?: number }).timeoutMs ?? 0) || 600_000;
  const spawned = await agents.spawn({ ...req, timeoutMs });
  const id = String(spawned.id ?? "");
  // One bounded wait instead of polling: the old loop spawned a `sleep 3` shell every three seconds,
  // which cost a process launch per poll and up to three seconds of dead time after the agent finished.
  const settled = await agents.wait({ id, timeoutMs });
  if (settled.status === "queued" || settled.status === "running") {
    await agents.stop({ id }).catch(() => undefined);
    return { id, status: "timed_out", error: "agent stopped after " + Math.round(timeoutMs / 1000) + " s without finishing" } as AgentResult;
  }
  return settled;
}

export async function saveState(runDir: string, state: RunState): Promise<void> {
  state.updatedAt = Date.now();
  await writeText(runDir + "/state.json", JSON.stringify(state, null, 2) + "\n");
}


export async function event(runDir: string, payload: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ at: Date.now(), ...payload }) + "\n";
  await sh("cat >> " + q(runDir + "/events.ndjson") + " <<'PIPE_EOF'\n" + line + "PIPE_EOF", 15_000);
}

/**
 * A stage that died on the network is not a failed attempt: the model never answered. Retry it,
 * but only so many times, so a real outage still stops the item instead of spinning ticks.
 */
export function agentDown(state: RunState, item: Item, stage: string, error: string): { charge: boolean; error: string } {
  if (!transportError(error)) return { charge: true, error };
  item.transportRetries = (item.transportRetries ?? 0) + 1;
  return { charge: item.transportRetries > 3, error: stage + ": " + error + " (transport, try " + item.transportRetries + ")" };
}

/** One line per agent call, kept when a run misbehaves: the model's own words and what git saw. */
export async function logAgent(runDir: string, stage: string, item: Item, result: unknown, extra: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ at: Date.now(), stage, item: item.id, extra, result: String(JSON.stringify(result)).slice(0, 20_000) }) + "\n";
  await sh("mkdir -p " + q(runDir + "/logs") + " && cat >> " + q(runDir + "/logs/agents.ndjson") + " <<'PIPE_EOF'\n" + line + "PIPE_EOF", 15_000);
}

/** Both links are cheap and idempotent: a retry finds an existing worktree and still needs them,
 *  and a worktree whose .lake was materialised by an earlier run must be repaired, not trusted. */
async function shareLinks(state: RunState, dir: string): Promise<string> {
  await shareNodeModules(state, dir);
  if (!state.profile.startsWith("lean") && state.profile !== "equivalence") return "";
  // A fresh worktree would rebuild every dependency from source: Mathlib means hours. The packages
  // directory holds the already-fetched sources and their oleans, so share it with the main checkout.
  const packages = state.repo + "/.lake/packages";
  await sh("mkdir -p " + q(dir + "/.lake") + " && rm -rf " + q(dir + "/.lake/packages"), 30_000);
  const shared = await linkDir(packages, dir + "/.lake/packages", 30_000);
  return shared.exitCode === 0 ? "" : "packages not shared: " + tail(shared.output);
}

export async function ensureWorktree(state: RunState, item: Item): Promise<{ ok: boolean; detail: string }> {
  const dir = worktree(state, item);
  const probe = await sh("test -d " + q(dir) + " && echo present", 15_000);
  if (probe.output.includes("present")) {
    const trouble = await shareLinks(state, dir);
    return { ok: true, detail: trouble === "" ? "worktree present" : "worktree present, " + trouble };
  }
  const created = await sh(
    "git -C " + q(state.repo) + " worktree add -b " + q(branchOf(state, item)) + " " + q(dir) + " " + q(state.baseRef),
    120_000,
  );
  if (created.exitCode !== 0) return { ok: false, detail: tail(created.output) };
  const trouble = await shareLinks(state, dir);
  return { ok: true, detail: trouble === "" ? "worktree ready" : "worktree ready, " + trouble };
}


export async function runGate(gate: ShellGate, vars: GateVars, _cfg: Config, state: RunState, item: Item): Promise<GateResult> {
  const command = gate.command(vars);
  // Gates read the item's worktree, never the caller's cwd: the project's scripts and the Lean package
  // both live there, so one path serves every profile.
  const dir = worktree(state, item);
  const result = await sh("cd " + q(dir) + " && " + command, gate.timeoutMs);
  const verdict = gate.name === "probe_not_trivial" ? judgeProbe(result) : judgeShell(result, gate.expect ?? "pass");
  return { name: gate.name, risk: gate.risk, verdict: verdict.verdict, detail: verdict.detail };
}

export function gateVars(state: RunState, item: Item, cfg: Config): GateVars {
  const files = layout(item.files);
  return {
    repo: worktree(state, item),
    specFiles: files.spec,
    proofFiles: files.proof,
    anchors: files.anchors ?? "",
    probeFile: files.probe ?? "",
    build: cfg.commands.build,
    checkFile: cfg.commands.checkFile,
    localBuild: cfg.commands.localBuild,
    localTest: cfg.commands.localTest,
    lint: cfg.commands.lint,
    paperFiles: item.files.filter((f) => f.endsWith(".tex")).sort(),
    // The report gate ships with this package, not with the project being gated: a report repo should
    // not have to vendor a copy that then drifts from the pipeline.
    reportGate: input.home + "/scripts/report-gate.mjs",
    itemId: item.id,
    reportSeed: cfg.report.seed,
    lean: cfg.commands.lean,
    lake: cfg.commands.lake,
  };
}

/** Mathlib and Physlib bring their own style; a formatter that disagrees with their linter is churn,
 *  and it did not finish a 117-line Physlib file in 120 s. Their projects are recognised by dependency. */
export async function foreignStyle(repo: string): Promise<boolean> {
  for (const file of ["lakefile.toml", "lakefile.lean", "lake-manifest.json"]) {
    const text = await readText(repo + "/" + file).catch(() => "");
    if (/mathlib|physlib/i.test(text)) return true;
  }
  return false;
}

export async function stageGates(profile: Config["profile"], stage: "spec" | "proof" | "antiTamper" | "postMerge", vars: GateVars, cfg: Config, state: RunState, item: Item): Promise<GateResult[]> {
  const out: GateResult[] = [];
  const foreign = await foreignStyle(state.repo);
  for (const gate of shellGates(profile, stage)) {
    if (gate.name === "lint" && foreign) {
      out.push({ name: gate.name, risk: gate.risk, verdict: "skipped", detail: "Mathlib/Physlib owns its style" });
      continue;
    }
    out.push(await runGate(gate, vars, cfg, state, item));
  }
  return out;
}

export function hardRed(gates: GateResult[]): GateResult | undefined {
  return gates.find((g) => g.risk === "hard" && g.verdict === "red");
}

export function record(item: Item, gates: GateResult[]): void {
  for (const g of gates) item.gates[g.name] = g;
}

/** Advance, or fail back. Attempts are consumed here, never by a model. */
// Optional parameters without a default are counted as required by the guest typechecker: always give one.
export function move(state: RunState, item: Item, event: "advance" | "fail", failure: string | undefined = undefined): void {
  const repeated = failure !== undefined && item.lastFailure === failure;
  const next = stepItem(item, event, repeated, failure ?? null, LIMITS);
  item.status = next.status;
  item.attempts = next.attempts;
  item.lastFailure = next.lastFailure;
  item.blockedBy = next.blockedBy;
  // stepItem records the stage that ran out, so /pipe retry can put the item back there.
  item.failedAt = next.failedAt;
}

/**
 * Proves the gates can fail. A gate that never goes red is decoration, so this runs the same commands
 * on a throwaway worktree: clean tree must pass, a false theorem must be rejected, sorry and axiom
 * must be visible to the text checks. Any "NO" in the log means the check is not a check.
 */
export async function selftest(state: RunState, cfg: Config): Promise<string[]> {
  const dir = state.repo + "/.pi/pipe/selftest/" + state.run;
  const log: string[] = [];
  const run = async (cmd: string) => sh("cd " + q(dir) + " && " + cmd, 900_000);
  await sh("rm -rf " + q(dir) + " && git -C " + q(state.repo) + " worktree add -q --detach " + q(dir) + " HEAD", 120_000);
  try {
    const clean = await run(cfg.commands.build);
    log.push("clean build green: " + (clean.exitCode === 0 ? "ok" : "RED (" + tail(clean.output, 2) + ")"));
    await sh("printf " + q("theorem selftest_bad : (1 : Nat) = 2 := rfl\n") + " > " + q(dir + "/Selftest.lean"), 60_000);
    const broken = await run(cfg.commands.checkFile + " 'Selftest.lean'");
    log.push("false theorem rejected: " + (broken.exitCode !== 0 ? "ok" : "NO, the checker accepted it"));
    log.push("sorry detected: " + (findSorry("theorem x : 1 = 2 := by sorry").length > 0 ? "ok" : "NO"));
    log.push("axiom detected: " + (findAxioms("axiom cheat : False").length > 0 ? "ok" : "NO"));
    if (cfg.profile === "ts-code") {
      // node_modules is untracked, so the scratch worktree needs the real one to typecheck at all.
      await sh("ln -sfn " + q(state.repo + "/node_modules") + " " + q(dir + "/node_modules"), 60_000);
      const cleanTypes = await run("npm run -s typecheck");
      await sh("printf " + q("export const bad: number = 'not a number';\n") + " > " + q(dir + "/src/__selftest_bad.ts"), 60_000);
      const brokenTypes = await run("npm run -s typecheck");
      log.push("clean typecheck green: " + (cleanTypes.exitCode === 0 ? "ok" : "RED (" + tail(cleanTypes.output, 2) + ")"));
      log.push("type error rejected: " + (brokenTypes.exitCode !== 0 ? "ok" : "NO, typecheck accepted it"));
    }
  } finally {
    await sh("git -C " + q(state.repo) + " worktree remove --force " + q(dir) + " 2>/dev/null; rm -rf " + q(dir), 120_000);
  }
  return log;
}

/** A question that says the requirement cannot be satisfied is the one a person must answer:
 *  proceeding past it merges a guess into main, which no gate can see afterwards. */
export const CONTRADICTION = /contradict|impossible to satisfy|cannot both|no such function|unsatisfiable/i;

/** "default" mode keeps the run moving: the question is recorded and answered with proceed,
 *  unless it reports a contradiction — that one waits for a person like a block-mode question. */
export async function absorbQuestions(state: RunState, item: Item, cfg: Config, texts: string[]): Promise<boolean> {
  if (texts.length === 0) return false;
  for (const text of texts) await question(state, item, text, CONTRADICTION.test(text) ? null : "proceed");
  if (cfg.questions.mode === "block") return true;
  for (const q of state.questions) if (q.item === item.id && q.answer === null && q.fallback !== null) answerQuestion(state, q.id, "proceed (unattended)");
  return state.questions.some((q) => q.item === item.id && q.answer === null);
}

export function assumed(item: Item): string {
  return item.assumptions.length === 0 ? "" : " \u00b7 assumed " + item.assumptions.length;
}

export async function question(state: RunState, item: Item, text: string, fallback: string | null): Promise<void> {
  const id = "q" + (state.questions.length + 1);
  state.questions.push({ id, item: item.id, text, options: [], fallback, answer: null });
  item.blockedBy = [id];
}

export async function commit(state: RunState, item: Item, message: string): Promise<{ ok: boolean; sha: string; detail: string }> {
  const dir = worktree(state, item);
  // Only what the item owns: a gate that leaves build artifacts (a Lean IR dump, a dist folder) must
  // not smuggle them into the branch, where they would bury the real diff in the merge review.
  const owned = item.files.length > 0 ? "add -A -- " + item.files.map(q).join(" ") : "add -A";
  await sh("git -C " + q(dir) + " " + owned, 60_000);
  const c = await sh("git -C " + q(dir) + " -c user.name=pi-orchestrator -c user.email=pipe@localhost commit -q -m " + q(message), 60_000);
  const sha = await sh("git -C " + q(dir) + " rev-parse HEAD", 15_000);
  return { ok: c.exitCode === 0, sha: sha.output.trim(), detail: tail(c.output) };
}

/** The linked node_modules is a symlink, so a `node_modules/` ignore rule does not cover it and git
 *  reports it as a stray file the item never wrote. */
// Build outputs are not the agent's edits: a Lean project that does not ignore .lake would otherwise
// report thousands of oleans as files it wrote, and a node project the same for node_modules.
const notSources = (f: string) =>
  f !== "node_modules" && !f.startsWith("node_modules/") && !f.startsWith(".lake/") && !f.includes("/.lake/") &&
  !/\.(olean|ilean|olean\.hash|ilean\.hash|c|hash)$/.test(f) &&
  // A LaTeX run leaves these next to the source it built; they are the tool's notes, not the item's work.
  !/\.(aux|log|fls|fdb_latexmk|synctex\.gz|out|toc|bbl|blg|nav|snm|vrb)$/.test(f);

export async function changed(state: RunState, item: Item): Promise<string[]> {
  // -uall: without it git collapses a new directory into one entry and the gates never see the probe.
  const out = await sh("git -C " + q(worktree(state, item)) + " status --porcelain -uall", 30_000);
  // A failing git prints an error where the paths should be, and parseStatus would read it as a file
  // named after the message ("output)" comes from "(no output)"). Nothing changed is the honest answer.
  if (out.exitCode !== 0) return [];
  return parseStatus(out.output).filter(notSources);
}

/** Tracked files the worktree changed in place; the spec stage is allowed to add, not to rewrite. */
export async function rewritten(state: RunState, item: Item): Promise<string[]> {
  const out = await sh("git -C " + q(worktree(state, item)) + " status --porcelain -uall", 30_000);
  if (out.exitCode !== 0) return [];
  return modified(out.output).filter(notSources);
}

/**
 * The Spec library is derived from what the tree imports, so no agent ever edits lakefile.toml: two
 * items touching that one line is a merge conflict nobody can act on. Runs after a merge, before the
 * post-merge build, and commits only when the file actually changed.
 */
export async function wireSpec(dir: string, extra: string[] = []): Promise<string> {
  const listing = await sh("cd " + q(dir) + " && git ls-files '*.lean'", 60_000);
  const files = listing.output.split(String.fromCharCode(10)).map((f) => f.trim()).filter((f) => f.endsWith(".lean"));
  const sources: string[] = [];
  for (const file of files.slice(0, 500)) sources.push(await readText(dir + "/" + file).catch(() => ""));
  const modules = [...new Set([...specImports(sources), ...extra])].sort();
  const path = dir + "/lakefile.toml";
  const before = await readText(path).catch(() => "");
  const after = withSpecGlobs(before, modules);
  if (after === before) return "";
  await writeText(path, after);
  await sh("git -C " + q(dir) + " add lakefile.toml && git -C " + q(dir) + " -c user.name=pi-orchestrator -c user.email=pipe@localhost commit -q -m " + q("wire: spec library from imports"), 120_000);
  return modules.join(", ");
}

/** The evidence a writing run may not edit: run.sh and numbers.json, read as one string. */
export async function reportArtifacts(dir: string, work: string): Promise<string> {
  return (await Promise.all([work + "/run.sh", work + "/numbers.json"].map((f) => readText(dir + "/" + f).catch(() => "")))).join(String.fromCharCode(10));
}

export async function prompt(home: string, name: string): Promise<string> {
  return readText(home + "/prompts/" + name + ".md");
}

export function promptBody(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    // Prompts use both {{ key }} and {{key}}; no regex, so the guest typechecker stays happy.
    out = out.split("{{ " + key + " }}").join(value).split("{{" + key + "}}").join(value);
  }
  return out;
}

/** A bounded picture of the tracked tree. Without it the agent spends minutes on ls and grep before
 *  it knows where the gates live; the listing is 60 paths, not a full dump. */
export async function repoMap(dir: string, limit = 60): Promise<string> {
  const out = await sh("cd " + q(dir) + " && git ls-files", 30_000);
  const files = out.output.split(String.fromCharCode(10)).map((f) => f.trim()).filter((f) => f !== "" && !f.startsWith(".pi/"));
  const shown = files.slice(0, limit).join(String.fromCharCode(10));
  return files.length > limit ? shown + String.fromCharCode(10) + "… " + (files.length - limit) + " more files" : shown;
}

export const SPEC_VERDICTS = ["accept", "too_weak", "wrong_meaning", "out_of_scope"] as const;

/** Review engines are interchangeable by design: Jev when configured, a schema-bound agent otherwise. */
export async function specVerdict(state: RunState, cfg: Config, item: Item, specSource: string): Promise<string> {
  if (cfg.review.engine === "jev") {
    const verdict = await jev.evaluate({
      state: { requirement: state.requirement, item: item.title, spec: specSource.slice(0, 6000) },
      questions: {
        verdict: {
          type: "choice",
          instructions: "Is the Lean statement a faithful and non-trivial formalization of the requirement?",
          criteria: {
            accept: "faithful, covers the requirement, not trivially true",
            too_weak: "true but says less than the requirement asks",
            wrong_meaning: "formalizes something else or loses a hypothesis",
            out_of_scope: "solves a different problem",
          },
        },
      },
    });
    const choice = verdict.answers.verdict?.choice ?? "wrong_meaning";
    return (SPEC_VERDICTS as readonly string[]).includes(choice) ? choice : "wrong_meaning";
  }
  const tpl = await prompt(input.home, "review");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, spec: specSource.slice(0, 8000) }),
    name: "review-spec-" + item.id,
    model: cfg.model.review,
    tools: ["read", "grep", "find", "ls"],
    readOnly: true,
    cwd: worktree(state, item),
    timeoutMs: Math.min(cfg.agentTimeoutMs, 240_000),
    schema: {
      type: "object",
      required: ["verdict"],
      additionalProperties: false,
      properties: {
        verdict: { type: "string", enum: SPEC_VERDICTS },
        note: { type: "string" },
      },
    },
  });
  const value = result.value as { verdict?: string } | undefined;
  const choice = value?.verdict ?? "wrong_meaning";
  return (SPEC_VERDICTS as readonly string[]).includes(choice) ? choice : "wrong_meaning";
}

export async function changeVerdict(state: RunState, cfg: Config, item: Item, diff: string): Promise<{ outOfScope: boolean; weakened: boolean; note: string }> {
  if (cfg.review.engine === "jev") {
    const verdict = await jev.evaluate({
      state: { requirement: state.requirement, item: item.title, diff: diff.slice(0, 6000), gates: item.gates },
      questions: {
        scope: { type: "noul", instructions: "Does the change touch far more than the item requires?" },
        proof: { type: "noul", instructions: "Is there evidence the proof was weakened or a statement changed to fit the proof?" },
      },
    });
    return { outOfScope: (verdict.answers.scope?.noul ?? 1) > 0.6, weakened: (verdict.answers.proof?.noul ?? 1) > 0.5, note: "jev" };
  }
  const tpl = await prompt(input.home, "code-review");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, diff: diff.slice(0, 8000) }),
    name: "review-code-" + item.id,
    model: cfg.model.review,
    tools: ["read", "grep", "find", "ls"],
    readOnly: true,
    cwd: worktree(state, item),
    timeoutMs: Math.min(cfg.agentTimeoutMs, 240_000),
    schema: {
      type: "object",
      required: ["outOfScope", "weakened"],
      additionalProperties: false,
      properties: {
        outOfScope: { type: "boolean" },
        weakened: { type: "boolean" },
        note: { type: "string" },
      },
    },
  });
  const value = result.value as { outOfScope?: boolean; weakened?: boolean; note?: string } | undefined;
  return { outOfScope: value?.outOfScope === true, weakened: value?.weakened === true, note: String(value?.note ?? "") };
}

/** First tick: one planner agent turns the requirement into items with owned files. */
export function setLimits(attempts: Config["attempts"]): void {
  LIMITS = attempts;
}
