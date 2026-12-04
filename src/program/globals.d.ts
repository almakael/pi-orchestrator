// Ambient guest API: only what this program is allowed to touch.
type ShellResult = { ok?: boolean; exitCode?: number; output?: string };
type AgentResult = { id: string; status: string; text?: string; value?: unknown; error?: string };
type AgentRequest = {
  task: string;
  agent?: string;
  name?: string;
  runner?: string;
  model?: string;
  thinking?: string;
  tools?: string[];
  extensions?: string[];
  cwd?: string;
  worktree?: boolean;
  writableRoots?: string[];
  readOnly?: boolean;
  shell?: "deny" | "unconfined";
  schema?: unknown;
  systemPrompt?: string;
  skills?: string[];
  timeoutMs?: number;
};

declare const input: import("../shared/types.js").TickInput;
declare const pi: {
  bash(args: { command?: string; cmd?: string; settle?: boolean; timeoutMs?: number }): Promise<ShellResult>;
  read(args: { path: string; offset?: number; limit?: number }): Promise<string>;
  write(args: { path: string; text: string }): Promise<{ ok: boolean; output: string }>;
  edit(args: { path: string; old: string; new: string }): Promise<{ ok: boolean; output: string }>;
  grep(args: { pattern: string; path?: string; limit?: number }): Promise<string>;
  find(args: { pattern: string; path?: string; limit?: number }): Promise<string>;
  ls(args: { path: string }): Promise<string>;
};
declare const agents: {
  run(args: AgentRequest): Promise<AgentResult>;
  spawn(args: AgentRequest): Promise<{ id: string; status?: string }>;
  status(args: { id: string }): Promise<{ status: string }>;
  /** With a timeout it returns a snapshot whose status is still queued or running instead of blocking forever. */
  wait(args: { id: string; timeoutMs?: number }): Promise<AgentResult & { timedOut?: true }>;
  stop(args: { id: string }): Promise<unknown>;
};
declare const jev: {
  evaluate(args: { state: unknown; questions: Record<string, unknown> }): Promise<{ answers: Record<string, { choice?: string; noul?: number; score?: number }> }>;
};
declare const extensions: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
