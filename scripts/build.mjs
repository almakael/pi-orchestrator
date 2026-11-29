import { mkdir, writeFile, rm } from "node:fs/promises";
import { bundleProgram } from "./bundle.mjs";

const LIMIT = 65536;
await rm("dist/program", { recursive: true, force: true });
await mkdir("dist/program", { recursive: true });
const code = await bundleProgram();
if (code.length > LIMIT) throw new Error("bundled program is " + code.length + " chars, over the " + LIMIT + " limit");
await writeFile("dist/program/pipeline.ts.txt", code, "utf8");
console.log("dist/program/pipeline.ts.txt", code.length, "chars");
