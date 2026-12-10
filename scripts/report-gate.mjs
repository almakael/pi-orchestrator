// The report profile's gates: the numbers, their reproduction, and the prose that cites them.
// Protocol: the last line of stdout is {"ok":bool,"detail":string} and the exit code stays 0, so the
// pipeline reads the verdict instead of guessing from a shell status.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Missing, REVIEW, figureList, itemDir, need, renderFigures, review as reviewFile } from "./report-common.mjs";

const DEFAULT_RTOL = 1e-6;
const cwd = process.cwd();

// A miss is data, not a crash: it names the first piece that is wrong and stops there.
// Missing, need and the item directory live in report-common.mjs: the review helper needs them too.
const tail = (text, size = 300) => text.trim().slice(-size);
const shellQuote = (text) => "'" + text.replace(/'/g, "'\\''") + "'";
const verdict = (ok, detail) => process.stdout.write(JSON.stringify({ ok, detail: String(detail).slice(0, 500) }) + "\n");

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
  for (const [key, value] of Object.entries(raw)) {
    // A Monte-Carlo estimate needs an absolute floor as well: rtol alone makes an honest
    // run red whenever the estimate is near zero. Either form is allowed per key.
    const ok = (typeof value === "number" && value >= 0) ||
      (value !== null && typeof value === "object" && typeof value.rtol === "number" && value.rtol >= 0 && (value.atol === undefined || (typeof value.atol === "number" && value.atol >= 0)));
    need(ok, "numbers.tolerance.json." + key + " is not a tolerance (a number, or {rtol, atol})");
  }
  return raw;
}

/** Relative comparison, with 0 == 0 as the only way two zeros can agree. */
const close = (a, b, rtol, atol = 0) => a === b || Math.abs(a - b) <= Math.max(rtol * Math.max(Math.abs(a), Math.abs(b)), atol);

/** Every key of the recorded number that the rerun did not reproduce, first differences first. */
function differences(produced, recorded, rtol) {
  const out = [];
  for (const key of Object.keys(recorded)) {
    if (!(key in produced)) {
      out.push("missing key " + key);
      continue;
    }
    const spec = rtol[key] ?? DEFAULT_RTOL;
    const limit = typeof spec === "number" ? spec : spec.rtol ?? DEFAULT_RTOL;
    const atol = typeof spec === "number" ? 0 : spec.atol ?? 0;
    if (!close(produced[key], recorded[key], limit, atol)) {
      out.push(key + ": recorded " + recorded[key] + ", rerun " + produced[key] + " (rtol " + limit + (atol ? ", atol " + atol : "") + ")");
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
  const dir = itemDir(cwd, item);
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
  const dir = itemDir(cwd, item);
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

// A claim is a Lean lemma, not a number copied from a script. lean.json names the file the
// declarations live in; absent or with an empty list, no-lean.json stays the only requirement.
function leanClaim(dir) {
  const path = join(dir, "lean.json");
  if (!existsSync(path)) return null;
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Missing("lean.json is not JSON: " + String(error).slice(0, 120));
  }
  need(raw !== null && typeof raw === "object" && !Array.isArray(raw), "lean.json must be an object {file, declarations}");
  const declarations = raw.declarations ?? [];
  need(Array.isArray(declarations), "lean.json needs a declarations array: [] means there is nothing to build");
  const names = declarations.map((decl) => (typeof decl === "string" ? decl.trim() : ""));
  const bad = names.find((name) => !/^[\w.']+$/.test(name));
  need(bad === undefined, "lean.json declaration " + JSON.stringify(bad) + " is not a Lean name: write it fully qualified, e.g. Dos.dosCrho");
  if (names.length === 0) return null;
  need(typeof raw.file === "string" && raw.file.trim() !== "", "lean.json lists " + names.length + " declaration(s) but names no file to build");
  const file = resolve(dir, raw.file.trim());
  need(existsSync(file), "lean.json names " + raw.file + ", which work/" + basename(dir) + " does not contain");
  return { file, declarations: names };
}

/** The Lean project that owns the file: the nearest lakefile above it, but never outside the item. */
function lakeProject(file, root) {
  for (let at = dirname(file); at.startsWith(root); at = dirname(at)) {
    if (existsSync(join(at, "lakefile.toml")) || existsSync(join(at, "lakefile.lean"))) return at;
    if (at === root) return null;
  }
  return null;
}

/**
 * One toolchain command. A toolchain that is not on this machine is a named verdict, not a skip:
 * the claim is neither proved nor excused, so the gate cannot call it green.
 */
function toolchain(command, cwd) {
  const run = spawnSync("sh", ["-c", command], { cwd, encoding: "utf8", timeout: 900_000 });
  const output = (run.stdout ?? "") + (run.stderr ?? "");
  need(run.error === undefined && run.status !== 127, command + " is not installed on this machine: put the Lean toolchain on PATH, or point $LEAN and $LAKE at it");
  return { status: run.status, output };
}

/**
 * The claim is proved when the declarations are built and each one is in the environment the build
 * produced. A successful build alone would accept a typo in lean.json, so `#check` reads the
 * environment: the item's own file with the checks appended, compiled in the project it belongs to.
 * $LEAN and $LAKE are the toolchain, so a machine that keeps Lean elsewhere still gates honestly.
 */
function leanProof(dir) {
  const claim = leanClaim(dir);
  if (claim === null) return "no lean.json declarations: no-lean.json is the only requirement";
  const label = relative(dir, claim.file).replace(/\\/g, "/");
  const lean = (process.env.LEAN ?? "").trim() || "lean";
  const lake = (process.env.LAKE ?? "").trim() || "lake";
  const project = lakeProject(claim.file, dir);
  const build = project === null ? lean + " " + shellQuote(claim.file) : lake + " build";
  const built = toolchain(build, project ?? dirname(claim.file));
  need(built.status === 0, label + ": " + build + " failed: " + tail(built.output));
  const probe = join(dirname(claim.file), "GateClaims" + String(process.pid) + ".lean");
  writeFileSync(probe, readFileSync(claim.file, "utf8") + "\n" + claim.declarations.map((decl) => "#check " + decl).join("\n") + "\n");
  try {
    const check = toolchain(project === null ? lean + " " + shellQuote(probe) : lake + " env lean " + shellQuote(probe), project ?? dirname(claim.file));
    need(check.status === 0, label + " builds, but " + claim.declarations.join(", ") + " is not in its environment: " + tail(check.output));
  } finally {
    rmSync(probe, { force: true });
  }
  return "lean.json: " + claim.declarations.length + " declaration(s) in " + label + " built by " + build + " and found by #check";
}

function proof(item) {
  const dir = itemDir(cwd, item);
  const claims = noLean(dir);
  // The proof is the expensive part and the one the item exists for, so it runs before the prose.
  const lean = leanProof(dir);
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
    "; " + plain + " plain number(s) outside \\num{} are not checked by this gate; " + lean;
}


const VERDICTS = ["ok", "mismatch", "unreviewed"];

/**
 * A figure's content cannot be recomputed, so it is reviewed by a vision model and the review is
 * recorded. Silence is not approval: no entry, or an unreviewed one, is red unless the operator
 * passed --allow-unreviewed. A mismatch is allowed only with a why, so the deviation a model saw is
 * in the file a human reads next to it.
 */
function figures(item, allowUnreviewed) {
  const dir = itemDir(cwd, item);
  const label = "work/" + basename(dir);
  const list = figureList(cwd);
  if (list.length === 0) return "no report/figs/*.pdf: no figure to review";
  const rendered = renderFigures(cwd, dir, list);
  const recorded = reviewFile(join(dir, REVIEW));
  const problems = [];
  let ok = 0;
  let mismatch = 0;
  let unreviewed = 0;
  for (const { figure } of list) {
    const entry = recorded.figures.find((candidate) => candidate !== null && typeof candidate === "object" && candidate.figure === figure);
    if (entry === undefined) {
      problems.push("report/" + figure + " has no entry in " + REVIEW);
      continue;
    }
    if (!VERDICTS.includes(entry.verdict)) {
      problems.push(REVIEW + ": report/" + figure + ' has verdict ' + JSON.stringify(entry.verdict) + ", expected ok, mismatch or unreviewed");
      continue;
    }
    // A verdict nobody signed is not a review: read the number, not a guess.
    if (entry.verdict !== "unreviewed" && !(typeof entry.model === "string" && entry.model.trim() !== "")) {
      problems.push("report/" + figure + " is " + entry.verdict + " but names no model: record the one that looked at it");
    }
    if (entry.verdict === "ok") ok++;
    if (entry.verdict === "mismatch") {
      mismatch++;
      if (!(typeof entry.why === "string" && entry.why.trim().length >= 12)) {
        problems.push("report/" + figure + " is a mismatch without a why of at least 12 characters: say how the picture deviates from its caption");
      }
    }
    if (entry.verdict === "unreviewed") {
      unreviewed++;
      if (!allowUnreviewed) {
        problems.push("report/" + figure + " is unreviewed: run node scripts/figure-review.mjs " + basename(dir) + " and record a verdict, or pass --allow-unreviewed");
      }
    }
  }
  need(problems.length === 0, problems.slice(0, 3).join("; ") + (problems.length > 3 ? " (and " + (problems.length - 3) + " more)" : ""));
  return label + ": " + ok + " of " + list.length + " figure(s) reviewed ok, " + mismatch + " mismatch with a why, " + unreviewed + " unreviewed" +
    (unreviewed > 0 && allowUnreviewed ? " (allowed by --allow-unreviewed)" : "") + "; " + rendered.note;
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
  if (sub === "figures") {
    // --allow-unreviewed is the operator saying out loud that a figure was looked at and left alone.
    const rest = process.argv.slice(3);
    const named = rest.find((arg) => !arg.startsWith("--")) ?? "";
    return figures(named, rest.includes("--allow-unreviewed"));
  }
  throw new Missing("usage: report-gate.mjs spec|proof <item> | evidence <seed> <item> | figures <item> [--allow-unreviewed]");
};

try {
  verdict(true, dispatch());
} catch (err) {
  verdict(false, err instanceof Missing ? err.message : "report gate crashed: " + String(err && err.message ? err.message : err));
}
