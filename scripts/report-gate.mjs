// The report profile's gates: the numbers, their reproduction, and the prose that cites them.
// Protocol: the last line of stdout is {"ok":bool,"detail":string} and the exit code stays 0, so the
// pipeline reads the verdict instead of guessing from a shell status.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const DEFAULT_RTOL = 1e-6;
const cwd = process.cwd();

// A miss is data, not a crash: it names the first piece that is wrong and stops there.
class Missing extends Error {}
const need = (ok, detail) => { if (!ok) throw new Missing(detail); };
const tail = (text, size = 300) => text.trim().slice(-size);
const verdict = (ok, detail) => process.stdout.write(JSON.stringify({ ok, detail: String(detail).slice(0, 500) }) + "\n");

/** work/<item>/, or the only directory under work/ when the caller did not name the item. */
function itemDir(item) {
  const work = join(cwd, "work");
  need(existsSync(work), "work/ is missing: a report item keeps its evidence in work/<item>/");
  if (item !== "") {
    const dir = join(work, item);
    need(existsSync(dir), "work/" + item + "/ is missing: a report item keeps its evidence in work/<item>/");
    return dir;
  }
  const dirs = readdirSync(work, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  need(dirs.length === 1, "work/ holds " + dirs.length + " item director(y/ies), so the gate needs an item id");
  return join(work, dirs[0]);
}

/** A flat {"key": number} file, or the first reason it is not one. */
function numbers(file, label) {
  need(existsSync(file), label + " is missing");
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Missing(label + " is not JSON: " + err.message);
  }
  need(raw !== null && typeof raw === "object" && !Array.isArray(raw), label + " is not a flat {key: number} object");
  for (const [key, value] of Object.entries(raw)) {
    need(typeof value === "number" && Number.isFinite(value), label + "." + key + " is not a finite number");
  }
  return raw;
}

function tolerances(file) {
  if (!existsSync(file)) return {};
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Missing("numbers.tolerance.json is not JSON: " + err.message);
  }
  need(raw !== null && typeof raw === "object" && !Array.isArray(raw), "numbers.tolerance.json is not a flat {key: rtol} object");
  for (const [key, value] of Object.entries(raw)) need(typeof value === "number" && value >= 0, "numbers.tolerance.json." + key + " is not a tolerance");
  return raw;
}

/** Relative comparison, with 0 == 0 as the only way two zeros can agree. */
const close = (a, b, rtol) => a === b || Math.abs(a - b) <= rtol * Math.max(Math.abs(a), Math.abs(b));

/** Every key of the recorded number that the rerun did not reproduce, first differences first. */
function differences(produced, recorded, rtol) {
  const out = [];
  for (const key of Object.keys(recorded)) {
    if (!(key in produced)) {
      out.push("missing key " + key);
      continue;
    }
    const limit = rtol[key] ?? DEFAULT_RTOL;
    if (!close(produced[key], recorded[key], limit)) {
      out.push(key + ": recorded " + recorded[key] + ", rerun " + produced[key] + " (rtol " + limit + ")");
    }
  }
  for (const key of Object.keys(produced)) if (!(key in recorded)) out.push("unrecorded key " + key);
  return out;
}

/** The item's own scripts, relative to it: the producer runs from a copy, so a path that only works at home is red. */
function sources(dir, root = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path, root));
    else if (/\.(py|mjs|js)$/.test(entry.name)) out.push(relative(root, path));
  }
  return out;
}

/**
 * What runs a producer: node for .mjs, and for .py the interpreter the item declares — $PY, or the
 * `python:` line of its spec.md — else `python`. A venv the project never names is not guessable.
 */
function interpreter(file, dir) {
  if (!file.endsWith(".py")) return process.execPath;
  if (process.env.PY) return process.env.PY;
  const note = join(dir, "spec.md");
  // The line may be a bolded list bullet ("- **python**: …"), so only the word python is fixed.
  const declared = existsSync(note) ? /^[^\w\n]*python\W*:\s*["']?([^"'\s]+)["']?/im.exec(readFileSync(note, "utf8")) : null;
  return declared ? declared[1] : "python";
}

/** A figure nobody can regenerate is not an artifact: the producer runs again and must write the file. */
function provenance(dir, name, seed) {
  const figures = join(cwd, "report", "figs");
  if (!existsSync(figures)) return "no report/figs/";
  const pdfs = readdirSync(figures).filter((f) => f.toLowerCase().endsWith(".pdf"));
  const files = sources(dir);
  const texts = files.map((file) => readFileSync(join(dir, file), "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "pipe-figs-"));
  try {
    for (const pdf of pdfs) {
      const stem = pdf.replace(/\.pdf$/i, "");
      const at = texts.findIndex((text) => text.includes(stem));
      need(at >= 0, "report/figs/" + pdf + " has no producer: no .py or .mjs under work/" + name + " mentions " + stem);
      // The figure is produced from the item alone, in a copy: a script that only works from the
      // project root, or that leaves an old figure in place, cannot pass here.
      const into = join(scratch, stem);
      cpSync(dir, into, { recursive: true });
      const out = join(scratch, stem + ".pdf");
      const run = spawnSync(interpreter(files[at], dir), [files[at]], {
        cwd: into,
        env: { ...process.env, FIG_OUT: out, SEED: String(seed) },
        encoding: "utf8",
        timeout: 900_000,
      });
      const output = (run.stdout ?? "") + (run.stderr ?? "");
      need(
        run.error === undefined && run.status === 0,
        "report/figs/" + pdf + ": " + files[at] + (run.error ? " could not start: " + run.error.message : " exited " + run.status + ": " + tail(output)),
      );
      // Byte equality is not the contract — a PDF carries its own timestamps — but a real plot is > 1 KiB.
      const size = existsSync(out) ? statSync(out).size : 0;
      need(size > 1024, "report/figs/" + pdf + ": " + files[at] + " produced " + size + " bytes at FIG_OUT, need more than 1024");
    }
    return pdfs.length + " figure(s) regenerated";
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The script is the evidence, so it runs in a copy with the seed the pipeline chose. */
function rerun(dir, into, seed) {
  cpSync(dir, into, { recursive: true });
  // The recorded copy is not proof of a rerun: delete it, so a script that writes nothing is red.
  rmSync(join(into, "numbers.json"), { force: true });
  const run = spawnSync("sh", ["run.sh"], { cwd: into, env: { ...process.env, SEED: String(seed) }, encoding: "utf8", timeout: 900_000 });
  const output = (run.stdout ?? "") + (run.stderr ?? "");
  need(run.status === 0, "run.sh failed with SEED=" + seed + " (exit " + run.status + "): " + tail(output));
  return numbers(join(into, "numbers.json"), "the rerun's numbers.json");
}

function spec(item) {
  const dir = itemDir(item);
  const label = "work/" + basename(dir);
  need(existsSync(join(dir, "run.sh")), label + "/run.sh is missing: the evidence has no entry point");
  const recorded = numbers(join(dir, "numbers.json"), label + "/numbers.json");
  need(Object.keys(recorded).length > 0, label + "/numbers.json records no number: a report without a number has nothing to check");
  const note = join(dir, "spec.md");
  need(existsSync(note), label + "/spec.md is missing: name the quantity, the tolerance and the seed");
  const text = readFileSync(note, "utf8");
  const missing = [["quantity", /quantit/i], ["tolerance", /toleran|rtol/i], ["seed", /seed/i]]
    .filter(([, pattern]) => !pattern.test(text))
    .map(([word]) => word);
  need(missing.length === 0, label + "/spec.md does not name: " + missing.join(", "));
  return label + ": run.sh, " + Object.keys(recorded).length + " number(s), note names quantity, tolerance and seed";
}

function evidence(seed, item) {
  const dir = itemDir(item);
  const label = "work/" + basename(dir);
  const recorded = numbers(join(dir, "numbers.json"), label + "/numbers.json");
  const rtol = tolerances(join(dir, "numbers.tolerance.json"));
  const figures = provenance(dir, basename(dir), seed);
  const scratch = mkdtempSync(join(tmpdir(), "pipe-report-"));
  try {
    const first = rerun(dir, join(scratch, "a"), seed);
    const drift = differences(first, recorded, rtol);
    need(drift.length === 0, label + "/numbers.json does not reproduce with seed " + seed + ": " + drift.slice(0, 3).join("; "));
    // A hardcoded answer reproduces perfectly; the only way to see it is a seed that must change it.
    const second = rerun(dir, join(scratch, "b"), seed + 1);
    need(differences(second, first, rtol).length > 0, "numbers do not depend on the seed: seed " + seed + " and seed " + (seed + 1) + " gave the same numbers");
    return label + ": " + Object.keys(recorded).length + " number(s) reproduce with seed " + seed + " and change with seed " + (seed + 1) + ", " + figures;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Numbers typed outside \num{}: counted and reported, never trusted as checked.
// shortcut: every digit run outside \num{} counts, macro parameters included; upgrade when a report
// quotes numbers through another macro and the count has to mean something.
function plainNumbers(text) {
  const live = text.split("\n").map((line) => line.replace(/(^|[^\\])%.*$/, "$1")).join("\n");
  const stripped = live.replace(/\\num\{[^}]*\}/g, " ");
  return (stripped.match(/(?<![\w.])\d+(?:\.\d+)?/g) ?? []).length;
}

function latex(tex) {
  const installed = spawnSync("latexmk", ["-v"], { encoding: "utf8" });
  if (installed.error || installed.status !== 0) return "latexmk is not installed, so the LaTeX build was skipped";
  const out = mkdtempSync(join(tmpdir(), "pipe-latex-"));
  try {
    // -outdir keeps the aux files out of the worktree: only what the writer wrote may be committed.
    const run = spawnSync("latexmk", ["-pdf", "-interaction=nonstopmode", "-outdir=" + out, basename(tex)], { cwd: dirname(tex), encoding: "utf8", timeout: 900_000 });
    need(run.status === 0, "latexmk failed: " + tail((run.stdout ?? "") + (run.stderr ?? "")));
    return "latexmk built it";
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// Analytics first: a mathematical claim is a Lean lemma, or it is named here with a reason.
// Silence is not a justification, so a missing file is red even when there is nothing to list.
function noLean(dir) {
  const path = join(dir, 'no-lean.json');
  need(existsSync(path), 'work/' + basename(dir) + '/no-lean.json is missing: list every claim Lean does not prove, or an empty list');
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Missing('no-lean.json is not JSON: ' + String(error).slice(0, 120));
  }
  need(parsed && Array.isArray(parsed.claims), 'no-lean.json needs a "claims" array (empty is fine)');
  parsed.claims.forEach((claim, i) => {
    need(claim && typeof claim.text === 'string' && claim.text.trim() !== '', 'no-lean.json claims[' + i + '] needs text');
    need(typeof claim.why === 'string' && claim.why.trim().length >= 12, 'no-lean.json claims[' + i + '] needs a why of at least 12 characters: "no lemma yet" is where the work goes, not a reason');
  });
  return parsed.claims.length;
}

function proof(item) {
  const dir = itemDir(item);
  const claims = noLean(dir);
  const label = "work/" + basename(dir);
  const tex = join(cwd, "report", "report.tex");
  need(existsSync(tex), "report/report.tex is missing: a report item ships the section it wrote");
  const recorded = numbers(join(dir, "numbers.json"), label + "/numbers.json");
  const text = readFileSync(tex, "utf8");
  const root = dirname(tex);

  const graphics = [...text.matchAll(/\\includegraphics\*?(?:\[[^\]]*\])?\{([^}]*)\}/g)].map((m) => (m[1] ?? "").trim()).filter(Boolean);
  const absent = graphics.filter((target) => [".pdf", ".png", "", ".jpg"].every((ext) => !existsSync(resolve(root, target + ext))));
  need(absent.length === 0, "\\includegraphics target(s) that report/ does not contain: " + absent.join(", "));

  const cited = [...new Set([...text.matchAll(/\\num\{([^}]*)\}/g)].map((m) => (m[1] ?? "").trim()))];
  const unknown = cited.filter((key) => !Object.prototype.hasOwnProperty.call(recorded, key));
  need(
    unknown.length === 0,
    "\\num{" + unknown[0] + "} is not a key of " + label + "/numbers.json" + (unknown.length > 1 ? " (and " + (unknown.length - 1) + " more)" : ""),
  );

  const plain = plainNumbers(text);
  const build = latex(tex);
  return "report/report.tex: " + cited.length + " cited key(s), " + graphics.length + " figure(s) present, " + build +
    "; " + plain + " plain number(s) outside \\num{} are not checked by this gate";
}

const [sub = "", first = "", second = ""] = process.argv.slice(2);
const dispatch = () => {
  if (sub === "spec") return spec(first);
  if (sub === "proof") return proof(first);
  if (sub === "evidence") {
    const seed = Number.parseInt(first === "" ? "1" : first, 10);
    need(Number.isInteger(seed), "report-gate evidence: expected an integer seed, got " + JSON.stringify(first));
    return evidence(seed, second);
  }
  throw new Missing("usage: report-gate.mjs spec|proof <item> | evidence <seed> <item>");
};

try {
  verdict(true, dispatch());
} catch (err) {
  verdict(false, err instanceof Missing ? err.message : "report gate crashed: " + String(err && err.message ? err.message : err));
}
