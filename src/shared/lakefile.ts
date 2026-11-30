// Pure lakefile surgery: the Spec library block is owned by the pipeline, never by an agent.
// A proof that imports `Spec.X` needs `Spec.X` in the library globs, and two items editing the same
// line is exactly the merge conflict nobody can act on. So the wiring is derived, not written by hand.

const BLOCK_START = "[[lean_lib]]";

function isSpecBlock(block: string): boolean {
  return /^\s*name\s*=\s*"Spec"\s*$/m.test(block);
}

/**
 * Replace the `[[lean_lib]] name = "Spec"` block with one covering exactly `modules`, sorted.
 * Everything else in the file is kept byte for byte. With no modules the block is removed: an empty
 * library has nothing to own.
 */
export function withSpecGlobs(text: string, modules: string[]): string {
  const wanted = [...new Set(modules)].sort();
  // Nothing imported and no block to remove: the file is left alone, byte for byte.
  if (wanted.length === 0 && !/^\s*name\s*=\s*"Spec"\s*$/m.test(text)) return text;
  const chunks = text.split(BLOCK_START);
  const head = chunks[0] ?? "";
  const blocks = chunks.slice(1).map((chunk) => BLOCK_START + chunk);
  const rest = blocks.filter((block) => !isSpecBlock(block));
  const generated = wanted.length === 0
    ? []
    : [BLOCK_START + '\nname = "Spec"\nglobs = [' + wanted.map((m) => '"' + m + '"').join(", ") + ']\n'];
  const rebuilt = [head.replace(/\n+$/, "")].concat(rest.map((b) => b.replace(/^\n+/, "").replace(/\n+$/, "") + "\n"), generated);
  const out = rebuilt.join("\n");
  return out.endsWith("\n") ? out : out + "\n";
}

/** Spec modules the tree imports: `import Spec.Foo` anywhere means Foo must be compiled. */
export function specImports(sources: string[]): string[] {
  const out: string[] = [];
  for (const source of sources) {
    for (const line of source.split(String.fromCharCode(10))) {
      const match = /^\s*import\s+(Spec\.[A-Za-z0-9_.]+)\s*$/.exec(line);
      if (match?.[1]) out.push(match[1]);
    }
  }
  return [...new Set(out)].sort();
}
