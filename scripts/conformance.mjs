import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { STATUSES } from "../dist/shared/types.js";
import { EVENTS, apply } from "../dist/shared/transitions.js";

// Two implementations of one table: the TypeScript one that runs and the Lean one that is proved
// about. Rows are compared as text, in the same order on both sides. The lists of statuses and
// events are imported, never re-typed here, so a new stage shows up in the comparison by itself.
const LEFT_STEPS = [0, 1, 2];
const WALK_LENGTH = 12;
const WALKS = 40;

/** Same arithmetic as Pipe.Conformance.walkEvents: no random seed has to travel between languages. */
function walkEvents(k, length) {
  const out = [];
  for (let i = 0; i < length; i++) out.push(EVENTS[(k * 7 + i * 3 + k * i) % EVENTS.length]);
  return out;
}

/** The counter carries over between steps, exactly like Pipe.step. */
function step(state, event) {
  const out = apply({
    status: state.status,
    event,
    attemptsLeft: state.attempts,
    repeatedFailure: false,
  });
  return { status: out.status, attempts: out.attemptsLeft === undefined ? state.attempts : out.attemptsLeft };
}

const tsRows = [];
for (const status of STATUSES) {
  for (const event of EVENTS) {
    for (const attemptsLeft of LEFT_STEPS) {
      for (const repeatedFailure of [false, true]) {
        const out = apply({
          status,
          event,
          attemptsLeft,
          repeatedFailure,
          resumeTo: event === "resume" ? "proof" : undefined,
        });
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
console.log(`conformance ok: ${tsRows.length} rows (${walks} walks), TypeScript and Lean agree`);
