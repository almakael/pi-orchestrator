import { createRun, digestOf, loadState, saveState } from "../src/node/state-io.js";
import { makeItem, nextReadyItem } from "../src/shared/state-core.js";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = () => mkdtemp(path.join(tmpdir(), "pipe-"));

describe("run state", () => {
  it("creates a run with its dirs and reads it back", async () => {
    const repo = await dir();
    const { runDir, state } = await createRun({ repo, requirement: "prove n+0=n", profile: "lean-proof", baseRef: "main", now: 1 });
    expect(state.items).toEqual([]);
    expect(state.branch).toBe("pipe/" + state.run);
    const back = await loadState(runDir);
    expect(back.requirement).toBe("prove n+0=n");
  });

  it("round-trips a mutated state", async () => {
    const repo = await dir();
    const { runDir, state } = await createRun({ repo, requirement: "r", profile: "ts-code", baseRef: "main" });
    state.items.push(makeItem("t1", "fix bug", ["src/a.ts"]));
    await saveState(runDir, state);
    expect((await loadState(runDir)).items[0]!.files).toEqual(["src/a.ts"]);
  });

  it("changes the digest when file content changes", async () => {
    const repo = await dir();
    await mkdir(path.join(repo, "src"));
    await writeFile(path.join(repo, "src/a.ts"), "1");
    const first = await digestOf(repo, ["src/a.ts"]);
    await writeFile(path.join(repo, "src/a.ts"), "2");
    expect(await digestOf(repo, ["src/a.ts"])).not.toBe(first);
  });

  it("skips parked and finished items", async () => {
    const repo = await dir();
    const { state } = await createRun({ repo, requirement: "r", profile: "lean-proof", baseRef: "main" });
    const a = makeItem("a", "a", []);
    const b = makeItem("b", "b", []);
    const c = makeItem("c", "c", []);
    c.status = "done";
    b.blockedBy = [];
    state.items.push(a, b, c);
    state.questions.push({ id: "q1", item: "a", text: "?", options: [], fallback: null, answer: null });
    expect(nextReadyItem(state)?.id).toBe("b");
    state.questions[0]!.answer = "yes";
    expect(nextReadyItem(state)?.id).toBe("a");
  });
});
