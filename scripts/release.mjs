#!/usr/bin/env node
// Release hook: npm runs this after "npm version <bump>".
// Guarantees the tag the release page is built from, and sends branch + tags to both remotes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const tag = "v" + version;

try {
  execFileSync("git", ["rev-parse", "-q", "--verify", "refs/tags/" + tag], { stdio: "ignore" });
  console.log("tag " + tag + " already exists");
} catch {
  run("git", ["tag", "-a", tag, "-m", version]);
  console.log("tagged " + tag);
}

for (const remote of ["origin", "mirror"]) {
  try {
    run("git", ["push", remote, "HEAD:main", tag]);
  } catch {
    console.error("push to " + remote + " failed; run it by hand");
  }
}
