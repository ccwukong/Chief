import { existsSync, readFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import YAML from "yaml";
import { assistantAnswer } from "./ask.ts";
import { EngineError } from "./engine/engine.ts";
import { saveDefinition, type SaveResult } from "./ops.ts";
import type { Store } from "./store/store.ts";

/**
 * 20.5: a Claude Code session becomes a workflow. The session file (`~/.claude/projects/<folder>/<id>.jsonl`) is
 * condensed to what the work was: the person's requests in order, the tools and services used, the commands run (their
 * first words), the files changed and how it ended. Tool output and full command lines are left out: they are long and
 * are where secrets turn up. Chief bot proposes the workflow; the proposal is checked like any other.
 */
export interface SessionSummary { folder: string | null; requests: string[]; tools: Record<string, number>; services: Record<string, string[]>; commands: string[]; files: string[]; ending: string | null }

const MAX_REQUESTS = 20, MAX_LIST = 30, CLIP = 1500;
const clip = (s: string, n = CLIP) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The program and its subcommands (`gh pr view`), never its arguments, flags or `VAR=value` prefixes, where secrets go. */
function commandWords(command: string): string | null {
  const words = command.trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const kept: string[] = [];
  for (const w of words) { if (kept.length === 3 || !/^[a-z][a-z0-9._-]*$/.test(w)) break; kept.push(w); }
  return kept.length ? kept.join(" ") : null;
}

/** Text a person typed, not a tool result, a slash command's echo or Claude Code's own notes. */
function typed(content: unknown): string | null {
  const text = typeof content === "string" ? content
    : Array.isArray(content) && content.every((b: any) => b?.type === "text") ? content.map((b: any) => b.text ?? "").join("\n") : null;
  if (!text?.trim()) return null;
  if (/^\s*<(command-|local-command|system-reminder)|^Caveat:/.test(text)) return null;
  return text.trim();
}

export function condenseSession(jsonl: string): SessionSummary {
  const out: SessionSummary = { folder: null, requests: [], tools: {}, services: {}, commands: [], files: [], ending: null };
  let lines = 0;
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    lines++;
    if (!out.folder && typeof e.cwd === "string") out.folder = e.cwd;
    const content = e.message?.content;
    if (e.type === "user" && !e.isMeta) {
      const t = typed(content);
      if (t && out.requests.length < MAX_REQUESTS) out.requests.push(clip(t));
    }
    if (e.type !== "assistant" || !Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) out.ending = clip(b.text.trim());
      if (b?.type !== "tool_use" || typeof b.name !== "string") continue;
      const mcp = b.name.match(/^mcp__(.+?)__(.+)$/);
      if (mcp) {
        const list = (out.services[mcp[1]] ??= []);
        if (!list.includes(mcp[2])) list.push(mcp[2]);
        continue;
      }
      out.tools[b.name] = (out.tools[b.name] ?? 0) + 1;
      const cmd = typeof b.input?.command === "string" ? commandWords(b.input.command) : null;
      if (b.name === "Bash" && cmd && !out.commands.includes(cmd) && out.commands.length < MAX_LIST) out.commands.push(cmd);
      const file = typeof b.input?.file_path === "string" ? b.input.file_path : null;
      if (file && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) {
        const shown = out.folder && resolve(file).startsWith(out.folder + "/") ? relative(out.folder, file) : file;
        if (!out.files.includes(shown) && out.files.length < MAX_LIST) out.files.push(shown);
      }
    }
  }
  if (!lines) throw new EngineError("that file has no session in it: give the .jsonl file of a Claude Code session");
  if (!out.requests.length) throw new EngineError("that session has no requests from a person in it");
  return out;
}

export function describeSession(s: SessionSummary): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "(none)");
  return [
    "## The session",
    "",
    `Folder: ${s.folder ?? "(not recorded)"}`,
    "",
    "### What the person asked, in order",
    "",
    ...s.requests.map((r, i) => `${i + 1}. ${r}`),
    "",
    "### Tools used (times)",
    "",
    list(Object.entries(s.tools).map(([t, n]) => `${t} (${n})`)),
    "",
    "### Services (MCP servers) and the tools used from each",
    "",
    list(Object.entries(s.services).map(([srv, tools]) => `${srv}: ${tools.join(", ")}`)),
    "",
    "### Commands run (first words)",
    "",
    list(s.commands),
    "",
    "### Files changed",
    "",
    list(s.files),
    "",
    "### How it ended",
    "",
    s.ending ?? "(no closing answer)",
  ].join("\n");
}

const ASK = [
  "Turn the Claude Code session below into a Chief workflow that does the same kind of work again, and propose it in a ```chief-workflow block.",
  "- What changes from one time to the next (a ticket, a repository, a file, a date, a name) becomes an input; what stays the same is written into the steps.",
  "- Keep the order the work was done in. Agent steps for work that needs judgement; a check or script step for a fixed command it ran to test or build.",
  "- Put an approve gate before anything that publishes, sends or cannot be undone.",
  "- Name the workflow for what it does. Leave out secrets, tokens and personal details that appear in the session.",
  "- Say in two or three sentences what you made inputs and why.",
].join("\n");

export interface FromSessionResult { proposal: { name: string; definition: any; steps: number } | null; yaml: string | null; answer: string; error: string | null; cost_usd: number; imported: SaveResult | null }

export async function workflowFromSession(store: Store, file: string, opts: { import: boolean; model?: string; baseDirFor: (name: string) => string }): Promise<FromSessionResult> {
  const path = resolve(file);
  if (!existsSync(path)) throw new EngineError(`file not found: ${path}`);
  const summary = condenseSession(readFileSync(path, "utf8"));
  // Its own conversation, never a continuation of whatever the person last asked the bot; it stays in the bot's history.
  store.createAssistantThread(`From session ${basename(path)}`);
  const r = await assistantAnswer(store, { question: `${ASK}\n\n${describeSession(summary)}`, model: opts.model });
  const turn = r.conversation.filter((t) => t.role === "assistant").at(-1);
  const proposal = (turn?.meta as any)?.proposal ?? null;
  const error = (turn?.meta as any)?.proposal_error ?? (proposal ? null : "Chief bot did not propose a workflow");
  const yaml = proposal ? YAML.stringify(proposal.definition) : null;
  let imported: SaveResult | null = null;
  if (proposal && opts.import) {
    // A proposal never replaces a workflow the person already has.
    if (store.getWorkflow(proposal.name)) throw new EngineError(`a workflow named "${proposal.name}" already exists: run without --import, rename it in the YAML and import that`);
    imported = saveDefinition(store, proposal.definition, opts.baseDirFor(proposal.name), {});
  }
  return { proposal, yaml, answer: r.answer, error, cost_usd: r.cost_usd, imported };
}
