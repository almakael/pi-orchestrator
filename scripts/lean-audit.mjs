import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

// A theorem proved with `sorry` builds green and proves nothing. This audit is the only thing that
// separates "checked" from "looks checked", so it fails on the warning and on the axiom itself.
const leanDir = fileURLToPath(new URL("../lean", import.meta.url));
const proofsPath = fileURLToPath(new URL("../lean/Pipe/Proofs.lean", import.meta.url));

// Lean 4.36 prints: declaration uses `sorry` (backticks), so match any quoting.
const build = execFileSync("lake", ["build"], { cwd: leanDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
if (/declaration uses\s+[`'"]sorry[`'"]/.test(build)) {
  console.error("lean audit: a declaration in lean/ uses sorry");
  console.error(build.split("\n").filter((l) => l.includes("sorry")).join("\n"));
  process.exit(1);
}

const names = [...readFileSync(proofsPath, "utf8").matchAll(/^theorem\s+(\w+)/gm)].map((m) => m[1]);
if (names.length === 0) {
  console.error("lean audit: no theorems found in Pipe/Proofs.lean");
  process.exit(1);
}

const probe = `${leanDir}/.axioms.lean`;
writeFileSync(probe, "import Pipe.Proofs\n\n" + names.map((n) => `#print axioms Pipe.${n}`).join("\n") + "\n");
try {
  let out;
  try {
    out = execFileSync("lake", ["env", "lean", ".axioms.lean"], {
      cwd: leanDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    console.error("lean audit: could not print axioms, the probe failed");
    console.error(String(err.stdout ?? err.message).split("\n").slice(0, 5).join("\n"));
    process.exit(1);
  }
  if (/sorryAx/.test(out)) {
    console.error("lean audit: some theorem depends on sorryAx");
    console.error(out.split("\n").filter((l) => l.includes("sorryAx")).join("\n"));
    process.exit(1);
  }
  console.log(`lean audit ok: ${names.length} theorems, no sorry, no sorryAx`);
} finally {
  rmSync(probe, { force: true });
}
