import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Option B from the Thales discussion: a ratchet, not a gate. These modules are the ones we intend to
// formalize, so they must not drift further from what Thales can read. The baseline is the set of
// problems we already accept; a new one fails, a disappeared one is an improvement you commit with
// --update. A ratchet that can never fail would be decoration, so this one records real diagnostics.
const GUARDED = ["src/shared/transitions.ts", "src/shared/state-core.ts"];
const BASELINE = fileURLToPath(new URL("../lean/subset-baseline.json", import.meta.url));
const THALES = process.env.THALES_BIN ?? `${process.env.HOME ?? "/home/almakael"}/thales/.lake/build/bin/thales`;

if (!existsSync(THALES)) {
  console.log(`subset guard: thales is not installed at ${THALES}, skipped`);
  process.exit(0);
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Diagnostic keys without file or line numbers: stable across edits, specific about the problem. */
function diagnostics(file) {
  let out = "";
  try {
    out = execFileSync(THALES, ["--no-emit", file], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    out = String(err.stdout ?? "") + String(err.stderr ?? "");
  }
  const keys = new Set();
  for (const line of out.split("\n")) {
    const m = /^\S+\.ts\(\d+,\d+\):\s*(error\s+)?(TH\d{4}|TS\d{4}):\s*(.*)$/.exec(line.trim());
    if (m) keys.add(`${m[2]} ${m[3].slice(0, 60)}`);
    else if (/^Parse error:/.test(line)) keys.add(line.slice(0, 80));
  }
  return [...keys].sort();
}

const current = Object.fromEntries(GUARDED.map((f) => [f, diagnostics(f)]));
if (process.argv.includes("--update")) {
  writeFileSync(BASELINE, JSON.stringify(current, null, 2) + "\n");
  const total = Object.values(current).flat().length;
  console.log(`subset guard: baseline written, ${total} distinct diagnostics`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
let failed = false;
for (const file of GUARDED) {
  const before = new Set(baseline[file] ?? []);
  const now = current[file] ?? [];
  const added = now.filter((d) => !before.has(d));
  const gone = [...before].filter((d) => !now.includes(d));
  if (added.length > 0) {
    failed = true;
    console.error(`subset guard: ${file} moved further out of the subset`);
    for (const d of added.slice(0, 10)) console.error(`  + ${d}`);
  }
  if (gone.length > 0) console.log(`subset guard: ${file} improved (${gone.length} gone), run npm run -s subset -- --update`);
}
if (failed) process.exit(1);
console.log(`subset guard ok: ${GUARDED.length} files, no new Thales diagnostics`);
