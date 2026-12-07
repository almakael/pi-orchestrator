// One stage of one item. Every function here is pure dispatch: state in, state out, no scheduler.
import type { Config } from "../../shared/config.js";
import type { GateResult, Item, RunState, TickOutput } from "../../shared/types.js";
import { repoMap, reportArtifacts, reportWork, runAgent, agentDown, allDone, answerQuestion, assumed, logAgent, absorbQuestions, branchOf, checkAxioms, checkProbes, changeVerdict, changed, commit, digest, event, extractTheorems, findAxioms, findSorry, foreignFiles, gateVars, hardRed, layout, loadConfig, loadState, modified, move, openQuestions, overlaps, paperRefs, parseStatus, prompt, promptBody, q, readText, readyBatch, record, repairClaims, reportLine, retryItem, rewritten, runGate, saveState, scanProof, selftest, sh, slug, specVerdict, stageGates, START, SLACK_MS, stepItem, tail, theoremNames, wireSpec, worktree, writeText } from "../runtime.js";

/** Bash is only offered where a build genuinely needs iterating, and never to a prover whose stage
 *  produces no code: ts-code tests itself, and a report writer that can compute stops citing numbers. */
export function proofShell(cfg: Config): "deny" | "unconfined" {
  if (cfg.agentShell === "deny") return "deny";
  if (cfg.agentShell === "unconfined") return "unconfined";
  return cfg.profile === "ts-code" || cfg.profile === "report" ? "deny" : "unconfined";
}

function proofTools(cfg: Config): string[] {
  const read = ["read", "grep", "find", "ls", "write", "edit"];
  return proofShell(cfg) === "deny" ? read : [...read, "bash"];
}

/**
 * The writing half of a report item: the section is assembled from numbers.json alone. The evidence is
 * put back from its commit before the gates read it, and a digest taken before that restore is what
 * reports a writer that edited the numbers instead of citing them.
 */
async function stageProofReport(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const dir = worktree(state, item);
  const work = reportWork(item.id);
  const tpl = await prompt(home, "report");
  const numbers = await readText(dir + "/" + work + "/numbers.json").catch(() => "");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, numbers: numbers.slice(0, 8000), failure: item.lastFailure ?? "", hint: item.hint ?? "", map: await repoMap(dir) }),
    name: "report-" + item.id,
    model: cfg.model.prover,
    tools: ["read", "grep", "find", "ls", "write", "edit"],
    writableRoots: [dir],
    // No shell: a writing run that can execute can compute, and then the numbers stop being its input.
    shell: "deny",
    cwd: dir,
    timeoutMs: cfg.agentTimeoutMs,
  });
  if (result.status !== "completed") {
    const down = agentDown(state, item, "proof", String(result.error ?? result.status));
    if (!down.charge) return { status: "progress", report: reportLine(state, item, down.error), questions: [], nextTick: true };
    move(state, item, "fail", "report agent failed: " + (result.error ?? result.status));
    return { status: "progress", report: reportLine(state, item, "report agent failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.transportRetries = 0;
  const written = await changed(state, item);
  item.files = [...new Set([...item.files, ...written])].sort();
  item.lastReply = String((result as { text?: string }).text ?? "").slice(0, 2000);
  if (written.length === 0) {
    move(state, item, "fail", "the report agent wrote nothing");
    return { status: "progress", report: reportLine(state, item, "report agent wrote nothing"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  const edited = digest(await reportArtifacts(dir, work)) !== item.digests.spec;
  const artifacts = JSON.parse(item.digests.specFiles ?? "[]") as string[];
  const restored = artifacts.length === 0
    ? { exitCode: 1, output: "no evidence was recorded by the spec stage" }
    : await sh("git -C " + q(dir) + " checkout " + q(item.digests.specCommit ?? "HEAD") + " -- " + artifacts.map(q).join(" "), 60_000);
  const gates: GateResult[] = [
    { name: "evidence_restored", risk: "hard", verdict: restored.exitCode === 0 ? "green" : "red", detail: tail(restored.output) },
    { name: "evidence_unchanged", risk: "hard", verdict: edited ? "red" : "green", detail: edited ? "the writing run edited run.sh or numbers.json" : "run.sh and numbers.json digest" },
    ...(await stageGates(cfg.profile, "proof", gateVars(state, item, cfg), cfg, state, item)),
  ];
  record(item, gates);
  const red = hardRed(gates);
  if (red) {
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "report gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  await commit(state, item, "report(" + item.id + "): " + item.title);
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "report green"), questions: [], nextTick: true };
}

/** proof stage. */
export async function stageProof(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  // A report item has no prover: its proof stage writes the section the numbers carry.
  if (cfg.profile === "report") return stageProofReport(state, cfg, home, item);
  const tpl = await prompt(home, cfg.profile === "ts-code" ? "prover-ts" : "prover");
  const dir = worktree(state, item);
  const specSource = (await Promise.all(item.files.map((f) => readText(dir + "/" + f).catch(() => "")))).join("\n");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, spec: specSource.slice(0, 8000), failure: item.lastFailure ?? "", hint: item.hint ?? "", map: await repoMap(dir) }),
    name: "prover-" + item.id,
    model: cfg.model.prover,
    tools: proofTools(cfg),
    writableRoots: [worktree(state, item)],
    // An unconfined shell is not a sandbox: it can write to the main checkout, which then blocks the
    // merge. A ts-code prover needs no shell at all — the gates run its tests.
    shell: proofShell(cfg),
    cwd: worktree(state, item),
    timeoutMs: cfg.agentTimeoutMs,
  });
  if (result.status !== "completed") {
    const down = agentDown(state, item, "proof", String(result.error ?? result.status));
    if (!down.charge) return { status: "progress", report: reportLine(state, item, down.error), questions: [], nextTick: true };
    move(state, item, "fail", "prover failed: " + (result.error ?? result.status));
    return { status: "progress", report: reportLine(state, item, "prover failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.transportRetries = 0;
  const written = await changed(state, item);
  // A prover that reports success but leaves nothing behind is the one flake we could not explain;
  // the log keeps its own words next to what git saw on the same tick.
  await logAgent(state.repo + "/.pi/pipe/runs/" + state.run, "proof", item, result, { written, files: item.files });
  // A file another item owns is not this item's to change: two provers editing one file in parallel
  // is the merge conflict we would otherwise discover after both have spent their tokens.
  const foreign = foreignFiles(written, state.items, item.id);
  if (foreign.length > 0) {
    const dir = q(worktree(state, item));
    await sh("git -C " + dir + " checkout -- " + foreign.map(q).join(" ") + " 2>/dev/null; git -C " + dir + " clean -fdq -- " + foreign.map(q).join(" "), 60_000);
    written.splice(0, written.length, ...written.filter((f) => !foreign.includes(f)));
  }
  item.files = [...new Set([...item.files, ...written])];
  item.lastReply = String((result as { text?: string }).text ?? "").slice(0, 2000);
  if (written.length === 0) {
    move(state, item, "fail", "the prover wrote nothing");
    return { status: "progress", report: reportLine(state, item, "prover wrote nothing"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  const vars2 = gateVars(state, item, cfg);
  const gates: GateResult[] = [];
  if (foreign.length > 0) {
    gates.push({ name: "files_foreign", risk: "hard", verdict: "red", detail: "belongs to another item: " + foreign.join(", ") });
  }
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
  if (cfg.profile === "ts-code") {
    // Tests are the specification: restoring them from the spec commit is the whole anti-tamper story.
    const owned = JSON.parse(item.digests.specFiles ?? "[]") as string[];
    if (owned.length > 0) {
      const restored = await sh("git -C " + q(worktree(state, item)) + " checkout " + q(item.digests.specCommit ?? "HEAD") + " -- " + owned.map(q).join(" "), 60_000);
      const now = (await Promise.all(owned.map((f) => readText(worktree(state, item) + "/" + f).catch(() => "")))).join("\n");
      gates.push({ name: "spec_restored", risk: "hard", verdict: restored.exitCode === 0 ? "green" : "red", detail: tail(restored.output) });
      gates.push({ name: "spec_unchanged", risk: "hard", verdict: digest(now) === item.digests.spec ? "green" : "red", detail: "tests digest" });
    }
  }
  if (cfg.profile !== "ts-code") {
    const lean = item.files.filter((f) => f.endsWith(".lean"));
    const text = new Map(await Promise.all(lean.map(async (f) => [f, await readText(worktree(state, item) + "/" + f).catch(() => "")] as const)));

    // A proof may not bring its own assumptions: no axiom, no sorry, no option that hides one.
    // The spec itself carries `sorry` by design; only what the prover adds is scanned.
    const written = lean.filter((f) => !f.startsWith("Spec/"));
    const violations = written.flatMap((f) => scanProof(f, text.get(f) ?? "", { allowNativeDecide: cfg.allowNativeDecide !== false, allowedOptions: ["maxHeartbeats"] }));
    // A proof is one module plus a check file: a folder of experiments is what a review cannot read.
    gates.push({ name: "files_budget", risk: "hard", verdict: written.length <= cfg.fileBudget.proof ? "green" : "red", detail: written.length + " file(s), budget " + cfg.fileBudget.proof });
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
    const axiomsOut = await sh("cd " + q(worktree(state, item)) + " && " + cfg.commands.checkFile + " " + q(audit), 300_000);
    await sh("rm -f " + q(worktree(state, item) + "/" + audit), 30_000);
    const axioms = checkAxioms(axiomsOut.output, cfg.axioms);
    gates.push({ name: "axioms", risk: "hard", verdict: axioms.ok ? "green" : "red", detail: axioms.unexpected.length > 0 ? "unexpected: " + axioms.unexpected.join(", ") : proved.length + " theorem(s) clean" });
  }
  record(item, gates);
  const red = hardRed(gates);
  if (red) {
    // A second sample in the same tick costs one agent run; a red gate that goes back to the scheduler
    // costs the whole tick plus an escalation slot. Reset the tree and try again while attempts remain.
    const tried = Number(item.digests.proofTries ?? "0") + 1;
    item.digests.proofTries = String(tried);
    if (tried < cfg.proofAttempts) {
      const dir = q(worktree(state, item));
      await sh("git -C " + dir + " checkout -- . && git -C " + dir + " clean -fdq", 60_000);
      item.lastFailure = red.name + ": " + red.detail;
      return stageProof(state, cfg, home, item);
    }
    item.digests.proofTries = "0";
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "proof gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.digests.proofTries = "0";
  await commit(state, item, "proof(" + item.id + "): " + item.title);
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "proof green"), questions: [], nextTick: true };
}

/** antiTamper stage. */
export async function stageAntiTamper(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const vars = gateVars(state, item, cfg);
  const gates = await stageGates(cfg.profile, "antiTamper", vars, cfg, state, item);
  // A report that cites a name the item never declared is a claim with nothing behind it.
  if (vars.paperFiles.length > 0) {
    const read = (f: string) => readText(worktree(state, item) + "/" + f).catch(() => "");
    const tex = (await Promise.all(vars.paperFiles.map(read))).join("\n");
    const lean = (await Promise.all([...vars.specFiles, ...vars.proofFiles].map(read))).join("\n");
    const { refs, missing } = paperRefs(tex, lean);
    gates.unshift({ name: "paper_refs", risk: "hard", verdict: missing.length === 0 ? "green" : "red", detail: missing.length > 0 ? "missing: " + missing.join(", ") : refs.length + " reference(s)" });
  }
  record(item, gates);
  const red = hardRed(gates);
  if (red) {
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "anti-tamper red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "anti-tamper green"), questions: [], nextTick: true };
}
