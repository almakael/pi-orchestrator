import { readFile } from "node:fs/promises";

// The program Fabric receives: one self-contained TypeScript text, no imports, no helpers.
const NL = String.fromCharCode(10);
const ORDER = [
  "src/shared/types.ts",
  "src/shared/transitions.ts",
  "src/shared/state-core.ts",
  "src/shared/leanstmt.ts",
  "src/shared/gates.ts",
  "src/shared/config.ts",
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
  return parts.join(NL + NL) + NL + NL + "return await main();" + NL;
}
