import { build } from "esbuild";
import { mkdir, writeFile, rm } from "node:fs/promises";

const LIMIT = 65536;

await rm("dist/program", { recursive: true, force: true });
await mkdir("dist/program", { recursive: true });

const result = await build({
  entryPoints: ["src/program/main.ts"],
  bundle: true,
  format: "iife",
  globalName: "__pipe",
  platform: "neutral",
  target: "es2022",
  write: false,
  logLevel: "silent",
});
const bundled = result.outputFiles[0].text;
// Fabric runs the text as a function body: top-level return is the program value.
const code = bundled + "\nreturn await __pipe.main();\n";
if (code.length > LIMIT) throw new Error("bundled program is " + code.length + " chars, over the " + LIMIT + " limit");
await writeFile("dist/program/pipeline.ts.txt", code, "utf8");
console.log("dist/program/pipeline.ts.txt", code.length, "chars");
