import { canonical, summarizeChange, withoutLayout } from "./assistant-design.ts";
import { ConflictError, changeStep, findStep } from "./ops.ts";
import { EngineError } from "./engine/engine.ts";
import type { Store } from "./store/store.ts";
import type { RunRow } from "./store/types.ts";
import { predecessors, topoOrder } from "./workflow/load.ts";
import type { Workflow } from "./workflow/schema.ts";

/**
 * 26.16: a workflow Chief bot wrote while a stopped run was open is a correction of that run, not a new workflow. The
 * person presses one button: the run resumes when what changed has not finished yet, and otherwise a new run starts at
 * the first changed step with the results of the steps before it.
 */
export interface Repair {
  run_id: number;
  workflow: string;
  /** The workflow's version when this was written; a later one is not overwritten. */
  version: number;
  mode: "resume" | "rerun";
  /** For `rerun`: the step it starts at, null for the first. */
  from: string | null;
  /** False when the workflow has moved on since this run started: then only the run is changed. */
  saves: boolean;
  definition: any;
  summary: string[];
}

/** Statuses `resumeRun` accepts. */
const RESUMABLE = ["failed", "paused", "interrupted"];

const ids = (def: any): string[] => (def?.nodes ?? []).map((n: any) => String(n.id));

/** Whether the proposed workflow is the run's own, changed: its name, or at least half of its steps. */
export function isRepairOf(run: RunRow | null, name: string | undefined, proposed: any): boolean {
  if (!run || !RESUMABLE.includes(run.status) || !proposed || typeof proposed !== "object" || !Array.isArray(proposed.nodes)) return false;
  const own = ids(run.definition), theirs = new Set(proposed.nodes.map((n: any) => n?.id));
  const shared = own.filter((i) => theirs.has(i)).length;
  return shared > 0 && (proposed.name === name || shared * 2 >= Math.max(own.length, theirs.size));
}

/** What only the person sets, put back where the bot left it out: it is told not to write these. */
const KEPT = ["model", "agent", "sandbox"] as const;
function keepChoices(to: any, from: any): void {
  if (!to || !from || typeof to !== "object" || typeof from !== "object") return;
  if (to.type === from.type) for (const k of KEPT) if (to[k] === undefined && from[k] !== undefined) to[k] = structuredClone(from[k]);
  if (Array.isArray(to.nodes) && Array.isArray(from.nodes)) for (const n of to.nodes) keepChoices(n, from.nodes.find((o: any) => o?.id === n?.id));
  keepChoices(to.node, from.node);
  keepChoices(to.check, from.check);
}

/** The bot's workflow under the run's own name, with the person's choices in it. */
export function asRepair(run: RunRow, name: string, proposed: any): any {
  const def = { ...structuredClone(proposed), name };
  keepChoices(def, run.definition);
  return def;
}

/** Without the prompts and models `changeStep` can change while a step is half done. */
function fixedParts(node: any): string {
  return JSON.stringify(node, (key, value) => (key === "prompt" || key === "model" ? undefined : value));
}
/** Both parsed the same way, so a default written out is not a change. */
const plain = (def: any): any => JSON.parse(canonical(def));
const sorted = (v: string[]) => JSON.stringify([...v].sort());

/** Null when this cannot be carried out on the run: then it is an ordinary proposal. */
export function planRepair(store: Store, run: RunRow, definition: any): Repair | null {
  const wf = store.getWorkflow(run.workflow_id);
  if (!wf || !RESUMABLE.includes(run.status)) return null;
  const was = plain(run.definition), will = plain(definition);
  if (JSON.stringify(was) === JSON.stringify(will)) return null;
  const old = new Map<string, any>(was.nodes.map((n: any) => [n.id, n]));
  const last = (id: string) => store.latestNodeRun(run.id, id)?.status;
  const changed = new Set<string>(will.nodes.filter((n: any) => JSON.stringify(old.get(n.id)) !== JSON.stringify(n)).map((n: any) => n.id));
  const moved = (id: string) => sorted(predecessors(was as Workflow, id)) !== sorted(predecessors(will as Workflow, id));

  const sameShape = sorted(ids(was)) === sorted(ids(will)) && !ids(will).some(moved);
  const rest = (d: any) => JSON.stringify({ inputs: d.inputs ?? {}, repo: d.repo ?? null, agent: d.agent ?? null, model: d.model ?? null });
  const canTake = (n: any) => {
    const status = last(n.id);
    if (status === "completed") return false;
    return status === undefined || (n.type === "agent" && status === "failed") || fixedParts(old.get(n.id)) === fixedParts(n);
  };
  const saves = wf.version === run.workflow_version;
  const common = { run_id: run.id, workflow: wf.name, version: wf.version, saves, definition, summary: summarizeChange(run.definition, definition) };
  if (sameShape && rest(was) === rest(will) && will.nodes.filter((n: any) => changed.has(n.id)).every(canTake)) return { ...common, mode: "resume", from: null };

  // A new run is of the workflow as it is now, so it needs the change saved there.
  if (!saves) return null;
  const order = topoOrder(will as Workflow);
  const at = order.findIndex((id) => changed.has(id) || moved(id) || last(id) !== "completed");
  const wholly = at <= 0 || rest(was) !== rest(will);
  return { ...common, mode: "rerun", from: wholly ? null : order[at] };
}

/** Positions are the person's too; the bot never sees them. */
export function withPositions(definition: any, from: any): any {
  const at = new Map<string, any>((from?.nodes ?? []).map((n: any) => [n.id, n.position]));
  return { ...definition, nodes: definition.nodes.map((n: any) => (at.get(n.id) ? { ...n, position: at.get(n.id) } : n)) };
}

/** Planned again at the press: the run or the workflow may have moved on since the card was drawn. */
export function checkRepair(store: Store, repair: Repair): RunRow {
  const run = store.getRun(repair.run_id);
  if (!run) throw new EngineError(`run ${repair.run_id} not found`);
  if (!RESUMABLE.includes(run.status)) throw new ConflictError(`run #${run.id} is ${run.status} now, so this correction was not applied`);
  const now = planRepair(store, run, repair.definition);
  if (now && now.version !== repair.version) throw new ConflictError(`${repair.workflow} was changed after this answer, so it was not overwritten. Ask again for a correction of the workflow as it is now.`);
  if (!now || now.mode !== repair.mode || now.from !== repair.from) throw new ConflictError(`run #${run.id} has changed since this answer. Ask again.`);
  return run;
}

/** Puts the correction on the stopped run itself. Each prompt and model goes through `changeStep`, which records it. */
export function correctRun(store: Store, run: RunRow, definition: any): void {
  const agents = (n: any): any[] => n.type === "agent" || n.type === "for-each" ? [n] : n.type === "loop" ? (n.nodes ?? []).flatMap(agents) : n.type === "wait" && n.check ? agents(n.check) : [];
  for (const node of definition.nodes.flatMap(agents)) {
    const to = node.type === "for-each" ? node.node : node;
    const from = findStep(run.definition, node.id)?.agent;
    if (!from || to?.type !== "agent") continue;
    const patch: { prompt?: string; model?: string | null } = {};
    if ((to.prompt ?? "") !== (from.prompt ?? "")) patch.prompt = to.prompt;
    if ((to.model ?? null) !== (from.model ?? null)) patch.model = to.model ?? null;
    if (Object.keys(patch).length) changeStep(store, run.id, node.id, patch);
  }
  const now = store.getRun(run.id)!.definition;
  if (canonical(now) === canonical(definition)) return;
  store.updateRunDefinition(run.id, withPositions(definition, now));
  store.addEvent(run.id, "run_steps_changed", { summary: summarizeChange(now, withoutLayout(definition)) });
}
