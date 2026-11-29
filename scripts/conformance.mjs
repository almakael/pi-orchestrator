import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { apply } from "../dist/shared/transitions.js";

// The TypeScript table and the Lean table must agree on every input, or the proofs are about a
// different machine than the one that runs. Rows are compared as text, one line per input.
const statuses = [
  "new", "spec", "specReview", "proof", "antiTamper", "codeReview", "merge", "postMerge",
  "done", "escalated", "blocked", "failed", "cancelled",
];
const events = ["advance", "fail", "escalate", "block", "cancel", "resume"];

const tsRows = [];
for (const status of statuses) {
  for (const event of events) {
    for (const attemptsLeft of [0, 1, 2]) {
      for (const repeatedFailure of [false, true]) {
        const out = apply({
          status,
          event,
          attemptsLeft,
          repeatedFailure,
          resumeTo: event === "resume" ? "proof" : undefined,
        });
        const left = out.attemptsLeft === undefined ? "-" : String(out.attemptsLeft);
        tsRows.push(`${status}|${event}|${attemptsLeft}|${repeatedFailure} -> ${out.status}|${left}`);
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
console.log(`conformance ok: ${tsRows.length} rows, TypeScript and Lean agree`);
