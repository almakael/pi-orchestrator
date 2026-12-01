// Source-level honesty checks: the kernel already refuses a false proof, but it happily accepts a
// proof that leans on something the agent declared itself. These scans run before the kernel does.
import { codeLines } from "./leanstmt.js";

export interface Violation {
  path: string;
  line: string;
  reason: string;
}

export interface ScanOptions {
  /** 'native_decide' trusts the compiler through Lean.ofReduceBool; allow it only on request. */
  allowNativeDecide: boolean;
  /** Options a proof may set. Anything else is a way to hide something. */
  allowedOptions: string[];
}

const META = /^\s*(unsafe|meta|elab|macro|syntax|run_cmd|#eval|extern)\b/;
const IMPLEMENTED = /@\[\s*implemented_by/;

/** Lines a proof file may not contain. Comments are already stripped by codeLines. */
export function scanProof(path: string, source: string, opts: ScanOptions): Violation[] {
  const out: Violation[] = [];
  const allowed = new Set(opts.allowedOptions);
  for (const line of codeLines(source)) {
    const text = line.trim();
    if (text === "") continue;
    let reason = "";
    if (/^\s*(axiom|constant)\s/.test(line)) reason = "declares an axiom";
    else if (/\b(sorry|admit)\b/.test(line)) reason = "sorry";
    else if (/\bnative_decide\b/.test(line) && !opts.allowNativeDecide) reason = "native_decide";
    else if (META.test(line)) reason = "metaprogramming";
    else if (IMPLEMENTED.test(line)) reason = "implemented_by";
    else {
      const option = /^\s*set_option\s+([A-Za-z_][\w.]*)/.exec(line)?.[1];
      if (option && !allowed.has(option)) reason = "set_option " + option;
    }
    if (reason !== "") out.push({ path, line: text.slice(0, 120), reason });
  }
  return out;
}
