// One stage of one item. Every function here is pure dispatch: state in, state out, no scheduler.
import type { Config } from "../../shared/config.js";
import type { GateResult, Item, RunState, TickOutput } from "../../shared/types.js";
import { testsRan } from "../../shared/gates.js";
import { allDone, answerQuestion, assumed, absorbQuestions, branchOf, checkAxioms, checkProbes, changeVerdict, changed, commit, digest, event, extractTheorems, findAxioms, findSorry, gateVars, hardRed, isLocalLean, layout, loadConfig, loadState, modified, move, openQuestions, overlaps, parseStatus, prompt, promptBody, q, readText, readyBatch, record, remote, remoteDir, repairClaims, reportLine, retryItem, rewritten, runGate, saveState, scanProof, selftest, sh, slug, specVerdict, stageGates, START, SLACK_MS, stepItem, tail, theoremNames, wireSpec, worktree, writeText } from "../runtime.js";

/** codeReview stage. */
export async function stageCodeReview(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const diff = await sh("git -C " + q(worktree(state, item)) + " diff " + q(state.baseRef) + " --stat=200", 120_000);
  const verdict = await changeVerdict(state, cfg, item, diff.output);
  record(item, [
    { name: "review_scope", risk: "soft", verdict: verdict.outOfScope ? "red" : "green", detail: "outOfScope=" + verdict.outOfScope + " " + verdict.note },
    // Soft on purpose: a model opinion may not outrank git evidence. Tests that were restored byte for
    // byte (spec_restored, spec_unchanged) cannot have been weakened, whatever the reviewer believes.
    { name: "review_cheat", risk: "soft", verdict: verdict.weakened ? "red" : "green", detail: "weakened=" + verdict.weakened },
  ]);
  // A test command that exits zero without running a test is the vacuous green this gate exists for.
  // Unknown runners print no count: absent evidence is not a red gate, only a reported zero is.
  if (cfg.profile === "ts-code" && item.gates.test) {
    const counted = testsRan(item.gates.test.detail);
    record(item, [{ name: "tests_ran", risk: "hard", verdict: counted.verdict, detail: counted.detail }]);
  }
  const hardNames = ["build", "typecheck", "test", "tests_ran", "spec_restored", "spec_unchanged", "probe_not_trivial", "axioms", "anchors", "review_cheat"];
  const red = hardNames.map((n) => item.gates[n]).find((g) => g !== undefined && g.risk === "hard" && g.verdict === "red");
  if (red) {
    move(state, item, "fail", red.name + ": " + red.detail);
    return { status: "progress", report: reportLine(state, item, "code review red: " + red.name), questions: openQuestions(state), nextTick: item.status !== "escalated" };
  }
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "code review approved"), questions: [], nextTick: true };
}

/** merge stage. */
export async function stageMerge(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  const vars = gateVars(state, item, cfg);
  const repo = state.repo;
  // -c identity: a bare repo or a fresh server has no user.name, and merge refuses to commit without it.
  // An agent with an unconfined shell can leave its own edits in the main checkout; git then refuses
  // the merge for files the merge would overwrite. Those files are the item's own, so the branch wins.
  const dirt = parseStatus((await sh("git -C " + q(repo) + " status --porcelain -uall", 60_000)).output);
  const restore = dirt.filter((f) => item.files.includes(f));
  if (restore.length > 0) {
    // One file at a time: checkout refuses the whole pathspec when any one of them is untracked, so a
    // combined call left the tracked half modified and the merge failed for a reason nobody could read.
    for (const f of restore) {
      await sh("git -C " + q(repo) + " checkout -- " + q(f) + " 2>/dev/null; git -C " + q(repo) + " clean -fdq -- " + q(f) + " 2>/dev/null");
    }
    const left = parseStatus((await sh("git -C " + q(repo) + " status --porcelain -uall", 60_000)).output).filter((f) => restore.includes(f));
    record(item, [{ name: "repo_dirty_restored", risk: left.length === 0 ? "soft" : "hard", verdict: left.length === 0 ? "green" : "red", detail: left.length === 0 ? restore.join(", ") : "still dirty: " + left.join(", ") }]);
    if (left.length > 0) {
      move(state, item, "fail", "the main checkout still holds the item's files: " + left.join(", "));
      return { status: "progress", report: reportLine(state, item, "main checkout is dirty"), questions: openQuestions(state), nextTick: item.status !== "escalated" };
    }
  }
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
    // When no file is unmerged, git refused for another reason: its own words are the only evidence.
    const why = tail(merged.output, 3).replace(/\s+/g, " ").slice(0, 200);
    move(state, item, "fail", files ? "merge conflict: " + files : "merge refused: " + why);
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

/** postMerge stage. */
export async function stagePostMerge(state: RunState, cfg: Config, home: string, item: Item): Promise<TickOutput> {
  // A finished item leaves nothing behind: the branch is merged, so the checkout is only disk.
  if (!cfg.keepWorktrees) {
    await sh("git -C " + q(state.repo) + " worktree remove --force " + q(worktree(state, item)), 120_000);
    await sh("git -C " + q(state.repo) + " branch -D " + q(branchOf(state, item)), 60_000);
    // The run's own directory is only a container; without this the parent shells pile up.
    await sh("rmdir " + q(worktree(state, item).replace(/\/[^/]+$/, "")) + " 2>/dev/null || true", 15_000);
  }
  move(state, item, "advance");
  return { status: "progress", report: reportLine(state, item, "done"), questions: [], nextTick: true };
}
