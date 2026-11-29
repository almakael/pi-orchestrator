import { build } from "esbuild";

/** The program text Fabric runs: self-contained, ends with the top-level return. */
export async function bundleProgram() {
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
  return bundled + "\nreturn await __pipe.main();\n";
}
