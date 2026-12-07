// Figure plumbing shared by report-gate.mjs (which enforces the review) and figure-review.mjs (which
// records one): where an item's evidence lives, which figures the report ships, and how a PDF page
// becomes the PNG a vision model can look at.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The review a merged report carries next to the numbers it cites. */
export const REVIEW = "figures.review.json";

// A miss is data, not a crash: it names the first piece that is wrong and stops there.
export class Missing extends Error {}
export const need = (ok, detail) => { if (!ok) throw new Missing(detail); };

/** work/<item>/, or the only directory under work/ when the caller did not name the item. */
export function itemDir(cwd, item) {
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

/**
 * The figures the report ships, each with the caption the section gives it. The caption is the first
 * \caption after the \includegraphics that names the figure: a regex, not a LaTeX parser, so a figure
 * whose caption sits before its \includegraphics is recorded without one.
 */
export function figureList(cwd) {
  const dir = join(cwd, "report", "figs");
  if (!existsSync(dir)) return [];
  const tex = join(cwd, "report", "report.tex");
  const text = existsSync(tex) ? readFileSync(tex, "utf8") : "";
  return readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".pdf"))
    .sort()
    .map((name) => ({ figure: "figs/" + name, caption: captionOf(text, name.replace(/\.pdf$/i, "")) }));
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function captionOf(text, stem) {
  const include = new RegExp("\\\\includegraphics\\*?(?:\\[[^\\]]*\\])?\\{[^}]*" + escapeRe(stem) + "[^}]*\\}");
  const at = text.search(include);
  if (at < 0) return "";
  // One level of braces inside the caption is enough for a sentence with \emph{...} in it.
  const found = /\\caption\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(text.slice(at));
  return found ? found[1].trim() : "";
}

/**
 * A review is a record, not a formality: {figures: [{figure, caption, model, verdict, note, why?}]}.
 * A missing file is not an empty review, exactly as with no-lean.json.
 */
export function review(path) {
  need(existsSync(path), REVIEW + " is missing: record a vision review of every figure, see scripts/figure-review.mjs");
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Missing(REVIEW + " is not JSON: " + String(error && error.message ? error.message : error).slice(0, 160));
  }
  need(parsed !== null && typeof parsed === "object" && Array.isArray(parsed.figures), REVIEW + ' needs a "figures" array: [] means the report ships no figure');
  return parsed;
}

/** The renderers, in order of preference. The probe is what tells "installed" from "on PATH by name". */
const RENDERERS = [
  // First page only, ~1100 px wide: enough for a vision model to read, small enough to keep.
  { name: "pdftoppm", probe: ["-v"], args: (pdf, prefix) => ["-f", "1", "-l", "1", "-scale-to-x", "1100", "-scale-to-y", "-1", "-png", pdf, prefix] },
  // ImageMagick writes the file it is given; the resize keeps the same ~1100 px width.
  { name: "magick", probe: ["-version"], args: (pdf, out) => ["-density", "150", pdf + "[0]", "-resize", "1100x", "png:" + out] },
];

const works = (tool) => {
  const run = spawnSync(tool.name, tool.probe, { encoding: "utf8" });
  return run.error === undefined && run.status === 0;
};

/** The renderer to use, detected once and cached in the item's work dir: poppler, else ImageMagick. */
function chooseRenderer(dir) {
  const cache = join(dir, "figures.render.json");
  let cached = null;
  try {
    cached = JSON.parse(readFileSync(cache, "utf8")).renderer ?? null;
  } catch {
    // no cache yet, or one that no longer parses: detect again
  }
  const known = RENDERERS.find((tool) => tool.name === cached);
  if (known !== undefined && works(known)) return known;
  const found = RENDERERS.find(works) ?? null;
  writeFileSync(cache, JSON.stringify({ renderer: found === null ? null : found.name }, null, 2) + "\n");
  return found;
}

/**
 * The first page of every figure as work/<item>/figures/<stem>.png, so a model (and a human) can see
 * what the section actually shows. No renderer is a named skip, never a green one.
 */
export function renderFigures(cwd, dir, list) {
  if (list.length === 0) return { renderer: null, note: "no figure to render" };
  // shortcut: FIG_RENDER=noop skips rendering for the gate's own tests; upgrade if a renderer ever
  // needs to be faked rather than skipped.
  if ((process.env.FIG_RENDER ?? "").trim() === "noop") return { renderer: "noop", note: "rendering skipped: FIG_RENDER=noop" };
  const tool = chooseRenderer(dir);
  if (tool === null) return { renderer: null, note: "no PDF renderer on PATH (pdftoppm or magick), so the figures were not rendered" };
  const to = join(dir, "figures");
  mkdirSync(to, { recursive: true });
  for (const { figure } of list) {
    const stem = basename(figure, ".pdf");
    const png = join(to, stem + ".png");
    // pdftoppm names its output <prefix>-1.png; magick writes the path it is given.
    const produced = tool.name === "pdftoppm" ? join(to, stem + "-1.png") : png;
    const out = tool.name === "pdftoppm" ? join(to, stem) : png;
    const run = spawnSync(tool.name, tool.args(join(cwd, "report", figure), out), { encoding: "utf8", timeout: 120_000 });
    const output = ((run.stdout ?? "") + (run.stderr ?? "")).trim();
    need(run.status === 0 && existsSync(produced), "report/" + figure + ": " + tool.name + " did not render the first page: " + output.slice(-300));
    if (produced !== png) renameSync(produced, png);
  }
  return { renderer: tool.name, note: list.length + " figure(s) rendered by " + tool.name };
}
