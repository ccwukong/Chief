import type { FolderChanges } from "../worktree.ts";
import { notifyGate } from "../notify.ts";
import type { Store } from "../store/store.ts";
import type { GateRow, MessageDirection, NodeRunRow, NodeRunStatus, RunRow, Usage } from "../store/types.ts";
import type { StopReason } from "../util/proc.ts";
import type { Workflow } from "../workflow/schema.ts";
import { keepInput } from "../files.ts";
import { NOTHING_YET, renderString, renderValue } from "../workflow/template.ts";
import { mergeInputs } from "../workflow/inputs.ts";

/** Everything a runner needs for one run. Run state itself always lives in the database. */
export interface Ctx {
  store: Store;
  runId: number;
  def: Workflow;
  baseDir: string;
  /** Where the steps' MCP servers were read: the repository itself when the run works in a copy of it (17.4). */
  mcpDir?: string;
  /** Bumped on every node status change; a pass with no changes means the run is blocked or done. */
  changes: number;
  /** Set for the first pass after `resume` of a failed run: failed nodes get a new attempt. */
  retryFailed: boolean;
  /** 20.6: on that pass, what a person changed in the run's folder since it failed; given to each step tried again. */
  personChanges?: FolderChanges | null;
}

export const now = () => new Date().toISOString();

export const getRun = (ctx: Ctx): RunRow => ctx.store.getRun(ctx.runId)!;

export function shouldStop(ctx: Ctx): StopReason {
  return getRun(ctx).requested_action ?? null;
}

export function event(ctx: Ctx, type: string, payload: any = {}, nodeRunId: number | null = null) {
  ctx.store.addEvent(ctx.runId, type, payload, nodeRunId);
}

export function setStatus(ctx: Ctx, nr: NodeRunRow, status: NodeRunStatus, patch: Parameters<Store["updateNodeRun"]>[1] = {}) {
  const terminal = status === "completed" || status === "failed" || status === "cancelled";
  ctx.store.updateNodeRun(nr.id, {
    status,
    ...(status === "running" && !nr.started_at ? { started_at: now() } : {}),
    ...(terminal ? { finished_at: now() } : {}),
    ...patch,
  });
  ctx.changes++;
  event(ctx, `node_${status}`, { node_id: nr.node_id, item_index: nr.item_index, attempt: nr.attempt, phase: nr.phase, ...(patch.error ? { error: patch.error } : {}) }, nr.id);
}

/** Append to the run's full record (see `run_messages`). */
export function record(ctx: Ctx, nr: NodeRunRow | null, direction: MessageDirection, kind: string, content: string, meta?: any) {
  ctx.store.addMessage(ctx.runId, { node_run_id: nr?.id ?? null, node_id: nr?.node_id ?? null, direction, kind, content, meta });
}

export const fail = (ctx: Ctx, nr: NodeRunRow, error: string) => setStatus(ctx, nr, "failed", { error });

export function openGate(ctx: Ctx, v: { nodeRun?: NodeRunRow | null; kind: GateRow["kind"]; reason: GateRow["reason"]; payload: any }): GateRow {
  const gate = ctx.store.createGate({ run_id: ctx.runId, node_run_id: v.nodeRun?.id ?? null, node_id: v.nodeRun?.node_id ?? null, kind: v.kind, reason: v.reason, payload: v.payload });
  ctx.changes++;
  event(ctx, "gate_opened", { gate_id: gate.id, kind: gate.kind, reason: gate.reason, node_id: gate.node_id }, v.nodeRun?.id ?? null);
  record(ctx, v.nodeRun ?? null, "system", "gate_question", JSON.stringify(v.payload, null, 2), { gate_id: gate.id, kind: gate.kind, reason: gate.reason });
  notifyGate(ctx.store, gate, ctx.def.name);
  return gate;
}

/** Template scope: inputs, outputs of completed top-level nodes, plus node-local extras. */
export function buildScope(ctx: Ctx, extra: Record<string, unknown> = {}) {
  const run = getRun(ctx);
  // `output` is the step's JSON result; `reply` is what an agent wrote besides it.
  const nodes: Record<string, { output: any; reply: string; files?: any[]; node_run_id?: number }> = {};
  for (const n of ctx.def.nodes) {
    // On a partial rerun, a step not run here reads the parent run's result (see rerunRun); it is not copied in.
    const here = ctx.store.latestNodeRun(ctx.runId, n.id);
    const nr = here?.status === "completed" ? here : parentResult(ctx, n.id);
    if (nr?.status === "completed") nodes[n.id] = { output: nr.output, reply: typeof nr.state?.reply === "string" ? nr.state.reply : "", ...(Array.isArray(nr.state?.files) ? { files: nr.state.files, node_run_id: nr.id } : {}) };
  }
  return {
    // Merged level by level: a nested default survives a run input beside it.
    inputs: mergeInputs(ctx.def.inputs, run.inputs),
    nodes,
    "last-run": lastRun(ctx, run),
    ...extra,
  };
}

/**
 * 19.6: the latest completed run of this workflow before this one, as `{{last-run.nodes.<step>.output…}}` and
 * `{{last-run.inputs…}}`. In a first run every field reads as empty text, so a prompt can always mention it.
 */
function lastRun(ctx: Ctx, run: RunRow): Record<string | symbol, unknown> {
  const prev = ctx.store.previousCompletedRun(run.workflow_id, run.id);
  if (!prev) return { [NOTHING_YET]: true };
  // A step that did not complete in that run reads as empty too.
  const nodes: Record<string | symbol, unknown> = { [NOTHING_YET]: true };
  for (const n of (prev.definition as any)?.nodes ?? []) {
    const nr = ctx.store.latestNodeRun(prev.id, n.id);
    if (nr?.status === "completed") nodes[n.id] = { output: nr.output, reply: typeof nr.state?.reply === "string" ? nr.state.reply : "" };
  }
  return { id: prev.id, finished_at: prev.finished_at, inputs: mergeInputs((prev.definition as any)?.inputs, prev.inputs), nodes };
}

/** The attempt of the run this one continues (`parent_run_id`) for a step, when it completed there. */
function parentResult(ctx: Ctx, nodeId: string): NodeRunRow | null {
  const parentId = getRun(ctx).parent_run_id;
  if (!parentId) return null;
  const nr = ctx.store.latestNodeRun(parentId, nodeId);
  return nr?.status === "completed" ? nr : null;
}

/** For scripts, gates, inputs and conditions: every value goes in whole. */
export const render = (_ctx: Ctx, _nr: NodeRunRow | null, text: string, scope: any) => renderString(text, scope);
export const renderAny = (_ctx: Ctx, _nr: NodeRunRow | null, value: unknown, scope: any) => renderValue(value, scope);

const PREVIEW_CHARS = 2000;
export const sizeLimit = (ctx: Ctx) => ctx.store.getSetting<number>("output-size-limit", 20_000);

/**
 * 26.13: a value for an agent's prompt, never cut. Over the size limit it is kept as a file the agent is told to read;
 * with `canRead` false (no tools, or the CLI's own rules might refuse the file) it goes into the prompt whole.
 */
export function forPrompt(ctx: Ctx, nr: NodeRunRow, ref: string, value: unknown, text: string, canRead: boolean): string {
  const limit = sizeLimit(ctx);
  if (text.length <= limit) return text;
  let file: string | null = null;
  if (canRead) { try { file = keepInput(ctx.runId, nr.id, ref, value); } catch { /* not writable: the prompt gets all of it */ } }
  event(ctx, "output_large", { ref, chars: text.length, file, node_id: nr.node_id }, nr.id);
  if (!file) return text;
  const shown = Math.min(limit, PREVIEW_CHARS);
  return `${text.slice(0, shown)}\n…[Chief: these are the first ${shown} of ${text.length} characters. The whole of it is in the file ${file} . Read that file to its end, in several reads if needed, before you use this.]`;
}
export const renderPrompt = (ctx: Ctx, nr: NodeRunRow, text: string, scope: any, canRead: boolean) =>
  renderString(text, scope, { large: { maxChars: sizeLimit(ctx), put: (ref, value, s) => forPrompt(ctx, nr, ref, value, s, canRead) } });

export function refreshTotals(ctx: Ctx) {
  let tin = 0, tout = 0, cost = 0;
  for (const nr of ctx.store.nodeRuns(ctx.runId)) {
    const u = nr.usage as Usage | null;
    if (!u) continue;
    tin += u.input_tokens + u.cache_read_tokens + u.cache_write_tokens;
    tout += u.output_tokens;
    cost += u.cost_usd;
  }
  ctx.store.updateRun(ctx.runId, { tokens_in: tin, tokens_out: tout, cost_usd: cost });
}

/** Budget for a run: the `default-budget` setting, overridden by the workflow, overridden by the run. */
export function effectiveBudget(store: Store, run: RunRow): { "warn-usd"?: number; "max-usd"?: number } {
  return { ...store.getSetting("default-budget", {}), ...(run.definition?.budget ?? {}), ...(run.budget ?? {}) };
}

/** Called before any node starts work: true when the run must not spend more until the budget gate is answered. */
export function budgetBlocked(ctx: Ctx): boolean {
  const run = getRun(ctx);
  const budget = effectiveBudget(ctx.store, run);
  const warn = budget["warn-usd"], max = budget["max-usd"];
  if (warn && run.cost_usd >= warn && !ctx.store.events(ctx.runId).some((e) => e.type === "budget_warning")) {
    event(ctx, "budget_warning", { cost_usd: run.cost_usd, "warn-usd": warn });
  }
  if (!max || run.cost_usd < max) return false;

  const gate = ctx.store.latestBudgetGate(ctx.runId);
  if (gate?.status === "waiting") return true;
  if (gate?.status === "answered") {
    ctx.store.consumeGate(gate.id);
    ctx.changes++;
    if (gate.answer?.decision === "approve") {
      const step = ctx.def.budget?.["max-usd"] ?? ctx.store.getSetting<any>("default-budget", {})["max-usd"] ?? max;
      // One more step above what is already spent, so "Continue" actually continues.
      const next = typeof gate.answer.value === "number" ? gate.answer.value : Math.max(max, run.cost_usd) + step;
      ctx.store.updateRun(ctx.runId, { budget: { ...(run.budget ?? {}), "max-usd": next } });
      event(ctx, "budget_raised", { "max-usd": next });
      return run.cost_usd >= next ? budgetBlocked(ctx) : false;
    }
    ctx.store.updateRun(ctx.runId, { requested_action: "cancel" });
    event(ctx, "budget_stop", {});
    return true;
  }
  openGate(ctx, { kind: "approve", reason: "budget", payload: { message: `Budget reached: $${run.cost_usd.toFixed(4)} spent, limit $${max.toFixed(2)}. Continue or stop?`, cost_usd: run.cost_usd, "max-usd": max } });
  return true;
}
