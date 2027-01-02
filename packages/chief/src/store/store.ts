import { DatabaseSync, type StatementSync } from "node:sqlite";
import { dbPath } from "../paths.ts";
import { migrations } from "./migrations/index.ts";
import type {
  AssistantThreadRow, EventRow, GateRow, McpServerRow, NodeRunRow, NodeRunStatus, RunRow, RunStatus,
  MessageDirection, MessageRow, ScheduleRow, InputSetRow, SideEffectRow, TakeawayRow, KnowledgeRow, WorkflowRow, AssistantRow, PatternsRow } from "./types.ts";

const MAX_MESSAGE_CHARS = 2_000_000;
/** A definition without its name and the canvas positions of its nodes (neither changes what runs). */
const withoutPositions = (d: any) => ({ ...d, name: undefined, nodes: (d?.nodes ?? []).map(({ position: _p, ...n }: any) => n) });
/** Events that are also part of a run's record as they are (status changes and chief's own decisions). */
const RECORDED_EVENTS = /^(run_(?!created$)|node_|budget_|revert_|restarted$|scheduled$|engine_error$|output_truncated$|side_effect$)/;

const now = () => new Date().toISOString();
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const p = (s: string | null | undefined) => (s == null ? null : JSON.parse(s));

/** Rename `<name>_json` columns to `<name>` and parse them. */
function parseRow<T>(row: any): T {
  if (!row) return row;
  const out: any = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.endsWith("_json")) out[k.slice(0, -5)] = p(v as string | null);
    else out[k] = v;
  }
  // `map` was renamed `for-each` in 16.5; stored rows are never rewritten, so it is translated here on read.
  if (out.node_type === "map") out.node_type = "for-each";
  if (Array.isArray(out.definition?.nodes)) for (const n of out.definition.nodes) if (n?.type === "map") n.type = "for-each";
  return out as T;
}

/**
 * Adapter over `node:sqlite`: binds `undefined`/booleans as null/0/1 (it refuses them otherwise), and every
 * transaction is `BEGIN IMMEDIATE` so two processes cannot interleave a step's writes.
 */
class Database {
  private readonly db: DatabaseSync;
  private readonly cache = new Map<string, StatementSync>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
  }

  exec(sql: string) { this.db.exec(sql); }

  close() { this.cache.clear(); this.db.close(); }

  private statement(sql: string): StatementSync {
    let st = this.cache.get(sql);
    if (!st) { st = this.db.prepare(sql); this.cache.set(sql, st); }
    return st;
  }

  private static bind(params: any[]) {
    return params.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
  }

  query(sql: string) {
    const st = this.statement(sql);
    return {
      get: (...params: any[]) => st.get(...Database.bind(params)),
      all: (...params: any[]) => st.all(...Database.bind(params)),
    };
  }

  run(sql: string, params: any[] = []) {
    const r = this.statement(sql).run(...Database.bind(params));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  /** Returns a runner: call it as `transaction(fn)()`; `.immediate()` is an alias. */
  transaction<T>(fn: () => T) {
    const run = () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        this.db.exec("COMMIT");
        return out;
      } catch (e) {
        try { this.db.exec("ROLLBACK"); } catch { /* the transaction was already closed */ }
        throw e;
      }
    };
    (run as any).immediate = run;
    return run as (() => T) & { immediate: () => T };
  }
}

/** Repository over the single SQLite file. `node:sqlite` is imported only in this directory (`query.ts` opens a second, read-only connection). Synchronous. */
export class Store {
  readonly db: Database;

  constructor(path: string = dbPath()) {
    this.db = new Database(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close() { this.db.close(); }

  private migrate() {
    // The migrations table moved into the `system` schema in migration 003.
    const has = (t: string) => !!this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (has("schema_migrations") && !has("system__migrations")) this.db.exec("ALTER TABLE schema_migrations RENAME TO system__migrations");
    this.db.exec("CREATE TABLE IF NOT EXISTS system__migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const applied = new Set(this.db.query("SELECT id FROM system__migrations").all().map((r: any) => r.id));
    for (const m of migrations) {
      if (applied.has(m.id)) continue;
      this.db.transaction(() => {
        this.db.exec(m.sql);
        this.db.run("INSERT INTO system__migrations (id, name, applied_at) VALUES (?, ?, ?)", [m.id, m.name, now()]);
      })();
    }
  }

  /** Tables are named `<schema>__<table>`; anything else is reported under "(none)". */
  schemas(): Record<string, { table: string; rows: number }[]> {
    const out: Record<string, { table: string; rows: number }[]> = {};
    for (const { name } of this.db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]) {
      const i = name.indexOf("__");
      const schema = i > 0 ? name.slice(0, i) : "(none)";
      const rows = (this.db.query(`SELECT COUNT(*) AS n FROM "${name}"`).get() as any).n as number;
      (out[schema] ??= []).push({ table: i > 0 ? name.slice(i + 2) : name, rows });
    }
    return out;
  }

  appliedMigrations(): { id: number; name: string }[] {
    return this.db.query("SELECT id, name FROM system__migrations ORDER BY id").all() as any;
  }

  private all<T>(sql: string, params: any[] = []): T[] {
    return (this.db.query(sql).all(...params) as any[]).map((r) => parseRow<T>(r));
  }
  private one<T>(sql: string, params: any[] = []): T | null {
    const r = this.db.query(sql).get(...params);
    return r ? parseRow<T>(r) : null;
  }
  private insert(sql: string, params: any[]): number {
    return Number(this.db.run(sql, params).lastInsertRowid);
  }

  // ── settings ────────────────────────────────────────────────────────────
  getSetting<T = any>(key: string, fallback?: T): T {
    const r = this.db.query("SELECT value_json FROM system__settings WHERE key = ?").get(key) as any;
    return r ? JSON.parse(r.value_json) : (fallback as T);
  }
  setSetting(key: string, value: unknown) {
    this.db.run("INSERT INTO system__settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", [key, JSON.stringify(value)]);
  }
  allSettings(): Record<string, any> {
    const out: Record<string, any> = {};
    for (const r of this.db.query("SELECT key, value_json FROM system__settings").all() as any[]) out[r.key] = JSON.parse(r.value_json);
    return out;
  }

  // ── workflows ───────────────────────────────────────────────────────────
  /** Archived included: use where identity matters (names are unique across both). */
  listWorkflows(): WorkflowRow[] { return this.all("SELECT * FROM workflow__definitions ORDER BY name"); }
  /** In service only (15.2). */
  liveWorkflows(): WorkflowRow[] { return this.all("SELECT * FROM workflow__definitions WHERE archived_at IS NULL ORDER BY name"); }
  archivedWorkflows(): WorkflowRow[] { return this.all("SELECT * FROM workflow__definitions WHERE archived_at IS NOT NULL ORDER BY name"); }
  /** Only `archived_at` changes: schedules keep their own `enabled`, and `schedules()` skips archived workflows. */
  setWorkflowArchived(id: number, archived: boolean) {
    this.db.run("UPDATE workflow__definitions SET archived_at = ?, updated_at = ? WHERE id = ?", [archived ? now() : null, now(), id]);
  }
  /**
   * 21.2: the workflow's runs that hold a `max-concurrent` slot — started and not ended: running, waiting (a gate, a
   * `wait`, a window), paused or interrupted, or claimed by a process that is about to drive it. From the database, so
   * `chief run` and `chief serve` count each other's runs.
   */
  openRuns(workflowId: number, excludeId?: number): number[] {
    return (this.all("SELECT id FROM run__runs WHERE workflow_id = ? AND id != ? AND (status IN ('running', 'waiting_gate', 'paused', 'interrupted', 'reverting') OR (status = 'pending' AND owner_pid IS NOT NULL AND queued = 0)) ORDER BY id", [workflowId, excludeId ?? -1]) as { id: number }[]).map((r) => r.id);
  }
  countWorkflowRuns(id: number): number { return (this.one("SELECT COUNT(*) AS n FROM run__runs WHERE workflow_id = ?", [id]) as { n: number }).n; }
  /** The newest run of each workflow, for the designer's workflow menu. */
  latestRunPerWorkflow(): { workflow_id: number; id: number; status: string }[] {
    return this.all("SELECT r.workflow_id AS workflow_id, r.id AS id, r.status AS status FROM run__runs r JOIN (SELECT workflow_id, MAX(id) AS id FROM run__runs GROUP BY workflow_id) m ON r.id = m.id");
  }
  getWorkflow(nameOrId: string | number): WorkflowRow | null {
    return typeof nameOrId === "number" || /^\d+$/.test(String(nameOrId))
      ? this.one("SELECT * FROM workflow__definitions WHERE id = ?", [Number(nameOrId)]) ?? this.one("SELECT * FROM workflow__definitions WHERE name = ?", [String(nameOrId)])
      : this.one("SELECT * FROM workflow__definitions WHERE name = ?", [nameOrId]);
  }
  /**
   * `version` mode: every change is a new version. `autosave` mode: a new version only when the current one has
   * been run, and never for a layout-only change.
   */
  saveWorkflow(name: string, definition: any, baseDir: string | null, mode: "version" | "autosave" = "version"): WorkflowRow {
    const existing = this.getWorkflow(name);
    const t = now();
    if (!existing) {
      this.insert("INSERT INTO workflow__definitions (name, version, definition_json, base_dir, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?)", [name, j(definition), baseDir, t, t]);
    } else if (JSON.stringify(existing.definition) !== JSON.stringify(definition) || existing.base_dir !== baseDir) {
      const layoutOnly = JSON.stringify(withoutPositions(existing.definition)) === JSON.stringify(withoutPositions(definition)) && existing.base_dir === baseDir;
      const wasRun = !!this.db.query("SELECT 1 FROM run__runs WHERE workflow_id = ? AND workflow_version = ? LIMIT 1").get(existing.id, existing.version);
      const bump = mode === "version" || (!layoutOnly && wasRun) ? 1 : 0;
      this.db.run("UPDATE workflow__definitions SET version = version + ?, definition_json = ?, base_dir = ?, updated_at = ? WHERE id = ?", [bump, j(definition), baseDir, t, existing.id]);
    }
    return this.getWorkflow(name)!;
  }
  /** Runs, schedules and approvals refer to the id, so they follow. */
  renameWorkflow(id: number, name: string) {
    this.db.run("UPDATE workflow__definitions SET name = ?, updated_at = ? WHERE id = ?", [name, now(), id]);
  }
  deleteWorkflow(id: number) {
    this.db.run("DELETE FROM workflow__script_approvals WHERE workflow_id = ?", [id]);
    this.db.run("DELETE FROM workflow__schedules WHERE workflow_id = ?", [id]);
    this.db.run("DELETE FROM workflow__definitions WHERE id = ?", [id]);
  }
  workflowHasRuns(id: number): boolean {
    return !!this.db.query("SELECT 1 FROM run__runs WHERE workflow_id = ? LIMIT 1").get(id);
  }

  // ── script approvals ────────────────────────────────────────────────────
  getApproval(workflowId: number, nodeId: string): string | null {
    const r = this.db.query("SELECT script_hash FROM workflow__script_approvals WHERE workflow_id = ? AND node_id = ?").get(workflowId, nodeId) as any;
    return r?.script_hash ?? null;
  }
  setApproval(workflowId: number, nodeId: string, hash: string) {
    this.db.run("INSERT INTO workflow__script_approvals (workflow_id, node_id, script_hash, approved_at) VALUES (?, ?, ?, ?) ON CONFLICT(workflow_id, node_id) DO UPDATE SET script_hash = excluded.script_hash, approved_at = excluded.approved_at", [workflowId, nodeId, hash, now()]);
  }

  // ── runs ────────────────────────────────────────────────────────────────
  createRun(wf: WorkflowRow, inputs: any, budget: any, parentRunId: number | null = null, startFrom: string | null = null, fromInputSet: { id: number; name: string } | null = null, link: { callerRunId?: number | null; callerNodeRunId?: number | null; detached?: boolean; key?: string | null; queued?: boolean } = {}): RunRow {
    const id = this.insert(
      "INSERT INTO run__runs (workflow_id, workflow_version, definition_json, base_dir, inputs_json, budget_json, parent_run_id, start_from, input_set_id, input_set_name, caller_run_id, caller_node_run_id, detached, run_key, queued, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [wf.id, wf.version, j(wf.definition), wf.base_dir, j(inputs ?? {}), j(budget ?? null), parentRunId, startFrom, fromInputSet?.id ?? null, fromInputSet?.name ?? null, link.callerRunId ?? null, link.callerNodeRunId ?? null, link.detached ? 1 : 0, link.key ?? null, link.queued ? 1 : 0, now()],
    );
    return this.getRun(id)!;
  }
  /** The run a caller already started for this key (17.2). */
  runByKey(workflowId: number, key: string): RunRow | null { return this.one("SELECT * FROM run__runs WHERE workflow_id = ? AND run_key = ? ORDER BY id DESC LIMIT 1", [workflowId, key]); }
  /** Runs started by a `workflow` step of this run. */
  calledRuns(callerId: number): RunRow[] { return this.all("SELECT * FROM run__runs WHERE caller_run_id = ? ORDER BY id", [callerId]); }
  queuedRuns(): RunRow[] { return this.all("SELECT * FROM run__runs WHERE queued = 1 AND status = 'pending' ORDER BY id"); }
  /** Newest first: what `keep-runs` prunes from. */
  /** 19.6: the latest completed run of a workflow before a given run. */
  previousCompletedRun(workflowId: number, beforeId: number): RunRow | null { return (this.one("SELECT * FROM run__runs WHERE workflow_id = ? AND status = 'completed' AND id < ? ORDER BY id DESC LIMIT 1", [workflowId, beforeId]) as RunRow | undefined) ?? null; }
  finishedRuns(workflowId: number): RunRow[] { return this.all("SELECT * FROM run__runs WHERE workflow_id = ? AND status IN ('completed', 'cancelled') ORDER BY id DESC", [workflowId]); }
  getRun(id: number): RunRow | null { return this.one("SELECT * FROM run__runs WHERE id = ?", [id]); }
  listRuns(limit = 50, workflowId?: number, offset = 0): (RunRow & { workflow_name: string })[] {
    return workflowId == null
      ? this.all("SELECT r.*, w.name AS workflow_name FROM run__runs r JOIN workflow__definitions w ON w.id = r.workflow_id ORDER BY r.id DESC LIMIT ? OFFSET ?", [limit, offset])
      : this.all("SELECT r.*, w.name AS workflow_name FROM run__runs r JOIN workflow__definitions w ON w.id = r.workflow_id WHERE r.workflow_id = ? ORDER BY r.id DESC LIMIT ? OFFSET ?", [workflowId, limit, offset]);
  }
  countRuns(workflowId?: number): number {
    const r = (workflowId == null
      ? this.db.query("SELECT COUNT(*) AS n FROM run__runs").get()
      : this.db.query("SELECT COUNT(*) AS n FROM run__runs WHERE workflow_id = ?").get(workflowId)) as any;
    return r.n as number;
  }
  /** One transaction. Runs linked to a deleted run lose the link; callers check that the runs are finished. */
  deleteRuns(ids: number[]) {
    if (!ids.length) return;
    const marks = ids.map(() => "?").join(",");
    this.db.transaction(() => {
      for (const t of ["run__messages", "run__events", "run__side_effects", "run__gates", "run__node_runs"]) this.db.run(`DELETE FROM ${t} WHERE run_id IN (${marks})`, ids);
      // Takeaways outlive their run (16.11).
      this.db.run(`UPDATE digest__takeaways SET source_deleted_at = ? WHERE run_id IN (${marks}) AND source_deleted_at IS NULL`, [now(), ...ids]);
      this.db.run(`UPDATE run__runs SET parent_run_id = NULL WHERE parent_run_id IN (${marks})`, ids);
      this.db.run(`UPDATE run__runs SET caller_run_id = NULL, caller_node_run_id = NULL WHERE caller_run_id IN (${marks})`, ids);
      this.db.run(`DELETE FROM run__runs WHERE id IN (${marks})`, ids);
    }).immediate();
  }
  runsByStatus(statuses: RunStatus[]): RunRow[] {
    return this.all(`SELECT * FROM run__runs WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY id`, statuses);
  }
  /** For a step changed while the run is stopped. */
  updateRunDefinition(id: number, definition: unknown) { this.db.run("UPDATE run__runs SET definition_json = ? WHERE id = ?", [j(definition), id]); }
  childRuns(parentId: number): RunRow[] { return this.all("SELECT * FROM run__runs WHERE parent_run_id = ? ORDER BY id", [parentId]); }
  updateRun(id: number, patch: Partial<Record<"status" | "requested_action" | "owner_pid" | "error" | "started_at" | "finished_at" | "tokens_in" | "tokens_out" | "cost_usd" | "queued", any>> & { budget?: any; worktree?: any }) {
    const sets: string[] = []; const vals: any[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === "budget") { sets.push("budget_json = ?"); vals.push(j(v)); } else if (k === "worktree") { sets.push("worktree_json = ?"); vals.push(j(v)); } else { sets.push(`${k} = ?`); vals.push(v); }
    }
    if (!sets.length) return;
    this.db.run(`UPDATE run__runs SET ${sets.join(", ")} WHERE id = ?`, [...vals, id]);
  }
  /** Fails if another live process owns it. */
  claimRun(id: number, pid: number, isAlive: (pid: number) => boolean): boolean {
    return this.db.transaction(() => {
      const r = this.db.query("SELECT owner_pid FROM run__runs WHERE id = ?").get(id) as any;
      if (!r) return false;
      if (r.owner_pid && r.owner_pid !== pid && isAlive(r.owner_pid)) return false;
      this.db.run("UPDATE run__runs SET owner_pid = ? WHERE id = ?", [pid, id]);
      return true;
    }).immediate();
  }
  releaseRun(id: number, pid: number) { this.db.run("UPDATE run__runs SET owner_pid = NULL WHERE id = ? AND owner_pid = ?", [id, pid]); }

  // ── node runs ───────────────────────────────────────────────────────────
  createNodeRun(v: { run_id: number; node_id: string; node_type: string; phase?: string; attempt?: number; parent_node_run_id?: number | null; item_index?: number | null; input?: any }): NodeRunRow {
    const id = this.insert(
      "INSERT INTO run__node_runs (run_id, node_id, node_type, phase, attempt, parent_node_run_id, item_index, input_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [v.run_id, v.node_id, v.node_type, v.phase ?? "forward", v.attempt ?? 1, v.parent_node_run_id ?? null, v.item_index ?? null, j(v.input), now()],
    );
    return this.getNodeRun(id)!;
  }
  getNodeRun(id: number): NodeRunRow | null { return this.one("SELECT * FROM run__node_runs WHERE id = ?", [id]); }
  nodeRuns(runId: number): NodeRunRow[] { return this.all("SELECT * FROM run__node_runs WHERE run_id = ? ORDER BY id", [runId]); }
  /** Latest forward-phase attempt of a node (or of one for-each child). */
  latestNodeRun(runId: number, nodeId: string, parentId: number | null = null, itemIndex: number | null = null): NodeRunRow | null {
    return this.one(
      "SELECT * FROM run__node_runs WHERE run_id = ? AND node_id = ? AND phase = 'forward' AND parent_node_run_id IS ? AND item_index IS ? ORDER BY attempt DESC, id DESC LIMIT 1",
      [runId, nodeId, parentId, itemIndex],
    );
  }
  updateNodeRun(id: number, patch: Partial<{ status: NodeRunStatus; input: any; output: any; session_id: string | null; usage: any; state: any; error: string | null; compensated_at: string | null; started_at: string | null; finished_at: string | null }>) {
    const sets: string[] = []; const vals: any[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (["input", "output", "usage", "state"].includes(k)) { sets.push(`${k}_json = ?`); vals.push(j(v)); } else { sets.push(`${k} = ?`); vals.push(v); }
    }
    if (!sets.length) return;
    this.db.run(`UPDATE run__node_runs SET ${sets.join(", ")} WHERE id = ?`, [...vals, id]);
  }

  // ── gates ───────────────────────────────────────────────────────────────
  createGate(v: { run_id: number; node_run_id?: number | null; node_id?: string | null; kind: string; reason?: string; payload: any }): GateRow {
    const id = this.insert("INSERT INTO run__gates (run_id, node_run_id, node_id, kind, reason, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [v.run_id, v.node_run_id ?? null, v.node_id ?? null, v.kind, v.reason ?? "node", j(v.payload), now()]);
    return this.getGate(id)!;
  }
  /** 20.2: a routed gate keeps its next look and who has approved so far in its payload. */
  setGatePayload(id: number, payload: any) { this.db.run("UPDATE run__gates SET payload_json = ? WHERE id = ?", [j(payload), id]); }
  getGate(id: number): GateRow | null { return this.one("SELECT * FROM run__gates WHERE id = ?", [id]); }
  gates(filter: { runId?: number; status?: string } = {}): GateRow[] {
    const w: string[] = []; const v: any[] = [];
    if (filter.runId != null) { w.push("run_id = ?"); v.push(filter.runId); }
    if (filter.status) { w.push("status = ?"); v.push(filter.status); }
    return this.all(`SELECT * FROM run__gates ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id`, v);
  }
  latestGateFor(nodeRunId: number): GateRow | null { return this.one("SELECT * FROM run__gates WHERE node_run_id = ? ORDER BY id DESC LIMIT 1", [nodeRunId]); }
  latestBudgetGate(runId: number): GateRow | null { return this.one("SELECT * FROM run__gates WHERE run_id = ? AND reason = 'budget' ORDER BY id DESC LIMIT 1", [runId]); }
  answerGate(id: number, answer: any) {
    this.db.run("UPDATE run__gates SET answer_json = ?, status = 'answered', answered_at = ? WHERE id = ?", [j(answer), now(), id]);
  }
  /** Mark an answered gate as consumed so it is not applied twice. */
  consumeGate(id: number) { this.db.run("UPDATE run__gates SET status = 'consumed' WHERE id = ?", [id]); }
  /** Withdraw one waiting gate (its step was changed instead of being answered). */
  cancelGate(id: number) { this.db.run("UPDATE run__gates SET status = 'cancelled' WHERE id = ? AND status = 'waiting'", [id]); }
  cancelGates(runId: number) { this.db.run("UPDATE run__gates SET status = 'cancelled' WHERE run_id = ? AND status = 'waiting'", [runId]); }

  // ── side effects ────────────────────────────────────────────────────────
  addSideEffect(v: { run_id: number; node_run_id: number; kind: string; ref?: string | null; url?: string | null; how_to_undo?: string | null; irreversible?: boolean }) {
    this.insert("INSERT INTO run__side_effects (run_id, node_run_id, kind, ref, url, how_to_undo, irreversible, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [v.run_id, v.node_run_id, v.kind, v.ref ?? null, v.url ?? null, v.how_to_undo ?? null, v.irreversible ? 1 : 0, now()]);
  }
  sideEffects(filter: { runId?: number; nodeRunId?: number }): SideEffectRow[] {
    if (filter.nodeRunId != null) return this.all("SELECT * FROM run__side_effects WHERE node_run_id = ? ORDER BY id", [filter.nodeRunId]);
    return this.all("SELECT * FROM run__side_effects WHERE run_id = ? ORDER BY id", [filter.runId]);
  }
  markReverted(sideEffectId: number) { this.db.run("UPDATE run__side_effects SET reverted_at = ? WHERE id = ?", [now(), sideEffectId]); }

  // ── takeaways ───────────────────────────────────────────────────────────
  getTakeaway(runId: number): TakeawayRow | null { return this.one("SELECT * FROM digest__takeaways WHERE run_id = ?", [runId]); }
  takeawayById(id: number): TakeawayRow | null { return this.one("SELECT * FROM digest__takeaways WHERE id = ?", [id]); }
  /** Restarting keeps the person's note. */
  beginTakeaway(v: { run_id: number; workflow_id: number | null; workflow_name: string }): TakeawayRow {
    const t = now();
    this.db.run(
      `INSERT INTO digest__takeaways (run_id, workflow_id, workflow_name, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'pending', error = NULL, updated_at = excluded.updated_at`,
      [v.run_id, v.workflow_id, v.workflow_name, t, t]);
    return this.getTakeaway(v.run_id)!;
  }
  finishTakeaway(runId: number, v: { body?: any; error?: string | null; adapter?: string | null; model?: string | null; usage?: any }) {
    this.db.run("UPDATE digest__takeaways SET status = ?, body_json = COALESCE(?, body_json), error = ?, adapter = ?, model = ?, usage_json = ?, updated_at = ? WHERE run_id = ?",
      [v.error ? "failed" : "ready", v.body === undefined ? null : j(v.body), v.error ?? null, v.adapter ?? null, v.model ?? null, v.usage === undefined ? null : j(v.usage), now(), runId]);
  }
  setTakeawayNote(id: number, note: string) { this.db.run("UPDATE digest__takeaways SET note = ?, updated_at = ? WHERE id = ?", [note, now(), id]); }
  deleteTakeaway(id: number) { this.db.run("DELETE FROM digest__takeaways WHERE id = ?", [id]); }
  private takeawayWhere(v: { workflow?: string; q?: string }): { sql: string; params: any[] } {
    const parts: string[] = [], params: any[] = [];
    if (v.workflow) { parts.push("workflow_name = ?"); params.push(v.workflow); }
    if (v.q?.trim()) { parts.push("(body_json LIKE ? OR note LIKE ? OR workflow_name LIKE ?)"); const like = `%${v.q.trim().replace(/[%_]/g, " ")}%`; params.push(like, like, like); }
    return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", params };
  }
  listTakeaways(v: { workflow?: string; q?: string; limit: number; offset: number }): TakeawayRow[] {
    const w = this.takeawayWhere(v);
    return this.all(`SELECT * FROM digest__takeaways ${w.sql} ORDER BY id DESC LIMIT ? OFFSET ?`, [...w.params, v.limit, v.offset]);
  }
  countTakeaways(v: { workflow?: string; q?: string } = {}): number {
    const w = this.takeawayWhere(v);
    return (this.db.query(`SELECT COUNT(*) AS n FROM digest__takeaways ${w.sql}`).get(...w.params) as any).n as number;
  }
  // ── patterns across runs (16.14) ────────────────────────────────────────
  /** The newest reading, whatever its state, and the newest one that succeeded (shown while a new one is written). */
  latestPatterns(): PatternsRow | null { return this.one("SELECT * FROM digest__patterns ORDER BY id DESC LIMIT 1"); }
  latestReadyPatterns(): PatternsRow | null { return this.one("SELECT * FROM digest__patterns WHERE status = 'ready' ORDER BY id DESC LIMIT 1"); }
  beginPatterns(covers: number[], through: number): PatternsRow {
    const t = now();
    const id = this.insert("INSERT INTO digest__patterns (status, covers_json, through_takeaway_id, created_at, updated_at) VALUES ('pending', ?, ?, ?, ?)", [j(covers), through, t, t]);
    return this.one("SELECT * FROM digest__patterns WHERE id = ?", [id])!;
  }
  finishPatterns(id: number, v: { body?: any; error?: string | null; adapter?: string | null; model?: string | null; usage?: any }) {
    this.db.run("UPDATE digest__patterns SET status = ?, body_json = ?, error = ?, adapter = ?, model = ?, usage_json = ?, updated_at = ? WHERE id = ?",
      [v.error ? "failed" : "ready", v.body === undefined ? null : j(v.body), v.error ?? null, v.adapter ?? null, v.model ?? null, v.usage === undefined ? null : j(v.usage), now(), id]);
  }
  /** Ready takeaways a reading has not seen yet. */
  takeawaysSince(takeawayId: number): number { return (this.db.query("SELECT COUNT(*) AS n FROM digest__takeaways WHERE status = 'ready' AND id > ?").get(takeawayId) as any).n as number; }
  readyTakeaways(limit: number): TakeawayRow[] { return this.all("SELECT * FROM digest__takeaways WHERE status = 'ready' ORDER BY id DESC LIMIT ?", [limit]); }

  // ── standing knowledge (24.1) ───────────────────────────────────────────
  knowledgeFor(workflow: string): KnowledgeRow[] {
    return this.all("SELECT * FROM digest__knowledge WHERE workflow_name = ? ORDER BY id", [workflow]);
  }
  knowledgeById(id: number): KnowledgeRow | null { return this.one("SELECT * FROM digest__knowledge WHERE id = ?", [id]); }
  private knowledgeWhere(v: { workflow?: string; q?: string; run?: number }): { sql: string; params: any[] } {
    const parts = ["status IN ('standing', 'folded', 'saved')"], params: any[] = [];
    if (v.workflow) { parts.push("workflow_name = ?"); params.push(v.workflow); }
    if (v.run) { parts.push("run_id = ?"); params.push(v.run); }
    if (v.q?.trim()) {
      parts.push("(statement LIKE ? OR why LIKE ? OR next LIKE ? OR note LIKE ? OR workflow_name LIKE ?)");
      const like = `%${v.q.trim().replace(/[%_]/g, " ")}%`;
      params.push(like, like, like, like, like);
    }
    return { sql: `WHERE ${parts.join(" AND ")}`, params };
  }
  listKnowledge(v: { workflow?: string; q?: string; run?: number; limit: number; offset: number }): KnowledgeRow[] {
    const w = this.knowledgeWhere(v);
    return this.all(`SELECT * FROM digest__knowledge ${w.sql} ORDER BY (status = 'standing') DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`, [...w.params, v.limit, v.offset]);
  }
  countKnowledge(v: { workflow?: string; q?: string; run?: number } = {}): number {
    const w = this.knowledgeWhere(v);
    return (this.db.query(`SELECT COUNT(*) AS n FROM digest__knowledge ${w.sql}`).get(...w.params) as any).n as number;
  }
  insertKnowledge(v: { workflow_name: string; kind: string; status: string; statement: string; why?: string; next?: string; step?: string | null; proposal?: string; note?: string; run_id?: number | null; sources: any[] }): KnowledgeRow {
    const t = now();
    const id = this.insert(
      `INSERT INTO digest__knowledge (workflow_name, kind, status, statement, why, next, step, proposal, pinned, note, sources_json, run_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [v.workflow_name, v.kind, v.status, v.statement, v.why ?? "", v.next ?? "", v.step ?? null, v.proposal ?? "", v.note ?? "", j(v.sources), v.run_id ?? null, t, t]);
    return this.knowledgeById(id)!;
  }
  updateKnowledge(id: number, v: { status?: string; statement?: string; why?: string; next?: string; step?: string | null; proposal?: string; sources?: any[]; pinned?: number; note?: string; replaced_by?: number | null }) {
    const cur = this.knowledgeById(id);
    if (!cur) return;
    this.db.run(
      `UPDATE digest__knowledge SET status = ?, statement = ?, why = ?, next = ?, step = ?, proposal = ?, sources_json = ?, pinned = ?, note = ?, replaced_by = ?, updated_at = ? WHERE id = ?`,
      [v.status ?? cur.status, v.statement ?? cur.statement, v.why ?? cur.why, v.next ?? cur.next, v.step === undefined ? cur.step : v.step, v.proposal ?? cur.proposal, j(v.sources ?? cur.sources), v.pinned ?? cur.pinned, v.note ?? cur.note, v.replaced_by === undefined ? cur.replaced_by : v.replaced_by, now(), id]);
  }
  deleteKnowledge(id: number) { this.db.run("DELETE FROM digest__knowledge WHERE id = ?", [id]); }
  /** Drop one takeaway from every idea it supports. The row stays, so a rewrite can reattach it and keep the note. */
  detachTakeaway(takeawayId: number) {
    const rows = this.all<KnowledgeRow>("SELECT * FROM digest__knowledge");
    for (const row of rows) {
      if (!row.sources.some((s) => s.takeaway_id === takeawayId)) continue;
      this.updateKnowledge(row.id, { sources: row.sources.filter((s) => s.takeaway_id !== takeawayId) });
    }
  }

  /** The baseline for "new since last time". */
  previousTakeaway(workflowName: string, beforeRunId: number): TakeawayRow | null {
    return this.one("SELECT * FROM digest__takeaways WHERE workflow_name = ? AND run_id < ? AND status = 'ready' ORDER BY run_id DESC LIMIT 1", [workflowName, beforeRunId]);
  }

  // ── events ──────────────────────────────────────────────────────────────
  /** Called after every stored event (`chief serve` prints them). */
  onEvent: ((e: { runId: number; type: string; payload: any; nodeRunId: number | null }) => void) | null = null;
  addEvent(runId: number, type: string, payload: any = {}, nodeRunId: number | null = null) {
    this.insert("INSERT INTO run__events (run_id, node_run_id, ts, type, payload_json) VALUES (?, ?, ?, ?, ?)", [runId, nodeRunId, now(), type, j(payload)]);
    if (RECORDED_EVENTS.test(type)) {
      // Run-level entries are not attributed to a node, even when their payload names one.
      const nodeId = nodeRunId != null || !type.startsWith("run_") ? payload?.node_id ?? null : null;
      this.addMessage(runId, { node_run_id: nodeRunId, node_id: nodeId, direction: "system", kind: type, content: payload?.error ?? payload?.reason ?? "", meta: payload });
    }
    try { this.onEvent?.({ runId, type, payload, nodeRunId }); } catch { /* a listener never breaks the record */ }
  }
  events(runId: number, afterId = 0, limit = 1000): EventRow[] {
    return this.all("SELECT * FROM run__events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?", [runId, afterId, limit]);
  }

  // ── run messages (the full record of a run) ─────────────────────────────
  private workflowOf = new Map<number, number>();

  /** Content is capped at MAX_MESSAGE_CHARS per message. */
  addMessage(runId: number, v: { node_run_id?: number | null; node_id?: string | null; direction: MessageDirection; kind: string; content?: string; meta?: any }) {
    let wf = this.workflowOf.get(runId);
    if (wf === undefined) {
      wf = (this.db.query("SELECT workflow_id FROM run__runs WHERE id = ?").get(runId) as any)?.workflow_id;
      if (wf === undefined) return;
      this.workflowOf.set(runId, wf);
    }
    let content = v.content ?? "";
    let meta = v.meta;
    if (content.length > MAX_MESSAGE_CHARS) {
      meta = { ...(meta ?? {}), truncated: true, original_chars: content.length };
      content = content.slice(0, MAX_MESSAGE_CHARS);
    }
    let nodeId = v.node_id ?? null;
    if (nodeId == null && v.node_run_id != null) nodeId = (this.db.query("SELECT node_id FROM run__node_runs WHERE id = ?").get(v.node_run_id) as any)?.node_id ?? null;
    this.insert("INSERT INTO run__messages (run_id, workflow_id, node_run_id, node_id, ts, direction, kind, content, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [runId, wf, v.node_run_id ?? null, nodeId, now(), v.direction, v.kind, content, j(meta)]);
  }
  messages(runId: number, filter: { afterId?: number; nodeId?: string; kinds?: string[]; limit?: number } = {}): MessageRow[] {
    const w = ["run_id = ?", "id > ?"]; const p: any[] = [runId, filter.afterId ?? 0];
    if (filter.nodeId) { w.push("node_id = ?"); p.push(filter.nodeId); }
    if (filter.kinds?.length) { w.push(`kind IN (${filter.kinds.map(() => "?").join(", ")})`); p.push(...filter.kinds); }
    return this.all(`SELECT * FROM run__messages WHERE ${w.join(" AND ")} ORDER BY id LIMIT ?`, [...p, filter.limit ?? 100_000]);
  }
  /** `excludeKindPrefix` leaves out kinds starting with it (the conversation about the run). */
  messageCount(runId: number, opts: { excludeKindPrefix?: string } = {}): number {
    if (opts.excludeKindPrefix) return (this.db.query("SELECT COUNT(*) AS n FROM run__messages WHERE run_id = ? AND kind NOT LIKE ? ESCAPE '\\'").get(runId, opts.excludeKindPrefix.replace(/[\\%_]/g, (c) => "\\" + c) + "%") as any).n;
    return (this.db.query("SELECT COUNT(*) AS n FROM run__messages WHERE run_id = ?").get(runId) as any).n;
  }

  /** Only the kinds and columns the run page shows: it refetches on every event, and full records are megabytes (15.23). */
  runInputs(runId: number): MessageRow[] {
    return this.all(
      "SELECT id, node_run_id, kind, content FROM run__messages WHERE run_id = ? AND node_run_id IS NOT NULL AND kind IN ('prompt', 'stdin', 'gate_question', 'gate_answer') ORDER BY id",
      [runId],
    );
  }

  // ── the assistant's conversations (tasks 9.64, 15.67) ────────────────────
  /** Newest first, without messages. `title` is the first question asked, never rewritten. */
  assistantThreads(): AssistantThreadRow[] {
    return this.all<AssistantThreadRow>(
      `SELECT t.id, t.title, t.created_at, t.updated_at, t.current, t.place,
              (SELECT COUNT(*) FROM assistant__messages m WHERE m.thread_id = t.id AND m.role IN ('user', 'assistant')) AS turns
         FROM assistant__threads t ORDER BY t.updated_at DESC, t.id DESC`,
    );
  }
  /** The thread a new question continues: the one marked current, else the most recently used, else a new one. */
  currentAssistantThread(): number {
    const row = this.db.query("SELECT id FROM assistant__threads WHERE current = 1 ORDER BY id DESC LIMIT 1").get() as any
      ?? this.db.query("SELECT id FROM assistant__threads ORDER BY updated_at DESC, id DESC LIMIT 1").get() as any;
    return row?.id ?? this.createAssistantThread();
  }
  /** One row, read on every question (15.98). */
  assistantThreadMemory(thread: number): { memory: string | null; compactedThrough: number | null; compactedAt: string | null } {
    const r = this.one("SELECT memory, compacted_through, compacted_at FROM assistant__threads WHERE id = ?", [thread]) as any;
    return { memory: r?.memory ?? null, compactedThrough: r?.compacted_through ?? null, compactedAt: r?.compacted_at ?? null };
  }
  /** Covering a message retires the session it came from. */
  setAssistantThreadMemory(thread: number, memory: string, throughMessageId: number) {
    this.db.run("UPDATE assistant__threads SET memory = ?, compacted_through = ?, compacted_at = ?, updated_at = ? WHERE id = ?", [memory, throughMessageId, now(), now(), thread]);
  }
  /** The last answer's reported input tokens: the measure of a resumed session's size (chief cannot count the CLI's context). */
  assistantThreadSessionTokens(thread: number): number {
    // `one()` renames `meta_json` to `meta`.
    const r = this.one("SELECT meta_json FROM assistant__messages WHERE thread_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", [thread]) as { meta?: any } | null;
    const u = r?.meta?.usage;
    return Number(u?.input_tokens ?? 0) + Number(u?.cache_read_tokens ?? 0) + Number(u?.cache_write_tokens ?? 0);
  }
  /** 26.7: a place's conversation. Outside a run, one left alone for six hours is over: the place starts clean. */
  placeAssistantThread(place: string): number | null {
    const since = place.startsWith("run:") ? "" : new Date(Date.now() - 6 * 60 * 60_000).toISOString();
    return (this.db.query("SELECT id FROM assistant__threads WHERE place = ? AND updated_at >= ? ORDER BY updated_at DESC, id DESC LIMIT 1").get(place, since) as any)?.id ?? null;
  }
  /** A renamed workflow keeps its conversations. */
  renameAssistantPlace(from: string, to: string) { this.db.run("UPDATE assistant__threads SET place = ? WHERE place = ?", [to, from]); }
  moveAssistantThread(id: number, place: string) { this.db.run("UPDATE assistant__threads SET place = ? WHERE id = ?", [place, id]); }
  createAssistantThread(title = "", place = "chief"): number {
    const ts = now();
    // Only one thread is current.
    this.db.run("UPDATE assistant__threads SET current = 0");
    return this.insert("INSERT INTO assistant__threads (title, created_at, updated_at, current, place) VALUES (?, ?, ?, 1, ?)", [title.slice(0, 120), ts, ts, place]);
  }
  /** Made current, and bumped so the list shows it first. */
  useAssistantThread(id: number): boolean {
    if (!this.db.query("SELECT 1 FROM assistant__threads WHERE id = ?").get(id)) return false;
    // `transaction(fn)` returns the runner; the trailing `()` runs it.
    this.db.transaction(() => {
      this.db.run("UPDATE assistant__threads SET current = 0");
      this.db.run("UPDATE assistant__threads SET current = 1, updated_at = ? WHERE id = ?", [now(), id]);
    })();
    return true;
  }
  assistantMessages(filter: { roles?: string[]; limit?: number; thread?: number } = {}): AssistantRow[] {
    const w = ["1 = 1"]; const p: any[] = [];
    if (filter.roles?.length) { w.push(`role IN (${filter.roles.map(() => "?").join(", ")})`); p.push(...filter.roles); }
    if (filter.thread != null) { w.push("thread_id = ?"); p.push(filter.thread); }
    // The newest `limit` rows, returned oldest first.
    return this.all<AssistantRow>(`SELECT * FROM (SELECT * FROM assistant__messages WHERE ${w.join(" AND ")} ORDER BY id DESC LIMIT ?) ORDER BY id`, [...p, filter.limit ?? 100_000]);
  }
  addAssistantMessage(v: { role: AssistantRow["role"]; content?: string; meta?: any; thread?: number }): number {
    let content = v.content ?? "";
    let meta = v.meta;
    if (content.length > MAX_MESSAGE_CHARS) { meta = { ...(meta ?? {}), truncated: true, original_chars: content.length }; content = content.slice(0, MAX_MESSAGE_CHARS); }
    const thread = v.thread ?? this.currentAssistantThread();
    const ts = now();
    const id = this.insert("INSERT INTO assistant__messages (ts, role, content, meta_json, thread_id) VALUES (?, ?, ?, ?, ?)", [ts, v.role, content, j(meta), thread]);
    // The first question names the thread.
    if (v.role === "user") this.db.run("UPDATE assistant__threads SET title = CASE WHEN title = '' THEN ? ELSE title END, updated_at = ? WHERE id = ?", [content.replace(/\s+/g, " ").slice(0, 120), ts, thread]);
    return id;
  }
  assistantMessage(id: number): AssistantRow | null { return this.one("SELECT * FROM assistant__messages WHERE id = ?", [id]); }
  /** 25.3: what became of an answer's offer (the run it started) is kept on the answer. */
  patchAssistantMeta(id: number, patch: Record<string, unknown>) {
    const row = this.assistantMessage(id);
    if (row) this.db.run("UPDATE assistant__messages SET meta_json = ? WHERE id = ?", [j({ ...(row.meta ?? {}), ...patch }), id]);
  }
  /** New chat creates a thread rather than deleting; history is only deleted when asked. */
  clearAssistant(): number { return this.db.run("DELETE FROM assistant__messages").changes; }
  deleteAssistantThread(id: number): number {
    let gone = 0;
    this.db.transaction(() => {
      this.db.run("DELETE FROM assistant__messages WHERE thread_id = ?", [id]);
      gone = this.db.run("DELETE FROM assistant__threads WHERE id = ?", [id]).changes;
    })();
    // Deleting the current one leaves none current, so a fresh one is made.
    if (!this.db.query("SELECT 1 FROM assistant__threads WHERE current = 1").get()) this.createAssistantThread();
    return gone;
  }
  /** A cheap way to know whether anything has happened since. */
  lastEventId(): number { return (this.db.query("SELECT COALESCE(MAX(id), 0) AS n FROM run__events").get() as any).n; }

  // ── drafts (text typed in the web UI that is not saved or sent yet) ──────
  drafts(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const r of this.db.query("SELECT key, value_json FROM draft__entries WHERE value_json IS NOT NULL").all() as any[]) out[r.key] = JSON.parse(r.value_json);
    return out;
  }
  /** Store (or with `undefined`, remove) a draft. A write with an older `seq` than the stored one is ignored. */
  putDraft(key: string, value: unknown, seq: number): boolean {
    return this.db.run(
      "INSERT INTO draft__entries (key, value_json, seq, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, seq = excluded.seq, updated_at = excluded.updated_at WHERE excluded.seq > draft__entries.seq",
      [key, value === undefined ? null : JSON.stringify(value), seq, now()],
    ).changes > 0;
  }
  removeDraftsWithPrefix(prefix: string, seq: number) {
    const like = prefix.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    this.db.run("UPDATE draft__entries SET value_json = NULL, seq = ?, updated_at = ? WHERE key LIKE ? ESCAPE '\\' AND seq < ?", [seq, now(), like, seq]);
  }
  /** Forget the markers of drafts removed more than a day ago. */
  pruneDrafts() {
    this.db.run("DELETE FROM draft__entries WHERE value_json IS NULL AND updated_at < ?", [new Date(Date.now() - 86_400_000).toISOString()]);
  }

  // ── mcp servers ─────────────────────────────────────────────────────────
  // Per folder: an agent CLI has different servers in different folders (local scope, .mcp.json).
  /** With no folder, every remembered row (for counts and listings). */
  mcpServers(adapter?: string, folder?: string): McpServerRow[] {
    if (adapter && folder != null) return this.all("SELECT * FROM agent__mcp_servers WHERE adapter = ? AND folder = ? ORDER BY name", [adapter, folder]);
    if (folder != null) return this.all("SELECT * FROM agent__mcp_servers WHERE folder = ? ORDER BY adapter, name", [folder]);
    return adapter ? this.all("SELECT * FROM agent__mcp_servers WHERE adapter = ? ORDER BY folder, name", [adapter]) : this.all("SELECT * FROM agent__mcp_servers ORDER BY adapter, folder, name");
  }
  replaceMcpServers(adapter: string, folder: string, servers: { name: string; config: any }[]) {
    this.db.transaction(() => {
      this.db.run("DELETE FROM agent__mcp_servers WHERE adapter = ? AND folder = ?", [adapter, folder]);
      for (const s of servers) {
        this.db.run("INSERT INTO agent__mcp_servers (adapter, folder, name, source, config_json, updated_at) VALUES (?, ?, ?, 'discovered', ?, ?)", [adapter, folder, s.name, j(s.config), now()]);
      }
      // An empty result is stored as read_at 0, so it is asked again next time.
      this.db.run("INSERT INTO agent__mcp_reads (adapter, folder, read_at) VALUES (?, ?, ?) ON CONFLICT(adapter, folder) DO UPDATE SET read_at = excluded.read_at", [adapter, folder, servers.length ? Date.now() : 0]);
    })();
  }
  /** When an adapter's servers were last read for a folder (ms since epoch; 0 if never or if none were reported). */
  mcpReadAt(adapter: string, folder: string): number {
    return ((this.db.query("SELECT read_at FROM agent__mcp_reads WHERE adapter = ? AND folder = ?").get(adapter, folder) as any)?.read_at as number) ?? 0;
  }

  // ── schedules ───────────────────────────────────────────────────────────
  addSchedule(workflowId: number, cron: string, inputs: any = {}, missed: "skip" | "catch-up" = "skip"): ScheduleRow {
    const id = this.insert("INSERT INTO workflow__schedules (workflow_id, cron, inputs_json, missed, created_at) VALUES (?, ?, ?, ?, ?)", [workflowId, cron, j(inputs), missed, now()]);
    return this.one("SELECT * FROM workflow__schedules WHERE id = ?", [id])!;
  }
  /** Skips archived workflows; `listSchedules` still shows them, with `workflow_archived`. */
  schedules(): (ScheduleRow & { workflow_name: string })[] {
    return this.all("SELECT s.*, w.name AS workflow_name FROM workflow__schedules s JOIN workflow__definitions w ON w.id = s.workflow_id WHERE w.archived_at IS NULL ORDER BY s.id");
  }
  listSchedules(limit: number, offset: number, workflow = ""): (ScheduleRow & { workflow_name: string; workflow_archived: number })[] {
    const filter = workflow ? "WHERE w.name = ?" : "";
    const args = workflow ? [workflow, limit, offset] : [limit, offset];
    return this.all(`SELECT s.*, w.name AS workflow_name, (w.archived_at IS NOT NULL) AS workflow_archived FROM workflow__schedules s JOIN workflow__definitions w ON w.id = s.workflow_id ${filter} ORDER BY s.id LIMIT ? OFFSET ?`, args);
  }
  countSchedules(workflow = ""): number {
    if (!workflow) return (this.one("SELECT COUNT(*) AS n FROM workflow__schedules") as { n: number }).n;
    return (this.one("SELECT COUNT(*) AS n FROM workflow__schedules s JOIN workflow__definitions w ON w.id = s.workflow_id WHERE w.name = ?", [workflow]) as { n: number }).n;
  }
  removeSchedule(id: number): boolean { return this.db.run("DELETE FROM workflow__schedules WHERE id = ?", [id]).changes > 0; }  setScheduleEnabled(id: number, enabled: boolean) { this.db.run("UPDATE workflow__schedules SET enabled = ? WHERE id = ?", [enabled ? 1 : 0, id]); }
  /** Only the given fields change. */
  updateSchedule(id: number, patch: { cron?: string; inputs?: any; enabled?: boolean; missed?: "skip" | "catch-up" }) {
    if (patch.missed !== undefined) this.db.run("UPDATE workflow__schedules SET missed = ? WHERE id = ?", [patch.missed, id]);
    if (patch.cron !== undefined) this.db.run("UPDATE workflow__schedules SET cron = ? WHERE id = ?", [patch.cron, id]);
    if (patch.inputs !== undefined) this.db.run("UPDATE workflow__schedules SET inputs_json = ? WHERE id = ?", [j(patch.inputs), id]);
    if (patch.enabled !== undefined) this.db.run("UPDATE workflow__schedules SET enabled = ? WHERE id = ?", [patch.enabled ? 1 : 0, id]);
  }
  schedule(id: number): (ScheduleRow & { workflow_name: string; workflow_archived: number }) | undefined {
    return this.one("SELECT s.*, w.name AS workflow_name FROM workflow__schedules s JOIN workflow__definitions w ON w.id = s.workflow_id WHERE s.id = ?", [id]) ?? undefined;
  }
  touchSchedule(id: number, at: string) { this.db.run("UPDATE workflow__schedules SET last_run_at = ? WHERE id = ?", [at, id]); }

  // ── input data sets (15.122) ────────────────────────────────────────────
  /** Names are unique within a workflow. */
  inputSetNamed(workflowId: number, name: string): InputSetRow | undefined {
    return this.one("SELECT * FROM input_set__sets WHERE workflow_id = ? AND name = ?", [workflowId, name]) ?? undefined;
  }
  addInputSet(workflowId: number, name: string, values: any): InputSetRow {
    const at = now();
    const id = this.insert("INSERT INTO input_set__sets (workflow_id, name, values_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [workflowId, name, j(values), at, at]);
    return this.getInputSet(id)!;
  }
  getInputSet(id: number): InputSetRow | null { return this.one("SELECT * FROM input_set__sets WHERE id = ?", [id]); }
  inputSetWithWorkflow(id: number): (InputSetRow & { workflow_name: string; workflow_archived: number }) | undefined {
    return this.one("SELECT s.*, w.name AS workflow_name, (w.archived_at IS NOT NULL) AS workflow_archived FROM input_set__sets s JOIN workflow__definitions w ON w.id = s.workflow_id WHERE s.id = ?", [id]) ?? undefined;
  }
  /** Most recently prepared first: that is the one someone came back for. */
  listInputSets(limit: number, offset: number, workflowId?: number): (InputSetRow & { workflow_name: string; workflow_archived: number })[] {
    const cols = "s.*, w.name AS workflow_name, (w.archived_at IS NOT NULL) AS workflow_archived";
    return workflowId == null
      ? this.all(`SELECT ${cols} FROM input_set__sets s JOIN workflow__definitions w ON w.id = s.workflow_id ORDER BY s.updated_at DESC, s.id DESC LIMIT ? OFFSET ?`, [limit, offset])
      : this.all(`SELECT ${cols} FROM input_set__sets s JOIN workflow__definitions w ON w.id = s.workflow_id WHERE s.workflow_id = ? ORDER BY s.updated_at DESC, s.id DESC LIMIT ? OFFSET ?`, [workflowId, limit, offset]);
  }
  countInputSets(workflowId?: number): number {
    return (workflowId == null
      ? this.one("SELECT COUNT(*) AS n FROM input_set__sets") as { n: number }
      : this.one("SELECT COUNT(*) AS n FROM input_set__sets WHERE workflow_id = ?", [workflowId]) as { n: number }).n;
  }
  /** Only the given fields; `updated_at` always moves. */
  updateInputSet(id: number, patch: { name?: string; values?: any }) {
    if (patch.name !== undefined) this.db.run("UPDATE input_set__sets SET name = ?, updated_at = ? WHERE id = ?", [patch.name, now(), id]);
    if (patch.values !== undefined) this.db.run("UPDATE input_set__sets SET values_json = ?, updated_at = ? WHERE id = ?", [j(patch.values), now(), id]);
    if (patch.name === undefined && patch.values === undefined) this.db.run("UPDATE input_set__sets SET updated_at = ? WHERE id = ?", [now(), id]);
  }
  removeInputSet(id: number): boolean { return this.db.run("DELETE FROM input_set__sets WHERE id = ?", [id]).changes > 0; }
}
