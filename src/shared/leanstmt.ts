// Pure Lean-source checks: no Lean process, no model. Format is fixed by the spec stage prompt.
export interface Theorem {
  name: string;
  statement: string;
}

// Greedy up to the last ":=" before "by sorry" would be safer, but a statement rarely contains ":=".
const THEOREM = /^\s*(?:theorem|lemma)\s+([A-Za-z_][\w.']*)\s+([\s\S]*?)\s*:=\s*by\s+sorry/m;

export function extractTheorems(source: string): Theorem[] {
  const out: Theorem[] = [];
  const re = new RegExp(THEOREM.source, "gm");
  for (let m = re.exec(source); m !== null; m = re.exec(source)) {
    out.push({ name: m[1]!, statement: normalize(m[2]!) });
  }
  return out;
}

/** Fully qualified theorem names, following `namespace`/`section` ... `end` nesting. */
export function theoremNames(source: string): string[] {
  const out: string[] = [];
  const scope: string[] = [];
  for (const line of codeLines(source)) {
    const open = /^\s*namespace\s+([A-Za-z_][\w.']*)/.exec(line)?.[1];
    if (open) scope.push(open);
    else if (/^\s*end\s+([A-Za-z_][\w.']*)?\s*$/.test(line) && !/^\s*end\s+by/.test(line)) scope.pop();
    const name = /^\s*(?:theorem|lemma)\s+([A-Za-z_][\w.']*)/.exec(line)?.[1];
    if (name) out.push([...scope, name].join("."));
  }
  return out;
}

export function normalize(statement: string): string {
  return statement.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
}

const PROBE = /^\s*(?:theorem|lemma)\s+([A-Za-z_][\w.']*)\s+([\s\S]*?)\s*:=/m;

/** Probe file restates each theorem and closes it with an automatic tactic. */
export function extractProbes(source: string): Theorem[] {
  const out: Theorem[] = [];
  const re = new RegExp(PROBE.source, "gm");
  for (let m = re.exec(source); m !== null; m = re.exec(source)) {
    out.push({ name: m[1]!, statement: normalize(m[2]!) });
  }
  return out;
}

export interface StatementCheck {
  ok: boolean;
  problems: string[];
}

/** A trivial statement is caught here: if the probe closes it, the spec proves nothing. */
export function checkProbes(spec: string, probe: string): StatementCheck {
  const problems: string[] = [];
  const theorems = extractTheorems(spec);
  if (theorems.length === 0) problems.push("spec declares no theorem of the form 'theorem name : stmt := by sorry'");
  const probes = new Map(extractProbes(probe).map((p) => [p.name, p.statement]));
  if (probes.size === 0) problems.push("probe file declares nothing");
  for (const t of theorems) {
    const got = probes.get(t.name) ?? probes.get(t.name + "_trivial");
    if (got === undefined) problems.push("probe misses " + t.name);
    else if (got !== t.statement) problems.push("probe for " + t.name + " restates a different statement");
  }
  return { ok: problems.length === 0, problems };
}

/** Lines with sorry/admit outside comments. Cheap: strips -- comments and block comments first. */
export function codeLines(source: string): string[] {
  const noBlock = source.replace(/\/-[\s\S]*?-\//g, "");
  return noBlock.split("\n").map((l) => l.replace(/--.*$/, ""));
}

export function findSorry(source: string): string[] {
  return codeLines(source).filter((l) => /\b(sorry|admit)\b/.test(l)).map((l) => l.trim());
}

export function findAxioms(source: string): string[] {
  return codeLines(source).filter((l) => /^\s*(axiom|constant)\s/.test(l) || /\bnative_decide\b/.test(l)).map((l) => l.trim());
}

export interface AxiomReport {
  ok: boolean;
  unexpected: string[];
}

/** Parse '#print axioms' output lines like "'name' depends on axioms: [propext, ...]". */
export function checkAxioms(output: string, allowed: string[]): AxiomReport {
  const ok = new Set(allowed);
  const unexpected = new Set<string>();
  for (const line of output.split("\n")) {
    const m = /depends on axioms:\s*\[([^\]]*)\]/.exec(line);
    if (!m) continue;
    for (const raw of m[1]!.split(",")) {
      const name = raw.trim();
      if (name && !ok.has(name)) unexpected.add(name);
    }
  }
  return { ok: unexpected.size === 0, unexpected: [...unexpected].sort() };
}

/** A paper may cite only names the item really declares: \leanref{Foo.bar} resolves by its last part. */
export function paperRefs(tex: string, lean: string): { refs: string[]; missing: string[] } {
  const refs = [...tex.matchAll(/\\(?:leanref|lean)\{([^}]+)\}/g)].map((m) => m[1]!.trim()).filter(Boolean);
  const declared = (name: string) => {
    const bare = name.split(".").pop()!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?:^|[^\\w'])(?:theorem|lemma|def|abbrev|structure|class|instance|opaque)\\s+" + bare + "[\\s:({\\[]", "m").test(lean);
  };
  return { refs, missing: refs.filter((ref) => !declared(ref)) };
}
