/** Which CLI and model each thing runs on (26.6), whether they answer here, and the backup for one that does not (26.1, 26.2). */
import { ADAPTER_NAMES } from "./adapters/index.ts";
import type { Refusal } from "./agent-errors.ts";
import { enabledProviders, providerChosenOff, providerLocated } from "./providers.ts";
import type { Store } from "./store/store.ts";
import { leafSteps } from "./workflow/load.ts";
import type { Workflow } from "./workflow/schema.ts";

export interface ModelRef { agent: string; model: string | null }
export const sameModel = (a: ModelRef, b: ModelRef) => a.agent === b.agent && (a.model ?? null) === (b.model ?? null);

export const BACKUP_MODEL = "backup-model";
/** 26.6: `{ agent, model }`. Its `agent` is kept the same as `default-adapter`, which older versions read. */
export const DEFAULT_MODEL = "default-model";

/** Throws with the reason when the choice would name something Chief cannot run. */
export function checkModelRef(what: string, v: unknown): ModelRef | null {
  if (v === null) return null;
  const b = v as any;
  if (!b || typeof b !== "object" || !(ADAPTER_NAMES as readonly string[]).includes(b.agent)) throw new Error(`${what} needs \`agent\`: one of ${ADAPTER_NAMES.join(", ")}`);
  if (b.model != null && (typeof b.model !== "string" || !/^[A-Za-z0-9._:/[\]-]{1,100}$/.test(b.model))) throw new Error(`${what}: that is not a model name`);
  return { agent: b.agent, model: b.model || null };
}

/** What everything runs on unless something else was chosen. A `null` model is the CLI's own default. */
export function defaultModel(store: Store): ModelRef {
  const agent = store.getSetting<string>("default-adapter", "claude-code");
  const m = store.getSetting<ModelRef | null>(DEFAULT_MODEL, null);
  return { agent, model: m?.agent === agent ? m.model || null : null };
}

export function workflowModel(store: Store, wf: { agent?: string; model?: string } | null | undefined): ModelRef {
  return wf?.agent && wf.agent !== "default" ? { agent: wf.agent, model: wf.model || null } : defaultModel(store);
}

/** The CLI that has `model`: `agent` unless its list is known not to have it and exactly one other CLI's does. */
function cliWith(store: Store, model: string, agent: string): string {
  const has = (a: string) => store.getSetting<any>(`models.${a}`, null)?.models?.some((m: any) => m.value === model);
  if (has(agent) !== false) return agent;
  const others = enabledProviders(store).filter((a) => a !== agent && providerLocated(store, a) && has(a));
  return others.length === 1 ? others[0] : agent;
}

/** What a step runs on. One that names only a model keeps it when the workflow's CLI changes to one without it. */
export function modelFor(store: Store, wf: { agent?: string; model?: string } | null | undefined, step: { agent?: string; model?: string } = {}): ModelRef {
  if (step.agent) return { agent: step.agent, model: step.model || null };
  const base = workflowModel(store, wf);
  return step.model ? { agent: cliWith(store, step.model, base.agent), model: step.model } : base;
}

const picksModel = (n: any) => n.type === "agent" || (n.type === "gate" && n.kind === "ask");

/** The steps that do not run on the workflow's model. */
export function ownModels(store: Store, wf: Workflow): (ModelRef & { id: string })[] {
  return leafSteps(wf).filter(({ node }) => picksModel(node) && (node.agent || node.model)).map(({ top, node }) => ({ id: node.id ?? top.id, ...modelFor(store, wf, node) }));
}

/** The workflow on another model. Steps with their own keep it, now with its CLI, unless `everyStep`. */
export function withModel(store: Store, wf: Workflow, to: ModelRef | null, everyStep: boolean): Workflow {
  const out = structuredClone(wf);
  for (const { node } of leafSteps(out)) {
    if (everyStep) {
      if (picksModel(node)) { delete node.agent; delete node.model; }
      if (node.compensate) delete node.compensate.model;
    } else if (node.model && !node.agent) node.agent = modelFor(store, wf, node).agent;
  }
  delete out.agent; delete out.model;
  if (to) { out.agent = to.agent; if (to.model) out.model = to.model; }
  return out;
}

/** Everything that ran on one CLI, on another CLI's own default model. Steps on a third CLI stay there. */
export function movedTo(store: Store, wf: Workflow, from: string, to: string): Workflow {
  const out = structuredClone(wf);
  for (const { node } of leafSteps(out)) {
    if (!picksModel(node)) continue;
    const agent = modelFor(store, wf, node).agent;
    if (agent !== from) { node.agent = agent; continue; }
    delete node.agent; delete node.model;
    if (node.compensate) delete node.compensate.model;
  }
  delete out.model;
  out.agent = to;
  return out;
}

/** The models that answered lately, newest first. */
export function recentModels(store: Store, limit = 5): ModelRef[] {
  const may = new Set(enabledProviders(store));
  return Object.entries(store.allSettings())
    .filter(([k, v]) => k.startsWith("model-check.") && (v as ModelCheck)?.state === "ok")
    .sort((a, b) => (b[1] as ModelCheck).at - (a[1] as ModelCheck).at)
    .map(([k]) => { const [agent, ...rest] = k.slice("model-check.".length).split("."); const model = rest.join("."); return { agent, model: model === "default" ? null : model }; })
    .filter((m) => may.has(m.agent)).slice(0, limit);
}

/** The person's backup, when it can run here and is not the model it would stand in for. */
export function backupFor(store: Store, refused: ModelRef): ModelRef | null {
  const b = store.getSetting<ModelRef | null>(BACKUP_MODEL, null);
  if (!b?.agent || providerChosenOff(store, b.agent) || !providerLocated(store, b.agent)) return null;
  const to = { agent: b.agent, model: b.model || null };
  return sameModel(to, refused) ? null : to;
}

export interface ModelCheck { state: "ok" | "refused"; at: number; kind?: Refusal; error?: string }
const key = (m: ModelRef) => `model-check.${m.agent}.${m.model || "default"}`;

/** Kept by every step that runs, so a model in use is never asked again only to check it. */
export function noteModel(store: Store, m: ModelRef, refused?: { kind: Refusal; error: string }): void {
  store.setSetting(key(m), refused ? { state: "refused", at: Date.now(), kind: refused.kind, error: refused.error.slice(0, 500) } : { state: "ok", at: Date.now() });
}

/** An answer holds for a day. A refusal only for a minute: the person may have signed in or the limit may be over. */
export function knownModel(store: Store, m: ModelRef): ModelCheck | null {
  const c = store.getSetting<ModelCheck | null>(key(m), null);
  return c && Date.now() - c.at < (c.state === "ok" ? 24 * 60 : 1) * 60_000 ? c : null;
}
