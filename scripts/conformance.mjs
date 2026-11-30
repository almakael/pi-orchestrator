import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Compile the TypeScript side first, then import it: a stale dist would compare old code, the same
// trap as a stale .olean on the Lean side. Imports are dynamic for exactly that reason.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] });
const { STATUSES } = await import("../dist/shared/types.js");
const { EVENTS, apply } = await import("../dist/shared/transitions.js");
const { stepItem, retryCore, overlaps, sharedClaims, repairClaims, readyBatch } = await import("../dist/shared/state-core.js");

// Two implementations of one machine: the TypeScript one that runs and the Lean one that is proved
// about. Rows are compared as text in the same order on both sides. The status and event lists are
// imported, never re-typed, so a new stage appears in the comparison by itself.
const LEFT_STEPS = [0, 1, 2];
const WALK_LENGTH = 12;
const WALKS = 40;
const LIMITS = { spec: 2, specReview: 2, proof: 3, codeReview: 2 };

/** Same arithmetic as Pipe.Conformance.walkEvents: no random seed has to travel between languages. */
function walkEvents(k, length) {
  const out = [];
  for (let i = 0; i < length; i++) out.push(EVENTS[(k * 7 + i * 3 + k * i) % EVENTS.length]);
  return out;
}

/** The counter carries over between steps, exactly like Pipe.step. */
function step(state, event) {
  const out = apply({ status: state.status, event, attemptsLeft: state.attempts, repeatedFailure: false });
  return { status: out.status, attempts: out.attemptsLeft === undefined ? state.attempts : out.attemptsLeft };
}

const counterFor = (status) =>
  status === "spec" ? "spec" : status === "specReview" ? "specReview" : status === "codeReview" ? "codeReview" : "proof";

const tsRows = [];
for (const status of STATUSES) {
  for (const event of EVENTS) {
    for (const attemptsLeft of LEFT_STEPS) {
      for (const repeatedFailure of [false, true]) {
        const out = apply({ status, event, attemptsLeft, repeatedFailure, resumeTo: event === "resume" ? "proof" : undefined });
        const left = out.attemptsLeft === undefined ? "-" : String(out.attemptsLeft);
        tsRows.push(`one|${status}|${event}|${attemptsLeft}|${repeatedFailure} -> ${out.status}|${left}`);
      }
    }
  }
}
for (const status of STATUSES) {
  for (const attempts of LEFT_STEPS) {
    for (let k = 0; k < WALKS; k++) {
      const fin = walkEvents(k, WALK_LENGTH).reduce(step, { status, attempts });
      tsRows.push(`walk|${status}|${attempts}|${k} -> ${fin.status}|${fin.attempts}`);
    }
  }
}
const failedAtGrid = [null, "spec", "proof", "done"];
const optStatus = (s) => (s === null || s === undefined ? "-" : s);
for (const status of STATUSES) {
  for (const event of ["advance", "fail"]) {
    for (const used of [0, 1, 2, 3]) {
      for (const last of [null, "boom", "other"]) {
        for (const failedAt of failedAtGrid) {
          const attempts = { spec: 0, specReview: 0, proof: 0, codeReview: 0 };
          attempts[counterFor(status)] = used;
          const failure = event === "fail" ? "boom" : null;
          const repeated = failure !== null && last === failure;
          const out = stepItem({ status, attempts, lastFailure: last, blockedBy: [], failedAt: failedAt ?? undefined }, event, repeated, failure, LIMITS);
          const a = out.attempts;
          tsRows.push(
            `item|${status}|${event}|${used}|${last === null ? "null" : last}|${optStatus(failedAt)} -> ${out.status}|` +
              `${a.spec},${a.specReview},${a.proof},${a.codeReview}|${out.lastFailure === null ? "null" : out.lastFailure}|` +
              `${out.blockedBy.length}|${optStatus(out.failedAt)}`,
          );
        }
      }
    }
  }
}
// Same enumeration as Pipe.Conformance.main: statuses, failedAt, old hint, new hint.
const hintText = (h) => (h === null || h === undefined ? "-" : h);
for (const status of STATUSES) {
  for (const failedAt of failedAtGrid) {
    for (const oldHint of [null, "old"]) {
      for (const hint of [null, "omega"]) {
        const item = {
          status,
          attempts: { spec: 0, specReview: 0, proof: 0, codeReview: 0 },
          lastFailure: null,
          blockedBy: [],
          failedAt: failedAt ?? undefined,
          hint: oldHint ?? undefined,
        };
        const head = `retry|${status}|${optStatus(failedAt)}|${hintText(oldHint)}|${hintText(hint)}`;
        const out = retryCore(item, hint ?? "");
        if (out === null) {
          tsRows.push(head + " -> -");
        } else {
          const a = out.attempts;
          tsRows.push(
            head + ` -> ${out.status}|${a.spec},${a.specReview},${a.proof},${a.codeReview}|${hintText(out.hint ?? null)}`,
          );
        }
      }
    }
  }
}

const claimGrid = [["Spec/A.lean"], ["Spec/A.lean", "Demo/Basic.lean"], ["Demo/Basic.lean", "Spec/"]];
const plans = [
  [{ id: "a", files: ["Spec/A.lean"] }, { id: "b", files: ["Demo/Basic.lean"] }],
  [{ id: "a", files: ["Spec/A.lean"] }, { id: "b", files: ["Spec/A.lean", "Demo/Basic.lean"] }],
  [{ id: "a", files: ["Spec/"] }, { id: "b", files: ["Spec/"] }],
];
const join = (xs) => xs.join(",");
const planText = (items) => items.map((it) => it.id + ":" + join(it.files)).join(";");
for (const a of claimGrid) for (const b of claimGrid) tsRows.push(`ov|${join(a)}|${join(b)} -> ${join(overlaps(a, b))}`);
for (const plan of plans) {
  const shared = sharedClaims(plan);
  tsRows.push(`sh|${planText(plan)} -> ${shared.map((s) => s.path + ":" + join(s.ids)).join(";")}`);
  tsRows.push(`rp|${planText(plan)} -> ${planText(repairClaims(plan).items)}`);
}

// Same enumeration as Pipe.Conformance.main: statuses, parks, limits, in that nesting.
const batchStatuses = ["new", "spec", "specReview", "merge", "postMerge", "done", "escalated"];
const batchParks = [[], [0], [1]];
for (const a of batchStatuses) {
  for (const b of batchStatuses) {
    for (const c of batchStatuses) {
      const statuses = [a, b, c];
      const items = statuses.map((status, i) => ({ id: String(i), status }));
      for (const park of batchParks) {
        for (const limit of [1, 2, 4]) {
          const ids = readyBatch(items, park.map(String), limit).map((x) => x.id);
          tsRows.push(`batch|${statuses.join(",")}|${park.join(",")}|${limit} -> ${ids.length ? ids.join(",") : "-"}`);
        }
      }
    }
  }
}

const leanDir = fileURLToPath(new URL("../lean", import.meta.url));
// Build first: --run imports Pipe.Model from the .olean, so a stale build would compare old code.
execFileSync("lake", ["build"], { cwd: leanDir, stdio: ["ignore", "ignore", "inherit"] });
const leanRows = execFileSync("lake", ["env", "lean", "--run", "Pipe/Conformance.lean"], {
  cwd: leanDir,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
})
  .trim()
  .split("\n");

if (leanRows.length !== tsRows.length) {
  console.error(`conformance: ${tsRows.length} TS rows vs ${leanRows.length} Lean rows`);
  process.exit(1);
}
const bad = tsRows.map((row, i) => ({ row, lean: leanRows[i] })).filter((d) => d.row !== d.lean);
if (bad.length > 0) {
  console.error(`conformance: ${bad.length} disagreeing rows`);
  for (const d of bad.slice(0, 10)) console.error(`  ts:   ${d.row}\n  lean: ${d.lean}`);
  process.exit(1);
}
const walks = tsRows.filter((r) => r.startsWith("walk|")).length;
const items = tsRows.filter((r) => r.startsWith("item|")).length;
console.log(`conformance ok: ${tsRows.length} rows (${walks} walks, ${items} item steps), TypeScript and Lean agree`);
