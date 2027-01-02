/** Whether a workflow would start and keep going on this machine, or the one thing to fix first (26.2). */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { accessItems, allowedFor, cliDecides, type Allow } from "./access.ts";
import { adapterBin, getAdapter, resolveServers } from "./adapters/index.ts";
import { agentLabel, modelLabel, refusalOf, signInCommand, type Refusal } from "./agent-errors.ts";
import { preflight, workFolder } from "./engine/engine.ts";
import { backupFor, knownModel, modelFor, noteModel, type ModelRef } from "./model-checks.ts";
import { agentFolder, defaultWorkspace } from "./paths.ts";
import { providerLocated } from "./providers.ts";
import type { Store } from "./store/store.ts";
import { leafSteps } from "./workflow/load.ts";
import type { Workflow } from "./workflow/schema.ts";

export interface ReadyItem { text: string; label?: string; href?: string; command?: string; allow?: Allow }
/** `blocked`: it would fail. `attention`: it may. `unknown`: a model gave no clear answer. `off`: not checked (`CHIEF_READY_CHECK=off`). */
export interface Ready { state: "ready" | "blocked" | "attention" | "unknown" | "off"; items: ReadyItem[]; allowed?: Allow[] }

const checksOff = () => process.env.CHIEF_READY_CHECK === "off";

/** Every CLI and model the workflow's steps, undo steps and ask gates run on, called workflows included. */
function modelsOf(store: Store, wf: Workflow, seen = new Set<string>()): Map<string, ModelRef> {
  const out = new Map<string, ModelRef>();
  seen.add(wf.name);
  const add = (agent: string | undefined, model: string | undefined) => { const m = modelFor(store, wf, { agent, model }); out.set(`${m.agent}\0${m.model ?? ""}`, m); };
  for (const { node } of leafSteps(wf) as { node: any }[]) {
    if (node.type === "agent" || (node.type === "gate" && node.kind === "ask")) add(node.agent, node.model);
    if (node.compensate?.prompt) add(node.agent, node.compensate.model);
    if (node.type === "workflow" && !node.workflow.includes("{{") && !seen.has(node.workflow)) {
      const target = store.getWorkflow(node.workflow);
      if (target) for (const [k, m] of modelsOf(store, target.definition, seen)) out.set(k, m);
    }
  }
  return out;
}

type Answer = { state: "ok" | "unknown" } | { state: "refused"; kind: Refusal; error: string };
/** One question per model at a time, however many pages ask. */
const asking = new Map<string, Promise<Answer>>();

/** One word from the model, with no tools and no servers: the plan, the model's name and the login are all in that answer. */
function askModel(store: Store, m: ModelRef): Promise<Answer> {
  const id = `${m.agent}\0${m.model ?? ""}`;
  const now = asking.get(id);
  if (now) return now;
  const p = (async (): Promise<Answer> => {
    const cwd = defaultWorkspace();
    mkdirSync(cwd, { recursive: true });
    const r = await getAdapter(store, m.agent).run({ prompt: "Reply with the single word ok.", model: m.model ?? undefined, servers: [], allServers: [], builtinTools: "none", cwd, timeoutMs: 60_000 });
    if (!r.error) { noteModel(store, m); return { state: "ok" }; }
    const kind = refusalOf(r.error);
    if (!kind) return { state: "unknown" };
    noteModel(store, m, { kind, error: r.error });
    return { state: "refused", kind, error: r.error };
  })().catch((): Answer => ({ state: "unknown" })).finally(() => asking.delete(id));
  asking.set(id, p);
  return p;
}

async function answerOf(store: Store, m: ModelRef, o: { again?: boolean; waitMs?: number }): Promise<Answer> {
  const known = knownModel(store, m);
  if (known?.state === "ok") return { state: "ok" };
  if (known && !o.again) return { state: "refused", kind: known.kind ?? "model", error: known.error ?? "" };
  if (!o.waitMs) return askModel(store, m);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Answer>((res) => { timer = setTimeout(() => res({ state: "unknown" }), o.waitMs); });
  return Promise.race([askModel(store, m), late]).finally(() => clearTimeout(timer));
}

const short = (e: string) => { const t = e.replace(/^agent (reported an error|exited)[^:]*:\s*/, "").replace(/\s+/g, " ").trim().replace(/\.+$/, ""); return t.length > 200 ? `${t.slice(0, 200)}…` : t; };

/** The models that would be refused, and those the backup would stand in for. */
export async function checkModels(store: Store, wf: Workflow, o: { again?: boolean; waitMs?: number } = {}): Promise<{ blocked: ReadyItem[]; covered: ReadyItem[]; unknown: string[] }> {
  const blocked: ReadyItem[] = [], covered: ReadyItem[] = [], unknown: string[] = [];
  if (checksOff()) return { blocked, covered, unknown };
  await Promise.all([...modelsOf(store, wf).values()].map(async (m) => {
    if (!providerLocated(store, m.agent)) { blocked.push({ text: `${agentLabel(m.agent)} is not installed on this machine, and this workflow uses it.`, label: "Open Agent CLIs", href: "#/settings/agents" }); return; }
    const a = await answerOf(store, m, o);
    if (a.state === "unknown") unknown.push(modelLabel(m.agent, m.model));
    if (a.state !== "refused") return;
    const backup = backupFor(store, m);
    const stand = backup ? await answerOf(store, backup, o) : null;
    if (backup && stand?.state !== "refused") { covered.push({ text: `${modelLabel(m.agent, m.model)} is refused now, so it will run on your backup, ${modelLabel(backup.agent, backup.model)}.` }); return; }
    const both = backup ? ` Your backup, ${modelLabel(backup.agent, backup.model)}, was refused too.` : "";
    blocked.push(a.kind === "sign-in"
      ? { text: `${agentLabel(m.agent)} refused its login: ${short(a.error)}.${both} Sign in once in a terminal, then check again.`, command: signInCommand(m.agent, adapterBin(store, m.agent)) }
      : { text: `${modelLabel(m.agent, m.model)} was refused: ${short(a.error)}.${both}`, label: backup ? "Choose another backup model" : "Choose a backup model", href: "#/settings" });
  }));
  return { blocked, covered, unknown };
}

const plainName = (s: { name: string; config: any }) => String(s.config?.cli_name ?? s.name).replace(/^claude\.ai\s+/i, "");
const firstWord = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] ?? "";

/**
 * Servers a step names in its prompt that its CLI is not signed in to. Without a list of servers such a step would
 * start without them and nobody would be told.
 */
function missingServers(store: Store, wf: Workflow, ownDir: string): ReadyItem[] {
  const out = new Map<string, ReadyItem>();
  const base = workFolder(wf, ownDir);
  for (const { top, node } of leafSteps(wf) as { top: any; node: any }[]) {
    if (node.type !== "agent" || node.mcp !== undefined) continue;
    const { agent } = modelFor(store, wf, node);
    const { servers, all } = resolveServers(store, agent, undefined, agentFolder(node, base));
    const usable = new Set(servers.map((s) => firstWord(plainName(s))));
    for (const s of all) {
      const name = plainName(s), status = s.config?.status;
      // Another connection to the same service will do.
      if ((status !== "needs-auth" && status !== "failed") || name.length < 3 || usable.has(firstWord(name))) continue;
      if (!new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu").test(String(node.prompt ?? ""))) continue;
      out.set(`${agent}\0${s.name}`, { text: `Step “${top.id}” mentions ${name}, and ${agentLabel(agent)} ${status === "needs-auth" ? "is not signed in to it" : "cannot connect to it"}.`, label: "Open MCP servers", href: "#/settings/mcp" });
    }
  }
  return [...out.values()];
}

/** A preflight error with the page that settles it. */
function environmentItem(error: string): ReadyItem {
  const auth = error.match(/^(?:node "(.+?)": )?(\S+) is not connected to MCP server "(.+?)": it needs authentication/);
  if (auth) return { text: `${auth[1] ? `Step “${auth[1]}” needs` : "It needs"} ${auth[3].replace(/^claude\.ai\s+/i, "")}, and ${agentLabel(auth[2])} is not signed in to it.`, label: "Open MCP servers", href: "#/settings/mcp" };
  const text = error.replace(/^node "(.+?)": /, "Step “$1”: ");
  if (/MCP server/.test(error)) return { text, label: "Open MCP servers", href: "#/settings/mcp" };
  if (/turned off in Settings|agent adapter/.test(error)) return { text, label: "Open Agent CLIs", href: "#/settings/agents" };
  return { text };
}

/** The caller has read the servers first (`ensureMcp`). */
export async function checkReady(store: Store, wf: Workflow, ownDir: string, workflowId: number | null, o: { again?: boolean } = {}): Promise<Ready> {
  return { ...(await readyState(store, wf, ownDir, workflowId, o)), allowed: cliDecides(store) ? allowedFor(store, workflowId) : [] };
}

async function readyState(store: Store, wf: Workflow, ownDir: string, workflowId: number | null, o: { again?: boolean }): Promise<Ready> {
  const env = preflight(store, wf, resolve(ownDir), workflowId).errors.map(environmentItem);
  if (checksOff()) return { state: "off", items: env };
  const models = await checkModels(store, wf, o);
  const blocked = [...env, ...models.blocked];
  if (blocked.length) return { state: "blocked", items: blocked };
  const servers: ReadyItem[] = [...accessItems(store, wf, workflowId, workFolder(wf, ownDir)).map(({ text, allow, label }) => ({ text, allow, label })), ...missingServers(store, wf, ownDir)];
  if (servers.length) return { state: "attention", items: [...servers, ...models.covered] };
  if (models.unknown.length) return { state: "unknown", items: [...models.covered, { text: `${models.unknown.join(" and ")} gave no clear answer to a test, so Chief cannot say whether it will run.` }] };
  return { state: "ready", items: models.covered };
}
