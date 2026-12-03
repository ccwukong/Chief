import { availableAdapters, resolveServers, unknownAdapter } from "../adapters/index.ts";
import { providerChosenOff } from "../providers.ts";
import { agentFolder } from "../paths.ts";
import { resolveSandbox, sandboxStatus } from "../sandbox/sandbox.ts";
import type { Store } from "../store/store.ts";
import type { GateRow, RunRow } from "../store/types.ts";
import { TERMINAL_NODE, TERMINAL_RUN } from "../store/types.ts";
import { isAlive, killOrphan } from "../util/proc.ts";
import { executableNodes, leafSteps, predecessors, topoOrder } from "../workflow/load.ts";
import { changesBetween, createWorktree, folderTree, removeWorktree } from "../worktree.ts";
import { renderString } from "../workflow/template.ts";
import { expandDir } from "../paths.ts";
import { render } from "./context.ts";
import type { Workflow } from "../workflow/schema.ts";
import { buildScope, event, getRun, now, type Ctx } from "./context.ts";
import { defaultAdapter, execNode, widenedScripts } from "./runners.ts";
import { mkdirSync } from "node:fs";
import { mergeInputs, missingInputs, missingInputsMessage, missingRequired, requiredFieldsMessage } from "../workflow/inputs.ts";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export class EngineError extends Error {}

/** The repository the workflow names, else its own folder; its MCP servers are read there. */
export const workFolder = (wf: Workflow, baseDir: string, inputs?: Record<string, unknown>) => {
  if (!wf.repo) return baseDir;
  if (!wf.repo.path.includes("{{")) return expandDir(wf.repo.path, baseDir);
  // 19.1: a repository given by an input is known only when the run's inputs are; until then, the workflow's folder.
  try {
    const path = String(renderString(wf.repo.path, { inputs: mergeInputs(wf.inputs, inputs ?? {}) })).trim();
    return path && !path.includes("{{") ? expandDir(path, baseDir) : baseDir;
  } catch { return baseDir; }
};

const makeCtx = (store: Store, run: RunRow): Ctx => ({
  store, runId: run.id, def: run.definition as Workflow,
  // A run in a worktree works in the copy but reads MCP servers from the repository itself.
  baseDir: run.worktree?.dir ?? run.base_dir ?? process.cwd(),
  mcpDir: run.worktree ? run.worktree.repo : undefined,
  changes: 0, retryFailed: false,
});

/** Machine-dependent checks: MCP servers known, sandbox backend present, sandbox paths legal, widened scripts approved. */
export function preflight(store: Store, wf: Workflow, ownDir: string, workflowId: number | null): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const baseDir = workFolder(wf, ownDir);
  for (const { top, node } of leafSteps(wf)) {
    if (node.type !== "workflow") continue;
    if (node.workflow.includes("{{")) continue; // 19.2: chosen when the step runs, and checked then
    const target = store.getWorkflow(node.workflow);
    if (!target) errors.push(`node "${top.id}": workflow "${node.workflow}" not found`);
    else if (target.archived_at) errors.push(`node "${top.id}": workflow "${node.workflow}" is archived`);
  }
  const ctxLike = { def: wf, store } as Ctx;
  const sb = sandboxStatus();
  for (const { top, node } of executableNodes(wf)) {
    const specs: any[] = [node, ...(node.compensate ? [{ ...node.compensate, type: node.compensate.run ? "script" : "agent", mcp: node.compensate.mcp ?? node.mcp, sandbox: node.compensate.sandbox ?? node.sandbox, cwd: node.cwd, agent: node.agent }] : [])];
    const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : isAbsolute(p) ? p : resolve(baseDir, p));
    for (const spec of specs) {
      if (spec.type === "agent") {
        const adapter = defaultAdapter(ctxLike, spec);
        if (!availableAdapters().includes(adapter)) { errors.push(`node "${top.id}": ${unknownAdapter(adapter)}`); continue; }
        if (providerChosenOff(store, adapter)) { errors.push(`node "${top.id}": the agent CLI "${adapter}" is turned off in Settings (Providers)`); continue; }
        errors.push(...resolveServers(store, adapter, spec.mcp, agentFolder(spec, baseDir)).errors.map((e) => `node "${top.id}": ${e}`));
      } else {
        if (!sb.available) errors.push(`node "${top.id}": ${spec.type} steps are disabled: ${sb.reason}`);
        errors.push(...resolveSandbox(spec.sandbox, spec.cwd ? expand(spec.cwd) : baseDir).errors.map((e) => `node "${top.id}": sandbox: ${e}`));
      }
    }
  }
  for (const w of widenedScripts(wf, baseDir)) {
    if (!w.hash) { errors.push(`node "${w.nodeId}": script not found: ${w.path}`); continue; }
    const approved = workflowId == null ? null : store.getApproval(workflowId, w.key);
    if (approved !== w.hash) errors.push(`node "${w.nodeId}": widens the sandbox (${describeWidening(w.sandbox)}) and is not approved for ${w.path.includes(": ") ? "its current command, the files it runs and" : "the current script and"} its sandbox settings; run \`chief workflow approve ${wf.name}\``);
  }
  return { errors: [...new Set(errors)], warnings };
}

export const describeWidening = (sb: any) =>
  [sb?.network ? "network" : null, sb?.write?.length ? `write: ${sb.write.join(", ")}` : null, sb?.env?.length ? `env: ${sb.env.join(", ")}` : null].filter(Boolean).join("; ");

/** The caller then calls `driveRun`. */
export function startRun(store: Store, workflowName: string, inputs: Record<string, unknown> = {}, budget: { "warn-usd"?: number; "max-usd"?: number } | null = null, parentRunId: number | null = null, startFrom: string | null = null, fromInputSet: { id: number; name: string } | null = null, link: { callerRunId?: number | null; callerNodeRunId?: number | null; detached?: boolean; key?: string | null; queued?: boolean } = {}): RunRow {
  const wf = store.getWorkflow(workflowName);
  if (!wf) throw new EngineError(`workflow "${workflowName}" not found`);
  // Recursion through nested workflows can only be checked here, where the chain of callers is known.
  const chain: string[] = [];
  for (let up = link.callerRunId ? store.getRun(link.callerRunId) : null; up; up = up.caller_run_id ? store.getRun(up.caller_run_id) : null) {
    chain.push(store.getWorkflow(up.workflow_id)?.name ?? `#${up.id}`);
    if (chain.length > 8) break;
  }
  if (chain.includes(wf.name)) throw new EngineError(`"${wf.name}" would run inside itself (${[...chain].reverse().join(" → ")} → ${wf.name})`);
  if (chain.length > 8) throw new EngineError(`workflows are nested more than 8 deep (${[...chain].reverse().join(" → ")})`);
  // Checked here so every entry point (API, CLI, rerun, schedule) is covered (15.2).
  if (wf.archived_at) throw new EngineError(`workflow "${wf.name}" is archived. Unarchive it to run it.`);
  const pre = preflight(store, wf.definition, wf.base_dir ?? process.cwd(), wf.id);
  if (pre.errors.length) throw new EngineError(`cannot run "${wf.name}":\n- ${pre.errors.join("\n- ")}`);
  const merged = mergeInputs(wf.definition.inputs, inputs);
  const required = missingRequired(wf.definition, merged);
  if (required.length) throw new EngineError(requiredFieldsMessage(`run "${wf.name}"`, required));
  const missing = missingInputs(wf.definition, merged);
  if (missing.length) throw new EngineError(missingInputsMessage(`run "${wf.name}"`, missing, merged));
  // Created lazily: the designer must not create folders while a path is being typed.
  if (wf.base_dir) { try { mkdirSync(wf.base_dir, { recursive: true }); } catch { /* a node that needs it reports the problem */ } }
  const run = store.createRun(wf, inputs, budget && Object.keys(budget).length ? budget : null, parentRunId, startFrom, fromInputSet, link);
  store.addEvent(run.id, "run_created", { workflow: wf.name, version: wf.version, inputs, ...(fromInputSet ? { input_set_id: fromInputSet.id, input_set_name: fromInputSet.name } : {}) });
  store.addMessage(run.id, { direction: "user", kind: "run_input", content: JSON.stringify(merged, null, 2), meta: { workflow: wf.name, version: wf.version, budget } });
  return run;
}

/**
 * A new run of the workflow as it is now, with the old run's inputs and budget; the caller then calls `driveRun`. With
 * `from`, earlier steps are not run: `buildScope` reads their results from the old run through `parent_run_id`.
 */
export function rerunRun(store: Store, runId: number, from?: string | null): RunRow {
  const old = store.getRun(runId);
  if (!old) throw new EngineError(`run ${runId} not found`);
  const wf = store.getWorkflow(old.workflow_id);
  if (!wf) throw new EngineError(`the workflow of run ${runId} no longer exists`);
  const startedAt = from ? String(from) : "";
  if (startedAt) {
    const order = topoOrder(wf.definition);
    if (!order.includes(startedAt)) throw new EngineError(`step "${startedAt}" is not a step of "${wf.name}" in version ${wf.version}`);
    // Every earlier step must have completed in the old run.
    const missing = order.slice(0, order.indexOf(startedAt)).filter((id) => {
      const nr = old.definition && store.latestNodeRun(old.id, id);
      return nr?.status !== "completed";
    });
    if (missing.length) throw new EngineError(`cannot start at "${startedAt}": ${missing.join(", ")} ${missing.length === 1 ? "did" : "did"} not complete in run ${old.id}. Start from ${missing[0]} or earlier.`);
  }
  const inputs = mergeInputs(old.definition?.inputs, old.inputs);
  const run = startRun(store, wf.name, inputs, old.budget, old.id, startedAt || null);
  store.addEvent(run.id, "run_rerun", { of: old.id, workflow_version: wf.version, earlier_version: old.workflow_version, from: startedAt || null });
  store.addMessage(run.id, {
    direction: "system", kind: "rerun",
    content: startedAt
      ? `Run ${old.id} run again starting at step "${startedAt}": the steps before it keep the results they returned in run ${old.id} and are not run again.${wf.version !== old.workflow_version ? ` On the workflow as it is now (version ${wf.version}; run ${old.id} used version ${old.workflow_version}).` : ""}`
      : `Run ${old.id} run again, with the inputs it ran with${wf.version !== old.workflow_version ? `, on the workflow as it is now (version ${wf.version}; run ${old.id} used version ${old.workflow_version})` : ""}.`,
    meta: { of: old.id, from: startedAt || null },
  });
  return run;
}

/** 20.6: the run's copy of the repository as the failure left it, so a retry can be told what a person changed since. */
async function keepFolderAtFailure(ctx: Ctx) {
  const wt = getRun(ctx).worktree;
  if (!wt) return;
  const tree = await folderTree(wt.dir);
  if (tree) ctx.store.updateRun(ctx.runId, { worktree: { ...wt, at_failure: tree } });
}

/** Read once when a failed run is resumed; recorded as an event, and the mark is cleared so it is told only once. */
async function changesSinceFailure(ctx: Ctx) {
  const wt = getRun(ctx).worktree;
  if (!wt?.at_failure) return null;
  const tree = await folderTree(wt.dir);
  const changes = tree ? await changesBetween(wt.dir, wt.at_failure, tree) : null;
  const { at_failure: _, ...rest } = wt;
  ctx.store.updateRun(ctx.runId, { worktree: rest });
  if (changes) event(ctx, "person_changes", { files: changes.files });
  return changes;
}

/** Worktree removals in flight; `driveRun` awaits them so `chief run` does not exit with one half done. */
const cleanups = new Set<Promise<void>>();
/** 18.8: a command that cancels a parked run returns only once its copy of the repository is gone. */
export async function settleCleanups(): Promise<void> {
  await Promise.allSettled([...cleanups]);
}

function dropWorktree(store: Store, runId: number) {
  const run = store.getRun(runId);
  if (!run?.worktree || (run.definition as Workflow)?.repo?.keep) return;
  const p: Promise<void> = removeWorktree(run.worktree).catch(() => { /* a folder left behind is found by `git worktree prune` */ }).finally(() => { cleanups.delete(p); });
  cleanups.add(p);
}

function cancelNow(ctx: Ctx, reason = "cancelled") {
  // The runs this one started and is waiting for end with it.
  for (const child of ctx.store.calledRuns(ctx.runId)) {
    if (child.detached || TERMINAL_RUN.includes(child.status)) continue;
    try { requestCancel(ctx.store, child.id); } catch { /* already over */ }
  }
  for (const nr of ctx.store.nodeRuns(ctx.runId)) {
    if (!TERMINAL_NODE.includes(nr.status)) ctx.store.updateNodeRun(nr.id, { status: "cancelled", finished_at: now() });
  }
  ctx.store.cancelGates(ctx.runId);
  ctx.store.updateRun(ctx.runId, { status: "cancelled", requested_action: null, finished_at: now(), error: reason });
  event(ctx, "run_cancelled", { reason });
  dropWorktree(ctx.store, ctx.runId);
}

/** Partial rerun: the steps before `start_from` that completed in the parent; never executed here. */
function keptFromParent(ctx: Ctx): string[] {
  const parentId = getRun(ctx).parent_run_id;
  if (!parentId) return [];
  const parent = ctx.store.getRun(parentId);
  if (!parent) return [];
  // Read from `start_from`, not inferred from attempts, which the first pass changes.
  const start = getRun(ctx).start_from;
  if (!start) return [];
  const order = topoOrder(ctx.def);
  const at = order.indexOf(start);
  if (at <= 0) return [];
  return order.slice(0, at).filter((id) => ctx.store.latestNodeRun(parentId, id)?.status === "completed");
}

/** One pass over the DAG in dependency order: every node whose predecessors completed gets a chance to move. */
async function pass(ctx: Ctx) {
  const keptIds = keptFromParent(ctx);
  const kept = new Set(keptIds);
  // Recorded once, on the first pass.
  if (keptIds.length && !ctx.store.nodeRuns(ctx.runId).some((r) => r.status !== "pending" && r.status !== "cancelled")) {
    const start = topoOrder(ctx.def).find((id) => !kept.has(id));
    if (start) ctx.store.addMessage(ctx.runId, {
      node_id: start, direction: "system", kind: "resumed_from",
      content: `This run starts at step "${start}". The results of ${keptIds.join(", ")} are run #${getRun(ctx).parent_run_id}'s and are not run again here.`,
      meta: { from: getRun(ctx).parent_run_id, kept: keptIds },
    });
  }
  for (const id of topoOrder(ctx.def)) {
    if (getRun(ctx).requested_action) return;
    if (kept.has(id)) continue;
    // A predecessor kept from the parent counts as completed.
    const parent = getRun(ctx).parent_run_id;
    const done = (p: string) => ctx.store.latestNodeRun(ctx.runId, p)?.status === "completed" || (parent != null && kept.has(p) && ctx.store.latestNodeRun(parent, p)?.status === "completed");
    const ready = predecessors(ctx.def, id).every(done);
    if (!ready) continue;
    const node = ctx.def.nodes.find((n) => n.id === id)!;
    const nr = await execNode(ctx, node, buildScope(ctx));
    if (nr.status === "failed") return;
  }
}

function finalize(ctx: Ctx) {
  // A step kept from the parent has no attempt here; its parent attempt counts.
  const parent = getRun(ctx).parent_run_id;
  const kept = new Set(keptFromParent(ctx));
  const tops = ctx.def.nodes.map((n) => ctx.store.latestNodeRun(ctx.runId, n.id)
    ?? (parent != null && kept.has(n.id) ? ctx.store.latestNodeRun(parent, n.id) : undefined));
  const failed = tops.find((t) => t?.status === "failed");
  if (failed) {
    ctx.store.updateRun(ctx.runId, { status: "failed", error: `node "${failed.node_id}": ${failed.error}`, finished_at: now() });
    return event(ctx, "run_failed", { node_id: failed.node_id, error: failed.error });
  }
  // Waiting on a person, on the clock (a `wait` step's gate), or on a run this one started that is itself waiting.
  if (ctx.store.gates({ runId: ctx.runId, status: "waiting" }).length || ctx.store.nodeRuns(ctx.runId).some((n) => n.node_type === "workflow" && n.status === "waiting_gate")) {
    ctx.store.updateRun(ctx.runId, { status: "waiting_gate" });
    return event(ctx, "run_waiting", {});
  }
  if (tops.every((t) => t?.status === "completed")) {
    ctx.store.updateRun(ctx.runId, { status: "completed", finished_at: now(), error: null });
    dropWorktree(ctx.store, ctx.runId);
    return event(ctx, "run_completed", {});
  }
  if (ctx.store.nodeRuns(ctx.runId).some((n) => n.status === "interrupted")) {
    ctx.store.updateRun(ctx.runId, { status: "paused" });
    return event(ctx, "run_paused", {});
  }
  ctx.store.updateRun(ctx.runId, { status: "failed", error: "no node can make progress", finished_at: now() });
  event(ctx, "run_failed", { error: "no node can make progress" });
}

/** Runs this process is driving: one loop per run, whoever asks. */
const driving = new Set<number>();

/** Advance a run until it ends, pauses or waits on a gate. Any process may call this; only one at a time owns a run. */
export async function driveRun(store: Store, runId: number, opts: { retryFailed?: boolean } = {}): Promise<RunRow> {
  if (driving.has(runId)) return store.getRun(runId)!;
  if (!store.claimRun(runId, process.pid, isAlive)) return store.getRun(runId)!;
  driving.add(runId);
  try {
    let run = store.getRun(runId)!;
    if (!["pending", "running", "waiting_gate"].includes(run.status)) return run;
    if (run.queued) store.updateRun(runId, { queued: 0 });
    // The run's worktree, made once before its first step (17.4).
    const repo = (run.definition as Workflow).repo;
    if (repo && !run.worktree) {
      try {
        const scope = { inputs: mergeInputs((run.definition as Workflow).inputs, run.inputs) };
        const branch = repo.branch === undefined ? undefined : String(render({ store, runId } as Ctx, null, repo.branch, scope)).trim();
        // 19.1: the repository itself may come from an input.
        const path = String(render({ store, runId } as Ctx, null, repo.path, scope)).trim();
        if (!path) throw new Error("repo: the repository's path is empty; give the input it is read from");
        const base = repo.base === undefined ? undefined : String(render({ store, runId } as Ctx, null, repo.base, scope)).trim();
        const wt = await createWorktree({ ...repo, path, branch, base }, run.base_dir ?? process.cwd(), runId);
        store.updateRun(runId, { worktree: wt });
        store.addEvent(runId, "worktree_created", wt);
        run = store.getRun(runId)!;
      } catch (e: any) {
        store.updateRun(runId, { status: "failed", error: String(e?.message ?? e), finished_at: now() });
        store.addEvent(runId, "run_failed", { error: String(e?.message ?? e) });
        return store.getRun(runId)!;
      }
    }
    const ctx = makeCtx(store, run);
    ctx.retryFailed = !!opts.retryFailed;
    if (ctx.retryFailed) ctx.personChanges = await changesSinceFailure(ctx);
    if (run.status === "pending") event(ctx, "run_started", {});
    store.updateRun(runId, { status: "running", started_at: run.started_at ?? now() });
    for (;;) {
      run = getRun(ctx);
      if (run.requested_action === "cancel") { cancelNow(ctx); break; }
      if (run.requested_action === "pause") {
        store.updateRun(runId, { status: "paused", requested_action: null });
        event(ctx, "run_paused", {});
        break;
      }
      ctx.changes = 0;
      await pass(ctx);
      ctx.retryFailed = false;
      if (ctx.changes === 0 && !getRun(ctx).requested_action) {
        finalize(ctx);
        if (getRun(ctx).status === "failed") await keepFolderAtFailure(ctx);
        break;
      }
    }
  } finally {
    driving.delete(runId);
    store.releaseRun(runId, process.pid);
  }
  await Promise.allSettled([...cleanups]);
  // Wake a caller parked on this run; a running caller notices by itself.
  const ended = store.getRun(runId)!;
  if (ended.caller_run_id && !ended.detached) {
    const caller = store.getRun(ended.caller_run_id);
    const step = ended.caller_node_run_id ? store.getNodeRun(ended.caller_node_run_id) : null;
    if (caller?.status === "waiting_gate" && step?.status === "waiting_gate" && ended.status !== "waiting_gate" && !ownedLive(caller)) await driveRun(store, caller.id);
  }
  // A feedback gate answered with "restart" queued a follow-up run.
  for (const child of store.childRuns(runId)) if (child.status === "pending") await driveRun(store, child.id);
  return store.getRun(runId)!;
}

const ownedElsewhere = (run: RunRow) => !!run.owner_pid && run.owner_pid !== process.pid && isAlive(run.owner_pid);
const ownedLive = (run: RunRow) => !!run.owner_pid && isAlive(run.owner_pid);

/** Pause: in-flight CLI processes get SIGINT and their nodes become `interrupted`, keeping the session id. */
export function requestPause(store: Store, runId: number): RunRow {
  const run = mustRun(store, runId);
  if (TERMINAL_RUN.includes(run.status) || run.status === "paused" || run.status === "reverting") throw new EngineError(`run ${runId} is ${run.status}; nothing to pause`);
  if (run.status === "running" && ownedLive(run)) store.updateRun(runId, { requested_action: "pause" });
  else { store.updateRun(runId, { status: "paused", requested_action: null }); store.addEvent(runId, "run_paused", {}); }
  // Attached (non-detached) child runs pause with it.
  for (const child of store.calledRuns(runId)) {
    if (child.detached || TERMINAL_RUN.includes(child.status) || child.status === "paused") continue;
    try { requestPause(store, child.id); } catch { /* nothing to pause */ }
  }
  return store.getRun(runId)!;
}

/** Resume a paused, interrupted or failed run. The caller then calls `driveRun` with the returned options. */
export function resumeRun(store: Store, runId: number): { run: RunRow; retryFailed: boolean } {
  const run = mustRun(store, runId);
  if (!["paused", "interrupted", "failed"].includes(run.status)) throw new EngineError(`run ${runId} is ${run.status}; only paused, interrupted or failed runs can be resumed`);
  if (ownedElsewhere(run)) throw new EngineError(`run ${runId} is still owned by process ${run.owner_pid}`);
  store.updateRun(runId, { status: "running", requested_action: null, error: null, finished_at: null });
  store.addEvent(runId, "run_resumed", { from: run.status });
  return { run: store.getRun(runId)!, retryFailed: run.status === "failed" };
}

export function requestCancel(store: Store, runId: number): RunRow {
  const run = mustRun(store, runId);
  if (TERMINAL_RUN.includes(run.status)) throw new EngineError(`run ${runId} is already ${run.status}`);
  if (run.status === "running" && ownedLive(run)) {
    store.updateRun(runId, { requested_action: "cancel" });
    for (const child of store.calledRuns(runId)) {
      if (child.detached || TERMINAL_RUN.includes(child.status)) continue;
      try { requestCancel(store, child.id); } catch { /* already over */ }
    }
  } else cancelNow(makeCtx(store, run));
  return store.getRun(runId)!;
}

function validateAnswer(gate: GateRow, a: any): string | null {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "the answer must be a JSON object";
  if (gate.kind === "ask") {
    const values = a.values;
    if (!values || typeof values !== "object" || Array.isArray(values)) return "`values` must be an object with one entry per question";
    for (const f of gate.payload.fields as any[]) {
      const v = values[f.id];
      const missing = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
      if (missing) { if (f.required) return `"${f.id}" (${f.label}) needs an answer`; continue; }
      const inRange = (i: any) => Number.isInteger(i) && i >= 0 && i < f.options.length;
      if (f.type === "choose-many" && (!Array.isArray(v) || !v.every(inRange))) return `"${f.id}" must be a list of option numbers between 0 and ${f.options.length - 1}`;
      if (f.type === "choose-one" && !inRange(v)) return `"${f.id}" must be one option number between 0 and ${f.options.length - 1}`;
      if (f.type === "yes-no" && typeof v !== "boolean") return `"${f.id}" must be true or false`;
      if ((f.type === "text" || f.type === "long-text") && typeof v !== "string") return `"${f.id}" must be text`;
    }
    const unknown = Object.keys(values).filter((k) => !gate.payload.fields.some((f: any) => f.id === k));
    if (unknown.length) return `unknown question${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`;
  } else if (gate.kind === "select") {
    const modes: string[] = gate.payload.modes ?? [];
    const mode = a.mode ?? "one-by-one";
    if (!modes.includes(mode)) return `mode must be one of: ${modes.join(", ")}`;
    if (mode === "one-by-one" && (!Array.isArray(a.selected) || a.selected.some((i: any) => !Number.isInteger(i) || i < 0 || i >= gate.payload.items.length))) return "`selected` must be a list of item indexes";
    if (a["run-mode"] && !["sequential", "parallel"].includes(a["run-mode"])) return "`run-mode` must be sequential or parallel";
  } else if (gate.kind === "approve") {
    // "revise" is offered only where there is a next round to send it to.
    const offered = gate.payload?.revise ? ["approve", "revise", "reject"] : ["approve", "reject"];
    if (!offered.includes(a.decision)) return `\`decision\` must be ${offered.map((d) => `"${d}"`).join(" or ")}, or give \`approved\`: true or false (chief gate approve / reject do the same)`;
    if (a.decision === "revise" && !String(a.text ?? "").trim()) return "say what should change: `text` is what the next round is given";
  } else {
    const options: string[] = gate.payload.options ?? [];
    if (a.option != null && options.length && !options.includes(a.option)) return `option must be one of: ${options.join(", ")}`;
    if (a.text != null && typeof a.text !== "string") return "`text` must be a string";
  }
  return null;
}

/** Record a gate answer. Returns whether the caller should drive the run (nobody else is). */
export function answerGate(store: Store, gateId: number, answer: any): { gate: GateRow; drive: boolean } {
  const gate = store.getGate(gateId);
  if (!gate) throw new EngineError(`gate ${gateId} not found`);
  if (gate.status !== "waiting") throw new EngineError(`gate ${gateId} is ${gate.status === "consumed" ? "already answered" : gate.status}`);
  // 18.10: an approve gate's result is `{approved, value, text}`, so that shape is accepted as an answer too.
  if (gate.kind === "approve" && answer && typeof answer === "object" && !Array.isArray(answer) && answer.decision === undefined && typeof answer.approved === "boolean") {
    const { approved, ...rest } = answer;
    answer = { ...rest, decision: approved ? "approve" : "reject" };
  }
  const problem = validateAnswer(gate, answer);
  if (problem) throw new EngineError(`invalid answer for ${gate.kind} gate: ${problem}`);
  store.answerGate(gateId, answer);
  store.addEvent(gate.run_id, "gate_answered", { gate_id: gateId, kind: gate.kind, reason: gate.reason, answer }, gate.node_run_id);
  store.addMessage(gate.run_id, { node_run_id: gate.node_run_id, node_id: gate.node_id, direction: "user", kind: "gate_answer", content: JSON.stringify(answer, null, 2), meta: { gate_id: gateId, kind: gate.kind, reason: gate.reason } });
  const run = store.getRun(gate.run_id)!;
  return { gate: store.getGate(gateId)!, drive: run.status === "waiting_gate" && !ownedLive(run) };
}

/** Crash recovery: a `running` run whose owner process is gone becomes `interrupted`. */
export function recover(store: Store): number[] {
  const recovered: number[] = [];
  for (const run of store.runsByStatus(["running", "reverting"])) {
    // Runs at process start: a run owned by this very pid is stale too (node --watch reloads in-process; pids are reused).
    if (run.owner_pid !== process.pid && ownedLive(run)) continue;
    for (const nr of store.nodeRuns(run.id)) {
      if (nr.status !== "running") continue;
      // The agent or script may have outlived the chief process that started it.
      if (nr.state?.child) killOrphan(nr.state.child);
      store.updateNodeRun(nr.id, { status: "interrupted" });
    }
    store.updateRun(run.id, { status: "interrupted", owner_pid: null, requested_action: null });
    store.addEvent(run.id, "run_interrupted", { reason: "owner process is gone" });
    recovered.push(run.id);
  }
  return recovered;
}

function mustRun(store: Store, id: number): RunRow {
  const run = store.getRun(id);
  if (!run) throw new EngineError(`run ${id} not found`);
  return run;
}

export { makeCtx, cancelNow, mustRun };

/**
 * 21.2: the workflow's `max-concurrent` and the runs holding its slots, when a new run would go past it; null when it may
 * start. The limit is the workflow's as it is now (falling back to the run's own copy for a removed workflow).
 */
export function concurrencyBlock(store: Store, run: RunRow): { limit: number; open: number[]; workflow: string } | null {
  const wf = store.getWorkflow(run.workflow_id);
  const limit = Number((wf?.definition as any)?.["max-concurrent"] ?? (run.definition as any)?.["max-concurrent"]) || 0;
  if (limit < 1) return null;
  const open = store.openRuns(run.workflow_id, run.id);
  return open.length >= limit ? { limit, open, workflow: wf?.name ?? (run.definition as any)?.name ?? "" } : null;
}
