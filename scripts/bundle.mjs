import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

// Fabric runs one self-contained text: modules concatenated, imports stripped, types erased.
const NL = String.fromCharCode(10);
const ORDER = [
  "src/shared/types.ts",
  "src/shared/transitions.ts",
  "src/shared/state-core.ts",
  "src/shared/leanstmt.ts",
  "src/shared/tamper.ts",
  "src/shared/gates.ts",
  "src/shared/config.ts",
  "src/shared/lakefile.ts",
  "src/program/runtime.ts",
  "src/program/stages/spec.ts",
  "src/program/stages/proof.ts",
  "src/program/stages/merge.ts",
  "src/program/main.ts",
];

// A re-export is a module-system idea: in one concatenated text it is an empty statement with
// syntax in it, so it is stripped with the imports.
const isImport = (line) => line.startsWith("import ") || line.startsWith("export {") || line.startsWith("export type ");
// A multi-line import block survives a per-line filter, so the block is skipped as a unit.
const stripImports = (lines) => {
  const kept = [];
  let inBlock = false;
  for (const line of lines) {
    if (inBlock) {
      if (line.includes("} from ")) inBlock = false;
      continue;
    }
    if (/^import \{$/.test(line.trim()) || (/^import \{/.test(line) && !line.includes("from"))) {
      inBlock = true;
      continue;
    }
    if (!isImport(line)) kept.push(line);
  }
  return kept;
};

const strip = (text) =>
  stripImports(text.split(NL))
    .map((line) => (line.startsWith("export ") ? line.slice(7) : line))
    .join(NL);

export async function bundleProgram() {
  const parts = [];
  for (const file of ORDER) parts.push("// " + file + NL + strip(await readFile(file, "utf8")).trimEnd());
  const source = parts.join(NL + NL);
  // The guest text has a hard 64 KB budget; identifier minification buys ~12 KB. It renames the entry
  // point too, so the call lives inside the parsed text instead of being appended after it.
  const program = "(async () => {" + NL + source + NL + "return await main();" + NL + "})()";
  const js = await transform(program, { loader: "ts", format: "esm", target: "es2022", minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: true });
  return "return " + js.code.trimEnd() + NL;
}
