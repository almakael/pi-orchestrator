// The pipeline tick. Deterministic control flow; models only inside the four roles.
import { parseConfig, type Config } from "../shared/config.js";
import { judgeProbe, judgeShell, shellGates, tail, type GateVars, type ShellGate } from "../shared/gates.js";
import { checkAxioms, checkProbes, extractTheorems, findAxioms, findSorry, theoremNames } from "../shared/leanstmt.js";
import { scanProof } from "../shared/tamper.js";
import { apply } from "../shared/transitions.js";
import { allDone, answerQuestion, digest, layout, modified, openQuestions, overlaps, parseStatus, readyBatch, repairClaims, reportLine, retryItem, stepItem } from "../shared/state-core.js";
import { specImports, withSpecGlobs } from "../shared/lakefile.js";
import type { GateResult, Item, RunState, Stage, TickOutput } from "../shared/types.js";

const START = Date.now();
let LIMITS: Config["attempts"] = { spec: 2, specReview: 2, proof: 3, codeReview: 2 };
const SLACK_MS = 40_000;

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

async function sh(command: string, timeoutMs = 120_000): Promise<{ exitCode: number; output: string }> {
  const raw = await pi.bash({ command, settle: true, timeoutMs }).catch(() => pi.bash({ cmd: command, settle: true, timeoutMs }));
  const output = String(raw.output ?? "");
  const exitCode = typeof raw.exitCode === "number" ? raw.exitCode : raw.ok ? 0 : 1;
  return { exitCode, output };
}

const isLocalLean = (cfg: Config) => cfg.leanHost === "local";

/** "local" leanHost means Pi already runs on the Lean box: no ssh, no mirror. */
async function remote(cfg: Config, command: string, timeoutMs: number) {
  if (isLocalLean(cfg)) return sh(command, timeoutMs);
  return sh("ssh -o BatchMode=yes -o ConnectTimeout=10 " + cfg.leanHost + " " + q(command), timeoutMs);
}

async function readText(file: string): Promise<string> {
  return String(await pi.read({ path: file })).valueOf();
}

async function writeText(file: string, text: string): Promise<void> {
  await pi.write({ path: file, text });
}

function slug(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, "-");
}

/** One worktree and one branch per item: two items never share a checkout. */
function worktree(state: RunState, item: Item): string {
  return state.repo + "/.pi/pipe/work/" + state.run + "/" + slug(item.id);
}

function branchOf(state: RunState, item: Item): string {
  return "pipe/" + state.run + "/" + slug(item.id);
}

/** The Lean host's copy of an item's worktree. Lives under the project, never in /tmp. */
function remoteDir(cfg: Config, state: RunState, item: Item): string {
  const root = cfg.remoteRoot.startsWith("/") ? cfg.remoteRoot : state.repo + "/" + cfg.remoteRoot;
  return root + "/work/" + state.run + "/" + slug(item.id);
}

async function loadConfig(repo: string): Promise<Config> {
  const raw = await readText(repo + "/.pi/pipe/config.json").catch(() => "");
  const parsed = parseConfig(raw.trim() ? JSON.parse(raw) : {});
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

async function loadState(runDir: string): Promise<RunState> {
  return JSON.parse(await readText(runDir + "/state.json")) as RunState;
}

async function saveState(runDir: string, state: RunState): Promise<void> {
  await writeText(runDir + "/state.json", JSON.stringify(state, null, 2) + "\n");
}

async function event(runDir: string, payload: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ at: Date.now(), ...payload }) + "\n";
  await sh("cat >> " + q(runDir + "/events.ndjson") + " <<'PIPE_EOF'\n" + line + "PIPE_EOF", 15_000);
}

async function ensureWorktree(state: RunState, item: Item): Promise<{ ok: boolean; detail: string }> {
  const dir = worktree(state, item);
  const probe = await sh("test -d " + q(dir) + " && echo present", 15_000);
  if (probe.output.includes("present")) return { ok: true, detail: "worktree present" };
  const created = await sh(
    "git -C " + q(state.repo) + " worktree add -b " + q(branchOf(state, item)) + " " + q(dir) + " " + q(state.baseRef),
    120_000,
  );
  if (created.exitCode !== 0) return { ok: false, detail: tail(created.output) };
  // A fresh worktree would rebuild every dependency from source: Mathlib means hours. The packages
  // directory holds the already-fetched sources and their oleans, so share it with the main checkout.
  const packages = state.repo + "/.lake/packages";
  const shared = await sh("mkdir -p " + q(dir + "/.lake") + " && rm -rf " + q(dir + "/.lake/packages") + " && ln -s " + q(packages) + " " + q(dir + "/.lake/packages"), 30_000);
  return { ok: true, detail: shared.exitCode === 0 ? "worktree ready" : "worktree ready, packages not shared: " + tail(shared.output) };
}

/** Mirror the branch to leanHost and reset the remote worktree to it. One ssh round trip. */
async function syncRemote(state: RunState, item: Item, cfg: Config): Promise<{ ok: boolean; detail: string }> {
  if (isLocalLean(cfg)) return { ok: true, detail: "local lean" };
  const repoName = state.repo.replace(/[\\\\/]+$/, "").split(/[\\\\/]/).pop() ?? "repo";
  const root = cfg.remoteRoot.startsWith("/") ? cfg.remoteRoot : state.repo + "/" + cfg.remoteRoot;
  const mirror = root + "/" + repoName + ".git";
  const rwt = remoteDir(cfg, state, item);
  const pushCmd = "git -C " + q(worktree(state, item)) + " push --force " + q(cfg.leanHost + ":" + mirror) + " " + q(branchOf(state, item));
  // Every item pushes its branch to one shared mirror: two items at once can collide on a ref lock.
  let pushed = await sh(pushCmd, 180_000);
  for (let attempt = 0; attempt < 3 && pushed.exitCode !== 0 && /index\.lock|cannot lock ref|failed to lock/i.test(pushed.output); attempt++) {
    await sh("sleep " + (1 + attempt), 10_000);
    pushed = await sh(pushCmd, 180_000);
  }
  if (pushed.exitCode !== 0) return { ok: false, detail: "push failed: " + tail(pushed.output) };
  const sync = [
    "mkdir -p " + q(root + "/work"),
    "if [ -d " + q(rwt) + " ]; then git -C " + q(rwt) + " fetch --quiet origin && git -C " + q(rwt) + " reset --hard --quiet FETCH_HEAD; "
      + "else git clone --quiet --branch " + q(branchOf(state, item)) + " " + q(mirror) + " " + q(rwt) + "; fi",
  ].join(" && ");
  const done = await remote(cfg, sync, 300_000);
  return { ok: done.exitCode === 0, detail: done.exitCode === 0 ? "remote synced" : tail(done.output) };
}

async function runGate(gate: ShellGate, vars: GateVars, cfg: Config, state: RunState, item: Item): Promise<GateResult> {
  const command = gate.command(vars);
  if (gate.where === "remote") {
    const synced = await syncRemote(state, item, cfg);
    if (!synced.ok) return { name: gate.name, risk: gate.risk, verdict: "red", detail: synced.detail };
  }
  // Gates read the worktree, never the caller's cwd: both modes cd first.
  const dir = isLocalLean(cfg) ? worktree(state, item) : remoteDir(cfg, state, item);
  const result = await sh("cd " + q(dir) + " && " + command, gate.timeoutMs);
  const verdict = gate.name === "probe_not_trivial" ? judgeProbe(result) : judgeShell(result, gate.expect ?? "pass");
  return { name: gate.name, risk: gate.risk, verdict: verdict.verdict, detail: verdict.detail };
}

function gateVars(state: RunState, item: Item, cfg: Config): GateVars {
  const files = layout(item.files);
  return {
    repo: worktree(state, item),
    specFiles: files.spec,
    proofFiles: files.proof,
    anchors: files.anchors ?? "",
    probeFile: files.probe ?? "",
    build: cfg.commands.build,
    checkFile: cfg.commands.checkFile,
    lint: cfg.commands.lint,
  };
}

async function stageGates(profile: Config["profile"], stage: "spec" | "proof" | "antiTamper" | "postMerge", vars: GateVars, cfg: Config, state: RunState, item: Item): Promise<GateResult[]> {
  const out: GateResult[] = [];
  for (const gate of shellGates(profile, stage)) out.push(await runGate(gate, vars, cfg, state, item));
  return out;
}

function hardRed(gates: GateResult[]): GateResult | undefined {
  return gates.find((g) => g.risk === "hard" && g.verdict === "red");
}

function record(item: Item, gates: GateResult[]): void {
  for (const g of gates) item.gates[g.name] = g;
}

/** Advance, or fail back. Attempts are consumed here, never by a model. */
// Optional parameters without a default are counted as required by the guest typechecker: always give one.
function move(state: RunState, item: Item, event: "advance" | "fail", failure: string | undefined = undefined): void {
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
async function selftest(state: RunState, cfg: Config): Promise<string[]> {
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

/** "default" mode keeps the run moving: the question is recorded and answered with proceed. */
async function absorbQuestions(state: RunState, item: Item, cfg: Config, texts: string[]): Promise<boolean> {
  if (texts.length === 0) return false;
  for (const text of texts) await question(state, item, text, "proceed");
  if (cfg.questions.mode === "block") return true;
  for (const q of state.questions) if (q.item === item.id && q.answer === null) q.answer = "proceed (unattended)";
  return false;
}

function assumed(item: Item): string {
  return item.assumptions.length === 0 ? "" : " \u00b7 assumed " + item.assumptions.length;
}

async function question(state: RunState, item: Item, text: string, fallback: string | null): Promise<void> {
  const id = "q" + (state.questions.length + 1);
  state.questions.push({ id, item: item.id, text, options: [], fallback, answer: null });
  item.blockedBy = [id];
}

async function commit(state: RunState, item: Item, message: string): Promise<{ ok: boolean; sha: string; detail: string }> {
  const dir = worktree(state, item);
  await sh("git -C " + q(dir) + " add -A", 60_000);
  const c = await sh("git -C " + q(dir) + " -c user.name=pi-orchestrator -c user.email=pipe@localhost commit -q -m " + q(message), 60_000);
  const sha = await sh("git -C " + q(dir) + " rev-parse HEAD", 15_000);
  return { ok: c.exitCode === 0, sha: sha.output.trim(), detail: tail(c.output) };
}

async function changed(state: RunState, item: Item): Promise<string[]> {
  // -uall: without it git collapses a new directory into one entry and the gates never see the probe.
  const out = await sh("git -C " + q(worktree(state, item)) + " status --porcelain -uall", 30_000);
  return parseStatus(out.output);
}

/** Tracked files the worktree changed in place; the spec stage is allowed to add, not to rewrite. */
async function rewritten(state: RunState, item: Item): Promise<string[]> {
  const out = await sh("git -C " + q(worktree(state, item)) + " status --porcelain -uall", 30_000);
  return modified(out.output);
}

/**
 * The Spec library is derived from what the tree imports, so no agent ever edits lakefile.toml: two
 * items touching that one line is a merge conflict nobody can act on. Runs after a merge, before the
 * post-merge build, and commits only when the file actually changed.
 */
async function wireSpec(dir: string, extra: string[] = []): Promise<string> {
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

async function prompt(home: string, name: string): Promise<string> {
  return readText(home + "/prompts/" + name + ".md");
}

function promptBody(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    // Prompts use both {{ key }} and {{key}}; no regex, so the guest typechecker stays happy.
    out = out.split("{{ " + key + " }}").join(value).split("{{" + key + "}}").join(value);
  }
  return out;
}

const SPEC_VERDICTS = ["accept", "too_weak", "wrong_meaning", "out_of_scope"] as const;

/** Review engines are interchangeable by design: Jev when configured, a schema-bound agent otherwise. */
async function specVerdict(state: RunState, cfg: Config, item: Item, specSource: string): Promise<string> {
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
  const result = await agents.run({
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

async function changeVerdict(state: RunState, cfg: Config, item: Item, diff: string): Promise<{ outOfScope: boolean; weakened: boolean; note: string }> {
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
  const result = await agents.run({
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
async function plan(state: RunState, cfg: Config, home: string): Promise<TickOutput> {
  const tpl = await prompt(home, "plan");
  const result = await agents.run({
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
      },
    },
  });
  const value = result.value as { items: Array<{ id: string; title: string; files: string[] }>; questions?: string[]; assumptions?: string[] } | undefined;
  if (result.status !== "completed" || !value?.items?.length) {
    // A rejected plan is retried while the run is young; a plan that keeps failing is a real dead end.
    if (state.ticks < 3) {
      return { status: "progress", report: reportLine(state, null, "plan rejected, trying again: " + String(result.error ?? "no items").slice(0, 200)), questions: [], nextTick: true };
    }
    state.status = "failed";
    return { status: "failed", report: "plan failed: " + (result.error ?? "no items"), questions: [], nextTick: false };
  }
  const seen = new Set<string>();
  for (const raw of value.items) {
    const id = raw.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "t" + (state.items.length + 1);
    if (seen.has(id)) continue;
    seen.add(id);
    state.items.push({ id, title: raw.title, files: raw.files, status: "spec", attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 }, digests: {}, gates: {}, lastFailure: null, lastReply: null, blockedBy: [], assumptions: [] });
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
  const blocked = await absorbQuestions(state, first, cfg, value.questions ?? []);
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
  const vars = gateVars(state, item, cfg);
  const stage = item.status as Stage;

  if (stage === "spec") {
    const tpl = await prompt(home, "spec");
    const result = await agents.run({
      task: promptBody(tpl, { requirement: state.requirement, item: item.title, files: item.files.join(", "), category: cfg.profile, hint: item.hint ?? "", failure: item.lastFailure ?? "" }),
      name: "spec-" + item.id,
      model: cfg.model.spec,
      // No shell: a spec stage that can run `lake build` stalls a Mathlib project for minutes. The ban
      // is the tool set, not a sentence in the prompt, so the model cannot ignore it.
      tools: ["read", "grep", "find", "ls", "write", "edit"],
      writableRoots: [worktree(state, item)],
      shell: "unconfined",
      cwd: worktree(state, item),
      timeoutMs: cfg.agentTimeoutMs,
      schema: {
        type: "object",
        required: ["specFiles", "probeFile", "anchorsFile"],
        additionalProperties: false,
        properties: {
          specFiles: { type: "array", minItems: 1, items: { type: "string" } },
          probeFile: { type: "string" },
          anchorsFile: { type: "string" },
          questions: { type: "array", items: { type: "string" } },
          assumptions: { type: "array", items: { type: "string" } },
        },
      },
    });
    const value = result.value as { specFiles: string[]; probeFile: string; anchorsFile: string; questions?: string[]; assumptions?: string[] } | undefined;
    if (result.status !== "completed" || !value) {
      move(state, item, "fail", "spec agent failed: " + (result.error ?? result.status));
      return { status: "progress", report: reportLine(state, item, "spec agent failed"), questions: openQuestions(state), nextTick: !("escalated" === item.status) };
    }
    // The declared probe and anchors belong to the item too: an unchanged file is invisible to
    // git status, and without this a re-run over an already merged spec loses its probe.
    item.files = [...new Set([...(await changed(state, item)), ...value.specFiles, value.probeFile, value.anchorsFile])]
      .filter(Boolean)
      .sort();
    const specLayout = layout(item.files);
    item.digests.anchorsPath = specLayout.anchors ?? "";
    item.digests.probeFile = specLayout.probe ?? "";
    const declared = value.specFiles.every((f) => item.files.includes(f));
    // Rewriting the item's own spec artifacts is normal on a re-run; rewriting anything else is not.
    const own = new Set([...value.specFiles, value.probeFile, value.anchorsFile]);
    // lakefile.toml is pipeline-owned: the Spec library is derived, not written by an agent.
    const inPlace = (await rewritten(state, item)).filter((f) => !own.has(f) && f !== "lakefile.toml");
    // The spec stage owns exactly the files it declared. A Check file here is the prover's job, and
    // leaving one behind would wedge every retry, so it is reverted here rather than only reported.
    const strays = (await changed(state, item)).filter((f) => !own.has(f) && f !== "lakefile.toml");
    if (strays.length > 0) {
      await sh("git -C " + q(worktree(state, item)) + " checkout -- " + strays.map(q).join(" ") + " 2>/dev/null; git -C " + q(worktree(state, item)) + " clean -fdq -- " + strays.map(q).join(" "), 60_000);
      item.files = item.files.filter((f) => !strays.includes(f));
    }
    const outside = state.items
      .filter((other) => other.id !== item.id)
      .flatMap((other) => overlaps(item.files, other.files));
    // Wire the Spec library in this worktree first: the probe and the proof import these modules,
    // and `lake build <module>` only knows targets a library declares.
    await wireSpec(worktree(state, item), specLayout.spec.map((f) => f.replace(/\.lean$/, "").replace(/\//g, ".")));
    const specSource = (await Promise.all(value.specFiles.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
    const probeSource = await readText(worktree(state, item) + "/" + value.probeFile).catch(() => "");
    const theorems = extractTheorems(specSource);
    const pure: GateResult[] = [
      { name: "statements_present", risk: "hard", verdict: theorems.length > 0 ? "green" : "red", detail: theorems.length + " statement(s)" },
      { name: "probe_matches", risk: "hard", verdict: checkProbes(specSource, probeSource).ok ? "green" : "red", detail: checkProbes(specSource, probeSource).problems.join("; ") },
      { name: "no_new_axiom", risk: "hard", verdict: findAxioms(specSource).length === 0 ? "green" : "red", detail: findAxioms(specSource).join("; ") },
      { name: "probe_declared", risk: "hard", verdict: specLayout.probe !== null ? "green" : "red", detail: specLayout.probe ?? "no Spec/<Name>.Probe.lean" },
      { name: "files_declared", risk: "hard", verdict: declared ? "green" : "red", detail: declared ? "" : "agent named files it did not write" },
      { name: "files_disjoint", risk: "hard", verdict: outside.length === 0 ? "green" : "red", detail: outside.join(", ") },
      // Soft: the files were reverted above, so this is a note about the agent, not a blocker.
      { name: "files_owned", risk: "soft", verdict: strays.length === 0 ? "green" : "red", detail: strays.join(", ") },
      { name: "adds_only", risk: "hard", verdict: inPlace.length === 0 ? "green" : "red", detail: inPlace.join(", ") },
    ];
    const shell = await stageGates(cfg.profile, "spec", gateVars(state, item, cfg), cfg, state, item);
    const gates = [...pure, ...shell];
    record(item, gates);
    item.assumptions = value.assumptions ?? [];
    const blocked = await absorbQuestions(state, item, cfg, value.questions ?? []);
    const red = hardRed(gates);
    if (red) {
      move(state, item, "fail", red.name + ": " + red.detail);
      return { status: "progress", report: reportLine(state, item, "spec gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    if (blocked) {
      return { status: "waiting_human", report: reportLine(state, item, "spec needs answers"), questions: openQuestions(state), nextTick: false };
    }
    const c = await commit(state, item, "spec(" + item.id + "): " + item.title);
    // The digest has to cover exactly the files the proof stage restores and compares, which are the
    // ones layout() calls spec files: an extra helper under Spec/ would otherwise look like tampering.
    const restoreSource = (await Promise.all(specLayout.spec.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
    item.digests.spec = digest(restoreSource);
    item.digests.specCommit = c.sha;
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "spec green, " + theorems.length + " statement(s)" + assumed(item)), questions: [], nextTick: true };
  }

  if (stage === "specReview") {
    const specSource = (await Promise.all(item.files.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
    const choice = await specVerdict(state, cfg, item, specSource);
    record(item, [{ name: "spec_review", risk: "soft", verdict: choice === "accept" ? "green" : "red", detail: choice }]);
    if (choice === "accept") {
      move(state, item, "advance");
      return { status: "progress", report: reportLine(state, item, "spec review accepted"), questions: [], nextTick: true };
    }
    move(state, item, "fail", "spec review: " + choice);
    return { status: "progress", report: reportLine(state, item, "spec review rejected: " + choice), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }

  if (stage === "proof") {
    const tpl = await prompt(home, "prover");
    const specSource = (await Promise.all(item.files.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
    const result = await agents.run({
      task: promptBody(tpl, { requirement: state.requirement, item: item.title, spec: specSource.slice(0, 8000), failure: item.lastFailure ?? "", hint: item.hint ?? "" }),
      name: "prover-" + item.id,
      model: cfg.model.prover,
      tools: ["read", "grep", "find", "ls", "write", "edit", "bash"],
      writableRoots: [worktree(state, item)],
      shell: "unconfined",
      cwd: worktree(state, item),
      timeoutMs: cfg.agentTimeoutMs,
    });
    if (result.status !== "completed") {
      move(state, item, "fail", "prover failed: " + (result.error ?? result.status));
      return { status: "progress", report: reportLine(state, item, "prover failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    const written = await changed(state, item);
    item.files = [...new Set([...item.files, ...written])];
    item.lastReply = String((result as { text?: string }).text ?? "").slice(0, 2000);
    if (written.length === 0) {
      move(state, item, "fail", "the prover wrote nothing");
      return { status: "progress", report: reportLine(state, item, "prover wrote nothing"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    const vars2 = gateVars(state, item, cfg);
    const gates: GateResult[] = [];
    gates.push(...(await stageGates(cfg.profile, "proof", vars2, cfg, state, item)));
    const specFiles = vars2.specFiles;
    if (specFiles.length > 0) {
      const restored = await sh("git -C " + q(worktree(state, item)) + " checkout " + q(item.digests.specCommit ?? "HEAD") + " -- " + specFiles.map(q).join(" "), 60_000);
      gates.push({ name: "spec_restored", risk: "hard", verdict: restored.exitCode === 0 ? "green" : "red", detail: tail(restored.output) });
      const now = (await Promise.all(specFiles.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
      // The invariant is "byte-identical to the spec commit". The stored digest is the fast path; the
      // commit itself is the authority, so a digest recorded over a different file set cannot fake a red.
      const commit = item.digests.specCommit ?? "HEAD";
      const atCommit = (await Promise.all(specFiles.map(async (f) => (await sh("git -C " + q(worktree(state, item)) + " show " + q(commit + ":" + f), 30_000)).output))).join("\n");
      const unchanged = digest(now) === item.digests.spec || digest(now) === digest(atCommit);
      gates.push({ name: "spec_unchanged", risk: "hard", verdict: unchanged ? "green" : "red", detail: unchanged ? "spec digest" : "spec differs from its commit" });
    }
    if (cfg.profile !== "ts-code") {
      const lean = item.files.filter((f) => f.endsWith(".lean"));
      const text = new Map(await Promise.all(lean.map(async (f) => [f, await readText(worktree(state, item) + "/" + f).catch(() => "")] as const)));

      // A proof may not bring its own assumptions: no axiom, no sorry, no option that hides one.
      // The spec itself carries `sorry` by design; only what the prover adds is scanned.
      const written = lean.filter((f) => !f.startsWith("Spec/"));
      const violations = written.flatMap((f) => scanProof(f, text.get(f) ?? "", { allowNativeDecide: cfg.allowNativeDecide !== false, allowedOptions: ["maxHeartbeats"] }));
      gates.push({ name: "no_tamper", risk: "hard", verdict: violations.length === 0 ? "green" : "red", detail: violations.slice(0, 3).map((v) => v.path + ": " + v.reason).join("; ") });

      // The prover must close the statements the spec declared, not some other theorem it liked.
      const isProof = (f: string) => f.endsWith(".lean") && !f.startsWith("Spec/") && !/(^|\/)Check[^/]*\.lean$/.test(f);
      const proved = lean.filter(isProof).flatMap((f) => theoremNames(text.get(f) ?? ""));
      // Per file: a joined text lets one theorem's header swallow the next file's `by sorry`.
      const wanted = (await Promise.all(vars2.specFiles.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).flatMap((t) => extractTheorems(t)).map((t) => t.name.split(".").pop() ?? t.name);
      const missing = wanted.filter((n) => !proved.some((p) => (p.split(".").pop() ?? p) === n));
      gates.push({ name: "statements_proven", risk: "hard", verdict: missing.length === 0 ? "green" : "red", detail: missing.length === 0 ? wanted.length + " statement(s)" : "not proven: " + missing.join(", ") });

      // Our own audit file, not the agent's: every theorem it declared, kernel-checked for axioms.
      const audit = "PipeAudit" + item.id.replace(/[^A-Za-z0-9]/g, "") + ".lean";
      const imports = [...new Set(lean.filter(isProof).map((f) => f.replace(/\.lean$/, "").replace(/\//g, ".")))];
      await writeText(worktree(state, item) + "/" + audit, imports.map((m) => "import " + m).join("\n") + "\n\n" + proved.map((n) => "#print axioms " + n).join("\n") + "\n");
      const axiomsOut = await remote(cfg, "cd " + q(remoteDir(cfg, state, item)) + " && " + cfg.commands.checkFile + " " + q(audit), 300_000);
      await sh("rm -f " + q(worktree(state, item) + "/" + audit), 30_000);
      const axioms = checkAxioms(axiomsOut.output, cfg.axioms);
      gates.push({ name: "axioms", risk: "hard", verdict: axioms.ok ? "green" : "red", detail: axioms.unexpected.length > 0 ? "unexpected: " + axioms.unexpected.join(", ") : proved.length + " theorem(s) clean" });
    }
    record(item, gates);
    const red = hardRed(gates);
    if (red) {
      move(state, item, "fail", red.name + ": " + red.detail);
      return { status: "progress", report: reportLine(state, item, "proof gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    await commit(state, item, "proof(" + item.id + "): " + item.title);
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "proof green"), questions: [], nextTick: true };
  }

  if (stage === "antiTamper") {
    const gates = await stageGates(cfg.profile, "antiTamper", vars, cfg, state, item);
    record(item, gates);
    const red = hardRed(gates);
    if (red) {
      move(state, item, "fail", red.name + ": " + red.detail);
      return { status: "progress", report: reportLine(state, item, "anti-tamper red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "anti-tamper green"), questions: [], nextTick: true };
  }

  if (stage === "codeReview") {
    const diff = await sh("git -C " + q(worktree(state, item)) + " diff " + q(state.baseRef) + " --stat=200", 120_000);
    const verdict = await changeVerdict(state, cfg, item, diff.output);
    record(item, [
      { name: "review_scope", risk: "soft", verdict: verdict.outOfScope ? "red" : "green", detail: "outOfScope=" + verdict.outOfScope + " " + verdict.note },
      { name: "review_cheat", risk: "hard", verdict: verdict.weakened ? "red" : "green", detail: "weakened=" + verdict.weakened },
    ]);
    const hardNames = ["build", "typecheck", "test", "spec_restored", "spec_unchanged", "probe_not_trivial", "axioms", "anchors", "review_cheat"];
    const red = hardNames.map((n) => item.gates[n]).find((g) => g !== undefined && g.risk === "hard" && g.verdict === "red");
    if (red) {
      move(state, item, "fail", red.name + ": " + red.detail);
      return { status: "progress", report: reportLine(state, item, "code review red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "code review approved"), questions: [], nextTick: true };
  }

  if (stage === "merge") {
    const repo = state.repo;
    // -c identity: a bare repo or a fresh server has no user.name, and merge refuses to commit without it.
    const mergeCmd = "git -C " + q(repo) + " -c user.name=pi-orchestrator -c user.email=pipe@localhost merge --no-ff -q -m "
      + q("merge " + branchOf(state, item) + " (" + item.id + ")") + " " + q(branchOf(state, item));
    // Two runs may merge at the same moment: git refuses with index.lock, which is a wait, not a conflict.
    let merged = await sh(mergeCmd, 120_000);
    for (let attempt = 0; attempt < 3 && merged.exitCode !== 0 && /index\.lock|another git process/i.test(merged.output); attempt++) {
      await sh("sleep " + (1 + attempt), 10_000);
      merged = await sh(mergeCmd, 120_000);
    }
    if (merged.exitCode !== 0) {
      // Name the files that actually collided: "merge conflict" alone tells the user nothing to act on.
      const conflicts = await sh("git -C " + q(repo) + " diff --name-only --diff-filter=U", 30_000);
      await sh("git -C " + q(repo) + " merge --abort", 60_000);
      const files = conflicts.output.trim().split("\n").filter(Boolean).slice(0, 3).join(", ");
      move(state, item, "fail", files ? "merge conflict: " + files : "merge conflict");
      return { status: "progress", report: reportLine(state, item, "merge conflict"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    state.merge.mergedInto = state.baseRef;
    const wired = await wireSpec(state.repo);
    const post = await stageGates(cfg.profile, "postMerge", vars, cfg, state, item);
    record(item, post);
    const red = hardRed(post);
    if (red) {
      state.merge.postMerge = "red";
      move(state, item, "fail", "post merge: " + red.name);
      return { status: "progress", report: reportLine(state, item, "post-merge red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    state.merge.postMerge = "green";
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "merged into " + state.baseRef + (wired ? " · wired " + wired : "")), questions: [], nextTick: true };
  }

  if (stage === "postMerge") {
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "done"), questions: [], nextTick: true };
  }

  state.status = "failed";
  return { status: "failed", report: reportLine(state, item, "unknown stage " + String(stage)), questions: [], nextTick: false };
}

export async function main(): Promise<TickOutput> {
  const state = await loadState(input.runDir);
  const cfg = await loadConfig(state.repo);
  LIMITS = cfg.attempts;
  if (input.action === "answer" && input.answer) answerQuestion(state, input.answer.id, input.answer.value);
  if (input.action === "retry") {
    const id = input.retry?.item ?? state.items.find((i) => i.failedAt)?.id ?? "";
    const res = retryItem(state, id, input.retry?.hint ?? "");
    // A refusal is not a run failure: the run keeps the state it had, and the human reads why.
    if (!res.ok) return { status: "progress", report: "retry: " + res.error, questions: openQuestions(state), nextTick: false };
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
  if (out.status === "failed") state.status = "failed";
  else if (out.status === "done") state.status = "done";
  else if (out.status === "waiting_human") state.status = "waiting";
  await saveState(input.runDir, state);
  await event(input.runDir, { kind: "tick", ticks: state.ticks, status: out.status, report: out.report });
  return out;
}
