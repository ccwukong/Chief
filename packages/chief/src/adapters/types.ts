import type { McpServerRow, Usage } from "../store/types.ts";
import type { ChildIdentity, StopReason } from "../util/proc.ts";

export type AgentEvent =
  /** The exact command line and prompt handed to the CLI, for the run record. */
  | { type: "sent"; argv: string[]; prompt: string }
  | { type: "init"; session_id: string; model?: string; tools?: number; /** 20.9: the names, and the mode its permissions are in, where the CLI says. */ tool_names?: string[]; permission_mode?: string }
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input?: unknown }
  | { type: "tool_result"; is_error: boolean; content?: string }
  | { type: "result"; is_error: boolean; cost_usd: number };

/**
 * `agent` (18.11): Chief adds no rule about built-in tools; the CLI's own configuration decides. That is how a workflow
 * step runs. The other values are for Chief's own agent calls and Chief bot, which keep their limits.
 */
export type BuiltinTools = "agent" | "none" | "read-only" | "default" | string[];

export interface AgentRequest {
  prompt: string;
  /** Continue this CLI session instead of starting a new one. */
  resumeSessionId?: string | null;
  model?: string;
  servers: McpServerRow[];
  /** True when the node was not restricted: `servers` is simply everything the CLI can use. */
  unrestricted?: boolean;
  /** Every server known for this adapter (the rest are hidden from the node). */
  allServers: McpServerRow[];
  builtinTools: BuiltinTools;
  /**
   * 18.9: with read-only tools, where reading is allowed (`allow`: folders) and where it is not (`deny`: protected
   * paths inside them). Only Claude Code can limit reads by path; the other adapters ignore it.
   */
  /** `files`: single files outside the folder that may also be read (20.7, files the person linked). */
  readScope?: { allow: string[]; deny: string[]; files?: string[] };
  /**
   * 18.11, with `builtinTools: "agent"`: `full` passes the CLI's own approve-everything flag (setting `agent-permissions`,
   * the default), `agent` passes none, so the CLI's configuration and its own approvals decide.
   */
  autonomy?: "full" | "agent";
  /** 26.5: of the servers' tools, approve only those whose name says they read. For a CLI that asks about each one. */
  mcpReads?: boolean;
  /** 26.10, with `autonomy: "agent"`: what the person allowed this workflow on top of the CLI's own rules, for this session. */
  allow?: ("web" | "commands" | "files" | "servers" | "everything")[];
  allowedTools?: string[];
  disallowedTools?: string[];
  permissionMode?: string;
  cwd: string;
  timeoutMs?: number;
  onEvent?: (e: AgentEvent) => void;
  shouldStop?: () => StopReason;
  onSpawn?: (child: ChildIdentity) => void;
}

export interface AgentResult {
  text: string;
  sessionId: string | null;
  usage: Usage;
  /** Infrastructure failure: the CLI crashed, timed out or reported an error. */
  error: string | null;
  /** Stopped by pause; the session can be resumed. */
  interrupted: boolean;
  cancelled: boolean;
  denials: string[];
  /** The exact command line, for the run log (the prompt is not part of it). */
  argv: string[];
  stderr?: string;
}

export interface ModelChoice { value: string; label: string; description?: string }

export interface AdapterInfo { name: string; found: boolean; path: string | null; version: string | null; minVersion?: string; ok: boolean; note?: string }

/** One change to a CLI's MCP list. chief never writes MCP config itself: it runs the CLI's own add/remove command, shown to the person first. */
export interface McpWriteRequest {
  action: "add" | "remove";
  /** The name the CLI knows the server by. */
  name: string;
  transport?: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  url?: string;
  /** `KEY=value` entries, passed through and never stored. */
  env?: string[];
  header?: string[];
  /** A CLI-specific configuration scope: Claude Code's `user` and `local` are different files. */
  scope?: string;
  /** The folder the command runs in: it decides which scope `local` means. */
  cwd: string;
}

/** What will actually be executed, for the person to read before pressing the button. */
export interface McpWritePlan {
  argv: string[];
  /** The same command as one readable line, redacted where a value is a secret. */
  command: string;
  note?: string;
}

/** The argv with env/header *values* masked, for display. */
export function redact(argv: string[]): string[] {
  const out = [...argv];
  for (let i = 0; i < out.length - 1; i++) {
    const flag = out[i];
    const next = out[i + 1];
    if ((flag === "-e" || flag === "--env" || flag === "-H" || flag === "--header") && next) {
      const at = next.search(/[=:]/);
      if (at > 0 && at < next.length - 1) out[i + 1] = `${next.slice(0, at + 1)}${"•".repeat(6)}`;
    }
  }
  return out;
}

/**
 * `url`: the CLI prints an auth URL and reads the redirect on stdin, so chief carries the whole flow;
 * `browser`: the CLI opens the browser itself and chief can only start it and report the outcome.
 */
export interface McpAuthPlan {
  argv: string[];
  mode: "url" | "browser";
  command: string;
  note?: string;
}

export interface AgentAdapter {
  readonly name: string;
  info(): Promise<AdapterInfo>;
  /** Read the CLI's own MCP configuration. chief never connects to these servers itself. */
  discoverMcp(cwd?: string): Promise<{ name: string; config: any }[]>;
  /** The CLI's own add/remove command; absent when it has none (the UI then shows a config snippet). */
  mcpWrite?(req: McpWriteRequest): McpWritePlan;
  /** The CLI's own sign-in/out command for a server; absent when it has none. */
  mcpAuth?(req: { action: "login" | "logout"; name: string; cwd: string }): McpAuthPlan | null;
  run(req: AgentRequest): Promise<AgentResult>;
  /** The models this CLI offers, asked from the CLI itself. `note` explains an empty or partial list. */
  listModels(): Promise<{ models: ModelChoice[]; note?: string }>;
}

export const emptyUsage = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, invocations: 0 });

export function addUsage(a: Usage | null | undefined, b: Usage): Usage {
  const x = a ?? emptyUsage();
  return {
    input_tokens: x.input_tokens + b.input_tokens,
    output_tokens: x.output_tokens + b.output_tokens,
    cache_read_tokens: x.cache_read_tokens + b.cache_read_tokens,
    cache_write_tokens: x.cache_write_tokens + b.cache_write_tokens,
    cost_usd: x.cost_usd + b.cost_usd,
    model: b.model ?? x.model,
    invocations: x.invocations + b.invocations,
  };
}

/** `claude.ai Google Drive` → `google-drive`. */
export function slugServer(name: string): string {
  return name.replace(/^claude\.ai\s+/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
