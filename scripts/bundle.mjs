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
  "src/program/main.ts",
];

const isImport = (line) => line.startsWith("import ");
const strip = (text) =>
  text
    .split(NL)
    .filter((line) => !isImport(line))
    .map((line) => (line.startsWith("export ") ? line.slice(7) : line))
    .join(NL);

export async function bundleProgram() {
  const parts = [];
  for (const file of ORDER) parts.push("// " + file + NL + strip(await readFile(file, "utf8")).trimEnd());
  const source = parts.join(NL + NL);
  // The guest text has a hard 64 KB budget: whitespace and syntax minification buy ~10 KB back.
  // Identifiers stay readable on purpose - a crash in the guest has to name what broke.
  const js = await transform(source, { loader: "ts", format: "esm", target: "es2022", minifyWhitespace: true, minifySyntax: true });
  return js.code + NL + "return await main();" + NL;
}
