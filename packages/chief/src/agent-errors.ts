/** What an agent CLI's own error means for the person (Phase 26). Pure text in, a kind out: no store, no CLI. */

/** `model`: this model, or the plan behind it, was refused. `sign-in`: the CLI's login was. */
export type Refusal = "model" | "sign-in";

const CONTEXT = /context (window|length|limit)|prompt is too long|too many tokens|token limit|maximum context|input (is )?too long/i;
const MODEL = /usage limit|weekly usage|quota|credit balance|(insufficient|out of|not enough) credits?|rate.?limit|too many requests|\b429\b|actionrequired|overloaded|is not included|(unsupported|invalid|unknown|unrecognized) model|model\b.{0,120}?\b(not found|does not exist|not available|not supported|not a valid|may not exist)/i;
const SIGN_IN = /personal access token|third-party user token|invalid[_ ]?api[_ ]?key|no api key|unauthorized|not authorized|not authenticated|authentication (required|failed|error)|not (logged|signed) in|please (sign|log) in|sign[- ]?in required|oauth token has expired|\b401\b/i;

/** Whether a CLI's error is a refusal another model or login could get past. Only for errors of the CLI itself, never for an agent's words. */
export function refusalOf(error: string): Refusal | null {
  if (CONTEXT.test(error)) return null;
  // The login first: "model X: 401 unauthorized" is about the login.
  if (SIGN_IN.test(error)) return "sign-in";
  return MODEL.test(error) ? "model" : null;
}

/** An MCP server that answered, and said this login may not open the thing or that it is not there. */
export function isAccessError(error: string): boolean {
  if (/\b(tools?|servers?|method|command)\b[^.]{0,40}\bnot (found|available)/i.test(error)) return false;
  return /\b(403|404)\b|\bnot found\b|forbidden|permission denied|(no|not have|without) access|insufficient (permissions?|scopes?)|resource not accessible/i.test(error);
}

const HARMLESS = new Set(["todowrite", "todoread", "update_plan", "todo_list", "toolsearch", "exitplanmode"]);
const READS = new Set(["read", "get", "list", "search", "find", "fetch", "grep", "glob", "view", "lookup", "ls", "describe"]);
const ACTS = new Set(["create", "update", "delete", "write", "edit", "send", "post", "add", "remove", "set", "move", "merge", "run", "execute", "apply", "publish", "upload", "submit", "comment", "reply", "close", "assign", "save", "mark", "put", "patch", "invite", "share", "approve", "cancel", "start", "trigger", "copy", "rename", "replace", "insert"]);

/** The tool a call was for: Antigravity calls every server through one tool and names the real one in its input. */
export const toolCalled = (name: string, input: unknown): string => name === "call_mcp_tool" ? String((input as any)?.ToolName ?? name) : name;

/** True only for a tool whose name says it reads (`Read`, `mcp__x__get_page`, `github.list_issues`). Anything else may have changed something. */
export function onlyReads(tool: string): boolean {
  const name = tool.split(/__|\.|\//).filter(Boolean).at(-1) ?? "";
  if (HARMLESS.has(name.toLowerCase())) return true;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((w) => READS.has(w)) && !words.some((w) => ACTS.has(w));
}

const LABEL: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", antigravity: "Antigravity", opencode: "OpenCode" };
export const agentLabel = (agent: string) => LABEL[agent] ?? agent;
/** "Claude Code with sonnet", "OpenCode with its default model". */
export const modelLabel = (agent: string, model: string | null | undefined) => `${agentLabel(agent)} with ${model || "its default model"}`;

/** The command that signs a CLI in, for the person to run once in a terminal. */
export function signInCommand(agent: string, bin: string): string {
  if (agent === "claude-code") return "claude /login";
  if (agent === "codex") return "codex login";
  if (agent === "antigravity") return "agy login";
  if (agent === "opencode") return "opencode auth login";
  return `${bin} login`;
}

/** Why a step failed, when Chief knows: kept in the step's state and turned into the run page's one button. */
export interface StepFailure { kind: Refusal | "server" | "access" | "permission"; agent: string; model: string | null; server?: string; need?: "web" | "commands" | "files" | "servers" }
/** `action` is done by the page itself; `href` is somewhere else in Chief; `command` is for a terminal. */
export interface Fix { text: string; label: string; href?: string; action?: "resume" | "other-values" | "allow"; allow?: string; command?: string; other?: { agent: string; allow: string[]; label: string } }

/** The one thing to do about a failed step. `backup`: a backup model is set, and could not be used for this step. */
export function fixFor(f: StepFailure & { kind: Exclude<StepFailure["kind"], "permission"> }, step: string, o: { backup: boolean; bin: string; hasInputs: boolean }): Fix {
  const kept = "The steps before it are kept.";
  const who = agentLabel(f.agent);
  switch (f.kind) {
    case "access": return {
      text: `${f.server ?? "The server"} answered, but would not open what step “${step}” asked for: it is not there, or your login may not see it. Check the link or the name, or ask for access.`,
      ...(o.hasInputs ? { label: "Run with other values", action: "other-values" as const } : { label: "Try again", action: "resume" as const }),
    };
    case "server": return { text: `${who} could not use ${f.server ?? "a server"}, which step “${step}” needs. Connect it, then press Resume. ${kept}`, label: "Open MCP servers", href: "#/settings/mcp" };
    case "sign-in": return { text: `${who} refused its login at step “${step}”. Sign in once in a terminal, then try again. ${kept}`, label: "Try again", action: "resume", command: signInCommand(f.agent, o.bin) };
    case "model": return o.backup
      ? { text: `${modelLabel(f.agent, f.model)} was refused at step “${step}”, and the backup model could not take over. Try again later, or change the step's model below. ${kept}`, label: "Try again", action: "resume" }
      : { text: `${modelLabel(f.agent, f.model)} was refused at step “${step}”. Choose a backup model and Chief switches to it by itself: press Resume here afterwards. ${kept}`, label: "Choose a backup model", href: "#/settings" };
  }
}
