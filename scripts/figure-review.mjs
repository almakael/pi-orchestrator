#!/usr/bin/env node
// The vision part of the figure gate: a plot cannot be recomputed, so a model looks at it and its
// judgement is recorded. Without --call this prints the exact prompt to send and the entry to write
// back; with --call it asks pi's headless mode, with the rendered page attached, and records the
// answer. Nothing here invents a verdict: an unreviewed figure stays unreviewed.
//
// usage: node scripts/figure-review.mjs <item> [--call] [--model <pattern>]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Missing, REVIEW, figureList, itemDir, renderFigures } from "./report-common.mjs";

const cwd = process.cwd();
const argv = process.argv.slice(2);
const flagValue = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
};
const item = argv.find((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--model") ?? "";
const call = argv.includes("--call");
const model = flagValue("--model");

if (item === "") {
  console.error("usage: node scripts/figure-review.mjs <item> [--call] [--model <pattern>]");
  process.exit(2);
}

const dir = itemDir(cwd, item);
const list = figureList(cwd);
if (list.length === 0) {
  console.log("no report/figs/*.pdf: no figure to review");
  process.exit(0);
}

const path = join(dir, REVIEW);
let recorded;
try {
  recorded = JSON.parse(readFileSync(path, "utf8"));
  if (recorded === null || typeof recorded !== "object" || !Array.isArray(recorded.figures)) throw new Error('it has no "figures" array');
} catch (error) {
  console.log("starting " + REVIEW + " (" + (error && error.code === "ENOENT" ? "it did not exist" : String(error && error.message ? error.message : error)) + ")");
  recorded = { figures: [] };
}

// A figure nobody looked at stays unreviewed: silence is not approval, and this script does not vote.
for (const { figure, caption } of list) {
  if (recorded.figures.some((entry) => entry !== null && typeof entry === "object" && entry.figure === figure)) continue;
  recorded.figures.push({ figure, caption, model: "", verdict: "unreviewed", note: "no model has looked at this figure yet" });
}
const write = () => writeFileSync(path, JSON.stringify(recorded, null, 2) + "\n");
write();

let rendered;
try {
  rendered = renderFigures(cwd, dir, list);
} catch (error) {
  // A render that fails is reported, not hidden: the prompt below still names the image it wants.
  rendered = { renderer: null, note: error instanceof Missing ? error.message : String(error) };
}
console.log("work/" + item + "/" + REVIEW + ": " + rendered.note);

/** What a vision model is asked. The caller attaches the image, so the prompt says which one. */
const prompt = (figure, caption) =>
  [
    "The attached image is the first page of report/" + figure + ", a figure of a research report.",
    "The report's caption for this figure says: " + (caption === "" ? "(it gives none)" : JSON.stringify(caption)),
    "",
    'Answer with one JSON object and nothing else: {"verdict":"ok"|"mismatch","note":"<one sentence>"}',
    '"ok": the picture plausibly shows what the caption claims.',
    '"mismatch": it does not, or it contradicts the caption.',
  ].join("\n");

/** The last JSON object in the answer: a model may wrap it in a sentence. */
function parseAnswer(text) {
  const starts = text.lastIndexOf("{");
  const ends = text.lastIndexOf("}");
  if (starts < 0 || ends < starts) return null;
  try {
    const parsed = JSON.parse(text.slice(starts, ends + 1));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * How to start pi: $PI_CLI names a path when the shim is not on PATH. On Windows `pi` is a .cmd shim
 * that Node refuses to execute without a shell, so the plain JavaScript launcher next to it runs
 * instead: no shell, no quoting of a caption.
 */
function cli() {
  const viaNode = (path) => ({ file: process.execPath, args: [path] });
  const custom = (process.env.PI_CLI ?? "").trim();
  if (custom !== "") return /\.(c|m)?js$/.test(custom) ? viaNode(custom) : { file: custom, args: [] };
  if (process.platform === "win32") {
    const found = spawnSync("where", ["pi"], { encoding: "utf8" });
    const shim = (found.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "");
    const launcher = shim === undefined ? undefined : join(dirname(shim), "pi-launcher.js");
    if (launcher !== undefined && existsSync(launcher)) return viaNode(launcher);
  }
  return { file: "pi", args: [] };
}

/** pi -p with the image attached; its JSON stream names the model that answered. */
function ask(png, text) {
  const args = ["-p", "--mode", "json", "--no-session", "--no-tools", "--no-context-files"];
  if (model !== undefined) args.push("--model", model);
  args.push("@" + png, text);
  const start = cli();
  const run = spawnSync(start.file, [...start.args, ...args], { encoding: "utf8", timeout: 300_000 });
  if (run.error !== undefined) return { error: "pi is not on PATH, so no model was called: " + run.error.message };
  const lines = (run.stdout ?? "").trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let event;
    try {
      event = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (event.type !== "message_end" || event.message === null || event.message.role !== "assistant") continue;
    const said = (event.message.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    return { said, model: [event.message.provider, event.message.model].filter(Boolean).join("/") };
  }
  return { error: "pi printed no assistant message: " + ((run.stderr ?? "") + (run.stdout ?? "")).trim().slice(-300) };
}

for (const { figure, caption } of list) {
  const entry = recorded.figures.find((candidate) => candidate !== null && typeof candidate === "object" && candidate.figure === figure);
  if (entry === undefined) continue;
  const png = join(dir, "figures", basename(figure, ".pdf") + ".png");
  console.log("\n=== report/" + figure + " ===");
  console.log("image: " + png);
  console.log("prompt:\n" + prompt(figure, caption));
  if (call) {
    const answer = ask(png, prompt(figure, caption));
    const verdict = answer.error === undefined ? parseAnswer(String(answer.said ?? "")) : null;
    if (answer.error !== undefined) {
      entry.note = answer.error;
    } else if (verdict === null || (verdict.verdict !== "ok" && verdict.verdict !== "mismatch")) {
      entry.model = answer.model;
      entry.note = "the model did not answer with a JSON ok|mismatch verdict: " + String(answer.said ?? "").replace(/\s+/g, " ").slice(0, 200);
    } else {
      entry.model = answer.model;
      entry.verdict = verdict.verdict;
      entry.note = String(verdict.note ?? "").slice(0, 300);
    }
    write();
    console.log("recorded: " + JSON.stringify(entry));
  }
  console.log("write back:\n" + JSON.stringify({ figure, caption, model: "<the model that looked>", verdict: "<ok|mismatch>", note: "<one sentence>" }, null, 2));
}

console.log("\nthe gate reads " + path.replace(/\\/g, "/") + ": node scripts/report-gate.mjs figures " + item);
