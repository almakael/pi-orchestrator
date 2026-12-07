// One stage of one item. Every function here is pure dispatch: state in, state out, no scheduler.
import type { Config } from "../../shared/config.js";
import type { GateResult, Item, RunState, TickOutput } from "../../shared/types.js";
import { CONTRADICTION, citedKeys, reportArtifacts, reportNumbers, reportWork, repoMap, runAgent, question, agentDown, allDone, answerQuestion, assumed, logAgent, relativePath, absorbQuestions, branchOf, checkAxioms, checkProbes, changeVerdict, changed, commit, digest, event, extractTheorems, findAxioms, findSorry, gateVars, hardRed, layout, loadConfig, loadState, modified, move, openQuestions, overlaps, parseStatus, prompt, promptBody, q, readText, readyBatch, record, repairClaims, reportLine, retryItem, rewritten, runGate, saveState, scanProof, selftest, sh, slug, specVerdict, stageGates, START, SLACK_MS, stepItem, tail, theoremNames, wireSpec, worktree, writeText } from "../runtime.js";

/**
 * The TypeScript spec stage: tests are the specification. There is no probe, no anchors and no Lean
 * wiring here — the item is owned by the test files it declares, and the proof stage may not touch them.
 */
async function stageSpecTs(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const dir = worktree(state, item);
  const tpl = await prompt(home, "spec-ts");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, files: item.files.join(", "), hint: item.hint ?? "", failure: item.lastFailure ?? "", map: await repoMap(dir) }),
    name: "spec-" + item.id,
    model: cfg.model.spec,
    tools: ["read", "grep", "find", "ls", "write", "edit"],
    writableRoots: [dir],
    shell: "unconfined",
    cwd: dir,
    timeoutMs: cfg.agentTimeoutMs,
    schema: {
      type: "object",
      required: ["specFiles"],
      additionalProperties: false,
      properties: {
        specFiles: { type: "array", minItems: 1, items: { type: "string" } },
        questions: { type: "array", items: { type: "string" } },
      },
    },
  });
  const value = result.value as { specFiles?: string[]; questions?: string[] } | undefined;
  if (result.status !== "completed" || !value?.specFiles?.length) {
    const down = agentDown(state, item, "spec", String(result.error ?? result.status));
    if (!down.charge) return { status: "progress", report: reportLine(state, item, down.error), questions: [], nextTick: true };
    move(state, item, "fail", "spec agent failed: " + (result.error ?? result.status));
    return { status: "progress", report: reportLine(state, item, "spec agent failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.transportRetries = 0;
  const named = value.specFiles.map((f) => relativePath(dir, f)).filter((f): f is string => f !== null);
  const strays = (await changed(state, item)).filter((f) => !named.includes(f));
  if (strays.length > 0) {
    await sh("git -C " + q(dir) + " checkout -- " + strays.map(q).join(" ") + " 2>/dev/null; git -C " + q(dir) + " clean -fdq -- " + strays.map(q).join(" "), 60_000);
  }
  item.files = [...new Set([...named, ...item.files.filter((f) => named.includes(f))])].sort();
  // A declared file that already sat on the base ref is not a new specification: only the cases it
  // did not have there count, so re-declaring an existing test file cannot pass a spec that adds nothing.
  const declared = await Promise.all(
    named.map(async (f) => {
      const text = await readText(dir + "/" + f).catch(() => "");
      const base = await sh("git -C " + q(dir) + " show " + q(state.baseRef + ":" + f), 60_000);
      const cases = countCases(text);
      return { text, cases, added: Math.max(0, cases - countCases(base.output)) };
    }),
  );
  const source = declared.map((d) => d.text).join("\n");
  const cases = declared.reduce((n, d) => n + d.cases, 0);
  const added = declared.reduce((n, d) => n + d.added, 0);
  // The spec's own words are the only signal: asking the agent "is this contradictory?" made it answer
  // yes to eight ordinary tasks out of ten. A spec that silently picks one branch of a self-contradiction
  // merges a guess into main, and no test can see that, so the admission in its comment is what we read.
  const contradictory = CONTRADICTION.test(source);
  // Tests that already pass prove nothing: the spec must be red before the implementation exists,
  // exactly like a Lean probe that compiles. One test run at spec time is the cheapest honest check.
  const before = await sh("cd " + q(dir) + " && " + cfg.commands.localTest, 300_000);
  // A test the project never compiles passes without any code, which reads as a vacuous spec. The
  // tsconfig decides what the build sees; a file outside it cannot be the specification of anything.
  const compiled = await compiledByProject(dir, named);
  const gates: GateResult[] = [
    { name: "files_declared", risk: "hard", verdict: named.length === value.specFiles.length ? "green" : "red", detail: named.join(", ") },
    { name: "files_budget", risk: "hard", verdict: item.files.length <= cfg.fileBudget.spec ? "green" : "red", detail: item.files.length + " file(s), budget " + cfg.fileBudget.spec },
    { name: "tests_present", risk: "hard", verdict: added >= 3 ? "green" : "red", detail: added + " new test case(s), need 3" + (added === 0 && cases > 0 ? ": the declared file(s) already hold " + cases + " case(s) on " + state.baseRef : "") },
    { name: "spec_fails_before_proof", risk: "hard", verdict: before.exitCode === 0 ? "red" : "green", detail: before.exitCode === 0 ? "tests pass without the code" : "tests are red as they should be" },
    { name: "files_owned", risk: "soft", verdict: strays.length === 0 ? "green" : "red", detail: strays.join(", ") },
    // One compiled spec file is enough: a second test under a directory the build ignores is extra
    // evidence, not a reason to call the specification vacuous.
    { name: "files_compiled", risk: "soft", verdict: compiled.outside.length < named.length ? "green" : "red", detail: compiled.outside.length === 0 ? compiled.note : (compiled.outside.length < named.length ? "built: " + named.filter((f) => !compiled.outside.includes(f)).join(", ") : "nothing built by the project") },
  ];
  record(item, gates);
  if (contradictory) {
    await question(state, item, "The requirement contradicts itself: " + item.title + ". Which reading is correct?", null);
    return { status: "waiting_human", report: reportLine(state, item, "requirement contradicts itself, waiting for a person"), questions: openQuestions(state), nextTick: false };
  }
  const blocked = await absorbQuestions(state, item, cfg, value.questions ?? []);
  const red = hardRed(gates);
  if (red) {
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "spec gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" && !blocked };
  }
  if (blocked) {
    return { status: "waiting_human", report: reportLine(state, item, "spec needs answers"), questions: openQuestions(state), nextTick: false };
  }
  const c = await commit(state, item, "spec(" + item.id + "): " + item.title);
  // A commit that did not happen leaves HEAD at the base branch: the proof stage would then "restore"
  // the untouched base file and call the spec tampered. Fail here, where the cause is still visible.
  if (!c.ok) {
    record(item, [{ name: "spec_committed", risk: "hard", verdict: "red", detail: c.detail || "git commit did nothing" }]);
    move(state, item, "fail", "spec commit failed: " + (c.detail || "nothing to commit"));
    return { status: "progress", report: reportLine(state, item, "spec commit failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.digests.spec = digest(source);
  item.digests.specCommit = c.sha;
  item.digests.specFiles = JSON.stringify(named);
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "spec green, " + added + " new test case(s)"), questions: [], nextTick: true };
}

/** The test cases a spec file declares: one per test()/it() call. */
const countCases = (text: string): number => (text.match(/\b(test|it)\s*\(/g) ?? []).length;

/**
 * Which declared files the project's own build actually sees. A tsconfig `include` is a list of
 * directory prefixes in practice; a file outside them never reaches the compiler, so `npm test`
 * passes with no implementation and the spec proves nothing.
 */
async function compiledByProject(dir: string, files: string[]): Promise<{ outside: string[]; note: string }> {
  const raw = await readText(dir + "/tsconfig.json").catch(() => "");
  if (raw === "") return { outside: [], note: "no tsconfig.json to check" };
  let include: string[] = [];
  try {
    const parsed = JSON.parse(raw) as { include?: unknown; files?: unknown };
    include = Array.isArray(parsed.include) ? parsed.include.filter((x): x is string => typeof x === "string") : [];
    if (include.length === 0 && Array.isArray(parsed.files)) include = parsed.files.filter((x): x is string => typeof x === "string");
  } catch {
    return { outside: [], note: "tsconfig.json did not parse" };
  }
  if (include.length === 0) return { outside: [], note: "tsconfig lists no include" };
  const roots = include.map((g) => g.replace(/\/+$/, "").replace(/\/\*\*.*$/, "").replace(/\/\*.*$/, ""));
  const outside = files.filter((f) => !roots.some((r) => r === "" || f === r || f.startsWith(r + "/")));
  return { outside, note: "inside " + roots.join(", ") };
}

interface Brief { hypothesis: string; anchors: string[] }

/**
 * The numeric scout: shell in a scratch directory, no write access to the repo, and only anchors as
 * its output. A number the kernel cannot re-check is not evidence, so anchors are the whole contract.
 */
async function scout(state: RunState, cfg: Config, home: string, item: Item): Promise<Brief | null> {
  const scratch = state.repo + "/.pi/pipe/runs/" + state.run + "/scratch/" + slug(item.id);
  await sh("mkdir -p " + q(scratch), 15_000);
  const tpl = await prompt(home, "hypothesis");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title }),
    name: "hypothesis-" + item.id,
    model: cfg.model.spec,
    tools: ["read", "write", "edit", "bash", "ls", "grep", "find"],
    writableRoots: [scratch],
    shell: "unconfined",
    cwd: scratch,
    timeoutMs: Math.min(cfg.agentTimeoutMs, 5 * 60 * 1000),
    schema: {
      type: "object",
      required: ["hypothesis", "anchors"],
      additionalProperties: false,
      properties: {
        hypothesis: { type: "string" },
        anchors: { type: "array", maxItems: 5, items: { type: "string" } },
      },
    },
  });
  await logAgent(state.repo + "/.pi/pipe/runs/" + state.run, "hypothesis", item, result, { scratch });
  const value = result.value as { hypothesis?: string; anchors?: string[] } | undefined;
  if (result.status !== "completed" || !value?.hypothesis) return null;
  const proposed = (value.anchors ?? []).map((a) => a.trim()).filter(Boolean);
  // A scout writes anchors it has not compiled; only the ones the kernel accepts are imposed on the spec.
  const kept: string[] = [];
  for (const anchor of proposed) {
    const file = "PipeScout" + item.id.replace(/[^A-Za-z0-9]/g, "") + ".lean";
    // The scout may pack several commands (and its own imports) into one anchor: imports must come
    // first, so they are stripped and Mathlib is imported once for every check.
    const body = anchor.split("\n").filter((l) => !/^\s*import\s/.test(l)).join("\n").trim();
    await writeText(worktree(state, item) + "/" + file, "import Mathlib\n\n" + body + "\n");
    const out = await sh("cd " + q(worktree(state, item)) + " && " + cfg.commands.checkFile + " " + q(file), 180_000);
    await sh("rm -f " + q(worktree(state, item) + "/" + file), 15_000);
    if (out.exitCode === 0) kept.push(anchor);
    else item.digests.droppedAnchors = (item.digests.droppedAnchors ?? "") + anchor + "\n";
  }
  return { hypothesis: value.hypothesis, anchors: kept };
}

/**
 * The report spec stage is the computing half of the item: run.sh, numbers.json, one figure per claim
 * and a note that names the quantity, the tolerance and the seed. The writing half is the proof stage,
 * and the digest of run.sh + numbers.json is what keeps the artefacts out of the writer's hands.
 */
async function stageSpecReport(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const dir = worktree(state, item);
  const work = reportWork(item.id);
  const tpl = await prompt(home, "evidence");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, files: item.files.join(", "), work, seed: String(cfg.report.seed), hint: item.hint ?? "", failure: item.lastFailure ?? "", map: await repoMap(dir) }),
    name: "evidence-" + item.id,
    model: cfg.model.prover,
    // A shell is the point of this stage: the pipeline reruns run.sh afterwards, so the numbers have to
    // come out of a script that actually ran, not out of prose that looks like one.
    tools: ["read", "grep", "find", "ls", "write", "edit", "bash"],
    writableRoots: [dir],
    shell: "unconfined",
    cwd: dir,
    timeoutMs: cfg.agentTimeoutMs,
  });
  if (result.status !== "completed") {
    const down = agentDown(state, item, "spec", String(result.error ?? result.status));
    if (!down.charge) return { status: "progress", report: reportLine(state, item, down.error), questions: [], nextTick: true };
    move(state, item, "fail", "evidence agent failed: " + (result.error ?? result.status));
    return { status: "progress", report: reportLine(state, item, "evidence agent failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.transportRetries = 0;
  const written = await changed(state, item);
  item.files = [...new Set([...item.files, ...written])].sort();
  item.lastReply = String((result as { text?: string }).text ?? "").slice(0, 2000);
  if (written.length === 0) {
    move(state, item, "fail", "the evidence agent wrote nothing");
    return { status: "progress", report: reportLine(state, item, "evidence agent wrote nothing"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  const gates = await stageGates(cfg.profile, "spec", gateVars(state, item, cfg), cfg, state, item);
  record(item, gates);
  const red = hardRed(gates);
  if (red) {
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "evidence gate red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  const c = await commit(state, item, "evidence(" + item.id + "): " + item.title);
  // A commit that did not happen leaves the writing stage without an evidence commit to restore from.
  if (!c.ok) {
    record(item, [{ name: "evidence_committed", risk: "hard", verdict: "red", detail: c.detail || "git commit did nothing" }]);
    move(state, item, "fail", "evidence commit failed: " + (c.detail || "nothing to commit"));
    return { status: "progress", report: reportLine(state, item, "evidence commit failed"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  item.digests.spec = digest(await reportArtifacts(dir, work));
  item.digests.specCommit = c.sha;
  item.digests.specFiles = JSON.stringify([work + "/run.sh", work + "/numbers.json"]);
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "evidence green"), questions: [], nextTick: true };
}

/** spec stage. */
export async function stageSpec(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  // The scout hunts for compilable Lean anchors; a TypeScript item has none, so it would spend minutes
  // of shell exploration to produce nothing.
  if (cfg.profile === "ts-code") return stageSpecTs(state, cfg, home, item);
  // A report item has no Lean artifacts at all: its spec stage computes the numbers the report rests on.
  if (cfg.profile === "report") return stageSpecReport(state, cfg, home, item);
  // A numeric scout runs first and leaves anchors the spec must carry; it never writes to the repo.
  let anchorsRequired: string[] = [];
  if (cfg.hypothesis.enabled && !item.digests.hypothesis) {
    const brief = await scout(state, cfg, home, item);
    if (brief !== null) {
      item.digests.hypothesis = brief.hypothesis.slice(0, 500);
      item.digests.hypothesisAnchors = JSON.stringify(brief.anchors);
      anchorsRequired = brief.anchors;
    }
  } else if (cfg.hypothesis.enabled && item.digests.hypothesisAnchors) {
    anchorsRequired = JSON.parse(item.digests.hypothesisAnchors) as string[];
  }
  const tpl = await prompt(home, "spec");
  const result = await runAgent({
    task: promptBody(tpl, { requirement: state.requirement, item: item.title, files: item.files.join(", "), category: cfg.profile, hint: item.hint ?? "", failure: item.lastFailure ?? "", hypothesis: anchorsRequired.length > 0 ? "Hypothesis: " + item.digests.hypothesis + "\nAnchors that must appear verbatim in the anchors file:\n" + anchorsRequired.map((a) => "  " + a).join("\n") : "none" }),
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
    const down = agentDown(state, item, "spec", String(result.error ?? result.status));
    if (!down.charge) return { status: "progress", report: reportLine(state, item, down.error), questions: [], nextTick: true };
    move(state, item, "fail", "spec agent failed: " + (result.error ?? result.status));
    return { status: "progress", report: reportLine(state, item, "spec agent failed"), questions: openQuestions(state), nextTick: !("escalated" === item.status) };
  }
  item.transportRetries = 0;
  // The declared probe and anchors belong to the item too: an unchanged file is invisible to
  // git status, and without this a re-run over an already merged spec loses its probe.
  // The model answers with paths; an absolute one is outside the worktree and would make every
  // later read empty and the generated globs invalid, so it is named and refused here.
  const worktreeDir = worktree(state, item);
  const named = [...value.specFiles, value.probeFile, value.anchorsFile];
  const resolved = named.map((f) => relativePath(worktreeDir, f));
  const escaped = named.filter((_f, i) => resolved[i] === null);
  const specFiles = resolved.slice(0, value.specFiles.length).filter((f): f is string => f !== null);
  const probeFile = resolved[value.specFiles.length] ?? "";
  const anchorsFile = resolved[value.specFiles.length + 1] ?? "";
  item.files = [...new Set([...(await changed(state, item)), ...specFiles, probeFile, anchorsFile])]
    .filter(Boolean)
    .sort();
  const specLayout = layout(item.files);
  item.digests.anchorsPath = specLayout.anchors ?? "";
  item.digests.probeFile = specLayout.probe ?? "";
  const declared = escaped.length === 0 && specFiles.every((f) => item.files.includes(f));
  // Rewriting the item's own spec artifacts is normal on a re-run; rewriting anything else is not.
  const own = new Set([...specFiles, probeFile, anchorsFile]);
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
  const specSource = (await Promise.all(specFiles.map((f) => readText(worktreeDir + "/" + f).catch(() => "")))).join("\n");
  const probeSource = await readText(worktreeDir + "/" + probeFile).catch(() => "");
  const anchorsSource = await readText(worktreeDir + "/" + anchorsFile).catch(() => "");
  // The scout's anchors are the only part of its work that survives: a number that is not in the
  // anchors file was never checked, and an unverified number is exactly what this pipeline refuses.
  const flat = anchorsSource.replace(/\s+/g, " ");
  const missingAnchors = anchorsRequired.filter((a) => !flat.includes(a.replace(/\s+/g, " ")));
  const theorems = extractTheorems(specSource);
  const pure: GateResult[] = [
    { name: "statements_present", risk: "hard", verdict: theorems.length > 0 ? "green" : "red", detail: theorems.length + " statement(s)" },
    { name: "probe_matches", risk: "hard", verdict: checkProbes(specSource, probeSource).ok ? "green" : "red", detail: checkProbes(specSource, probeSource).problems.join("; ") },
    { name: "no_new_axiom", risk: "hard", verdict: findAxioms(specSource).length === 0 ? "green" : "red", detail: findAxioms(specSource).join("; ") },
    { name: "probe_declared", risk: "hard", verdict: specLayout.probe !== null ? "green" : "red", detail: specLayout.probe ?? "no Spec/<Name>.Probe.lean" },
    { name: "files_declared", risk: "hard", verdict: declared ? "green" : "red", detail: escaped.length > 0 ? "outside the worktree: " + escaped.join(", ") : declared ? "" : "agent named files it did not write" },
    { name: "files_disjoint", risk: "hard", verdict: outside.length === 0 ? "green" : "red", detail: outside.join(", ") },
    // Soft: the files were reverted above, so this is a note about the agent, not a blocker.
    { name: "files_owned", risk: "soft", verdict: strays.length === 0 ? "green" : "red", detail: strays.join(", ") },
    { name: "files_budget", risk: "hard", verdict: item.files.length <= cfg.fileBudget.spec ? "green" : "red", detail: item.files.length + " file(s), budget " + cfg.fileBudget.spec },
    { name: "hypothesis_anchors", risk: "hard", verdict: missingAnchors.length === 0 ? "green" : "red", detail: missingAnchors.length === 0 ? anchorsRequired.length + " anchor(s)" : "missing: " + missingAnchors.slice(0, 2).join(" | ") },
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

/** specReview stage. */
export async function stageSpecReview(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  // The reviewer judges Lean statements; for a TypeScript item the tests themselves are the spec and
  // the deterministic tests_present gate is the only check that can judge them without guessing.
  if (cfg.profile === "ts-code") {
    record(item, [{ name: "spec_review", risk: "soft", verdict: "green", detail: "skipped: tests are the spec" }]);
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "spec review skipped for ts-code"), questions: [], nextTick: true };
  }
  // A report has no statement to call too weak: what can be decided is that the evidence recorded a
  // number and that the text cites only numbers the evidence recorded. That is a check, not an opinion,
  // so it replaces the verdict here instead of joining it.
  if (cfg.profile === "report") {
    const dir = worktree(state, item);
    const numbers = reportNumbers(await readText(dir + "/" + reportWork(item.id) + "/numbers.json").catch(() => ""));
    const tex = await readText(dir + "/report/report.tex").catch(() => "");
    const unknown = numbers === null ? citedKeys(tex) : citedKeys(tex).filter((key) => !Object.prototype.hasOwnProperty.call(numbers, key));
    const gates: GateResult[] = [
      { name: "evidence_numbers", risk: "hard", verdict: numbers !== null && Object.keys(numbers).length > 0 ? "green" : "red", detail: numbers === null ? "the evidence produced no flat numbers.json" : Object.keys(numbers).length + " number(s)" },
      { name: "report_cites", risk: "hard", verdict: unknown.length === 0 ? "green" : "red", detail: unknown.length > 0 ? "not in numbers.json: " + unknown.slice(0, 3).join(", ") : tex === "" ? "no report/report.tex yet: the writing stage is gated on the same keys" : citedKeys(tex).length + " cited key(s)" },
    ];
    record(item, gates);
    const red = hardRed(gates);
    if (red) {
      move(state, item, "fail", red.name + ": " + red.detail);
      return { status: "progress", report: reportLine(state, item, "report review red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
    move(state, item, "advance");
    return { status: "progress", report: reportLine(state, item, "report evidence accepted"), questions: [], nextTick: true };
  }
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
