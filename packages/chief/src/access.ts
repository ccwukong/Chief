/** What a step needs that its CLI would refuse, and what the person allowed one workflow (26.10). Only matters with `agent-permissions: agent`. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentLabel } from "./agent-errors.ts";
import { modelFor } from "./model-checks.ts";
import { agentFolder } from "./paths.ts";
import type { Store } from "./store/store.ts";
import { leafSteps } from "./workflow/load.ts";
import type { Workflow } from "./workflow/schema.ts";

export type Need = "web" | "commands" | "files" | "servers";
/** `everything`: the CLI's own approve-everything flag, for this workflow's steps only. */
export type Allow = Need | "everything";
export const ALLOWS: Allow[] = ["web", "commands", "files", "servers", "everything"];
export const WORDS: Record<Allow, string> = { web: "web search", commands: "running commands", files: "changing files", servers: "its connected servers", everything: "everything" };
const DOING: Record<Need, string> = { web: "search the web", commands: "run commands", files: "change files", servers: "use its connected servers" };

/**
 * What can be allowed on its own for one session. Antigravity has no rule for web search that works (docs/adapters/antigravity.md);
 * Codex and Grok Build have only the approve-everything flag.
 */
const ALONE: Record<string, Need[]> = { "claude-code": ["web", "commands", "files", "servers"], opencode: ["web", "commands", "files"], antigravity: ["commands", "files", "servers"] };
/** What a CLI asks about unless its own settings say otherwise, as far as it has been seen. */
const ASKS: Record<string, Need[]> = { "claude-code": ["web", "commands", "files"], antigravity: ["web"] };

// Kept per workflow on this machine, never in the workflow's file: an imported one cannot allow itself anything.
const key = (a: Allow) => `allow:${a}`;
export const allowedFor = (store: Store, workflowId: number | null): Allow[] => workflowId == null ? [] : ALLOWS.filter((a) => store.getApproval(workflowId, key(a)));
export const allowFor = (store: Store, workflowId: number, a: Allow) => store.setApproval(workflowId, key(a), "allowed");
export const takeBack = (store: Store, workflowId: number, a: Allow) => store.removeApproval(workflowId, key(a));
export const cliDecides = (store: Store) => store.getSetting<string>("agent-permissions", "full") === "agent";

/** The smallest thing that would let it through; null when everything is allowed already and the CLI's own rules deny it. */
export function offerFor(agent: string, need: Need, allowed: Allow[]): Allow | null {
  if (allowed.includes("everything")) return null;
  return ALONE[agent]?.includes(need) && !allowed.includes(need) ? need : "everything";
}

const TOOLS: [Need, RegExp][] = [
  ["servers", /^(mcp__|mcp\(|call_mcp_tool$)/i],
  ["web", /web_?search|search_?web|web_?fetch|read_url|execute_url/i],
  ["commands", /^(bash|command|run_command|shell|execute)\b/i],
  ["files", /^(edit|write|multi_?edit|notebook_?edit|edit_file|write_file|multi_replace_file_content|apply_patch|patch)\b/i],
];
export const needOfTool = (tool: string): Need | null => TOOLS.find(([, re]) => re.test(tool.replace(/^custom\(tool:/, "")))?.[0] ?? null;

/** A tool result that says nobody allowed the call: the tool it names, else the one that was called. */
export function refusedTool(content: string, called: string): string | null {
  const agy = content.match(/denied permission for ((?:custom\(tool:)?[\w-]+)/i);
  if (agy) return agy[1];
  const claude = content.match(/requested permissions? to (?:use )?(\S+?),? but you haven't granted/i);
  if (claude) return needOfTool(claude[1]) ? claude[1] : called;
  return /permission for this tool use was denied|auto-rejecting|rejected permission to use|permission to use \S+ (has been )?denied/i.test(content) ? called : null;
}

const SAYS: [Need, RegExp][] = [
  ["web", /\bweb ?search|\bsearch(ing)? (the )?(web|internet|online)\b|\bbrows(e|ing) the (web|internet)\b|\bweb ?fetch\b|\bsite:[a-z]/i],
  ["commands", /\b(run|execute)\b[^.\n]{0,40}\b(commands?|scripts?|tests?|shell)\b|\bnpm (run|test|install|ci)\b|\bgit (commit|push|checkout|clone|pull)\b/i],
  ["files", /\b(write|save|create|update|append|edit)\b[^.\n]{0,60}(\bfiles?\b|[\w-]\.(md|json|csv|txt|ya?ml|html)\b)/i],
];
/** What a prompt says it will do. Read from its words, so it can miss something; a run still catches that. */
export function needsOf(prompt: string): Need[] {
  const parts = prompt.split(/\n|(?<=[.;!?])\s+/).filter((p) => !/\b(do not|don't|never|without|must not)\b/i.test(p));
  return SAYS.filter(([, re]) => parts.some((p) => re.test(p))).map(([n]) => n);
}

const readJson = (file: string): any => { try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { return {}; } };
/** Whether the CLI's own settings let it through, for the two whose files are known. */
function cliAllows(agent: string, need: Need, folder: string): boolean {
  if (agent === "claude-code") {
    const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    return [join(home, "settings.json"), join(folder, ".claude", "settings.json"), join(folder, ".claude", "settings.local.json")].some((f) => {
      const p = readJson(f).permissions ?? {};
      return ["bypassPermissions", "auto"].includes(p.defaultMode) || (need === "files" && p.defaultMode === "acceptEdits")
        || (Array.isArray(p.allow) && p.allow.some((r: unknown) => needOfTool(String(r)) === need));
    });
  }
  const s = readJson(join(process.env.CHIEF_ANTIGRAVITY_HOME || join(homedir(), ".gemini", "antigravity-cli"), "settings.json"));
  return s.toolPermission === "always-proceed" || (Array.isArray(s.permissions?.allow) && s.permissions.allow.some((r: unknown) => r === "custom(*)" || needOfTool(String(r)) === need));
}

const seenKey = (agent: string) => `access.${agent}`;
/** What a step was really let through or refused under the CLI's own rules: better than reading its settings. */
export function noteAccess(store: Store, agent: string, need: Need, ok: boolean) {
  const seen = store.getSetting<Record<string, boolean>>(seenKey(agent), {});
  if (seen[need] !== ok) store.setSetting(seenKey(agent), { ...seen, [need]: ok });
}

export interface AccessItem { step: string; agent: string; need: Need; text: string; allow: Allow; label: string }

export function refusalText(step: string, agent: string, need: Need, offer: Allow | null, before: boolean): string {
  const who = agentLabel(agent);
  const first = before ? `Step “${step}” needs to ${DOING[need]}, and ${who} would refuse it.` : `Step “${step}” stopped because ${who} is not allowed to ${DOING[need]}.`;
  if (!offer) return `${first} Its own settings deny it, so it has to be allowed there.`;
  return `${first} ${offer === "everything" ? `${who} cannot be allowed only that, so this workflow's steps would be allowed everything it can do, such as commands and file changes, with nobody asked.` : "A run has nobody to ask."}`;
}

/** Steps whose prompt asks for something their CLI would refuse. Nothing is asked of any CLI. */
export function accessItems(store: Store, wf: Workflow, workflowId: number | null, baseDir: string): AccessItem[] {
  if (process.env.CHIEF_READY_CHECK === "off" || !cliDecides(store)) return [];
  const allowed = allowedFor(store, workflowId), out: AccessItem[] = [];
  if (allowed.includes("everything")) return [];
  for (const { top, node } of leafSteps(wf) as { top: any; node: any }[]) {
    if (node.type !== "agent" || node.tools === "none") continue;
    const { agent } = modelFor(store, wf, node);
    const seen = store.getSetting<Record<string, boolean>>(seenKey(agent), {});
    for (const need of needsOf(String(node.prompt ?? ""))) {
      if (allowed.includes(need) || seen[need] === true) continue;
      if (seen[need] !== false && !ASKS[agent]?.includes(need)) continue;
      if (ASKS[agent]?.includes(need) && cliAllows(agent, need, agentFolder(node, baseDir))) continue;
      const allow = offerFor(agent, need, allowed)!;
      out.push({ step: top.id, agent, need, text: refusalText(top.id, agent, need, allow, true), allow, label: `Allow ${WORDS[allow]} for this workflow` });
    }
  }
  return out;
}
