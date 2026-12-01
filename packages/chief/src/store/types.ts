export type RunStatus =
  | "pending" | "running" | "waiting_gate" | "paused" | "interrupted"
  | "completed" | "failed" | "reverting" | "reverted" | "cancelled";

export type NodeRunStatus =
  | "pending" | "running" | "waiting_gate" | "interrupted"
  | "completed" | "failed" | "cancelled";

export const TERMINAL_RUN: RunStatus[] = ["completed", "failed", "reverted", "cancelled"];
export const TERMINAL_NODE: NodeRunStatus[] = ["completed", "failed", "cancelled"];

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  model?: string;
  invocations: number;
}

export interface WorkflowRow {
  id: number; name: string; version: number; definition: any; base_dir: string | null;
  created_at: string; updated_at: string;
  /** When it was archived, or null while it is in service (task 15.2). */
  archived_at: string | null;
}

/** A run's takeaway (migration 015). `body` is null until the first reading is ready. */
export interface TakeawayBody {
  outcome: string;
  points: { text: string; step?: string | null }[];
  decisions: { text: string; step?: string | null }[];
  remember: string[];
  /**
   * What the person can learn from the run (16.13): an idea that holds beyond it, why it holds, where this run showed
   * it, and when it will matter again. And questions to check it has landed. Absent on takeaways written before 16.13.
   */
  learn?: { idea: string; why: string; here: string; next: string; step?: string | null }[];
  check?: { q: string; a: string }[];
  open: string[];
  lessons: { text: string; step?: string | null }[];
  new_since_last: string[];
}
/** What several runs say together (16.14). Every item names the runs it rests on; one that names none is not kept. */
export interface PatternsBody {
  ideas: { idea: string; why: string; next: string; runs: number[] }[];
  improve: { workflow: string; step: string | null; change: string; because: string; runs: number[] }[];
  create: { name: string; what: string; because: string; runs: number[] }[];
}
export interface PatternsRow {
  id: number; status: "pending" | "ready" | "failed"; body: PatternsBody | null; covers: number[] | null; through_takeaway_id: number;
  adapter: string | null; model: string | null; usage: any; error: string | null; created_at: string; updated_at: string;
}
export interface TakeawayRow {
  id: number; run_id: number; workflow_id: number | null; workflow_name: string;
  status: "pending" | "ready" | "failed"; body: TakeawayBody | null; note: string;
  adapter: string | null; model: string | null; usage: any; error: string | null;
  source_deleted_at: string | null; created_at: string; updated_at: string;
}

export interface RunRow {
  id: number; workflow_id: number; workflow_version: number; definition: any; base_dir: string | null;
  status: RunStatus; inputs: any; budget: { "warn-usd"?: number; "max-usd"?: number } | null;
  requested_action: "pause" | "cancel" | null; owner_pid: number | null; parent_run_id: number | null;
  /** The step a partial rerun of another run starts at; null for an ordinary run (see 010-run-start-from). */
  start_from: string | null;
  /** The input data set this run was started from, and its name as it was then — it can be renamed or deleted later. */
  input_set_id: number | null; input_set_name: string | null;
  /** The `workflow` step that started this run (17.2), whether it waits for it, and the caller's name for the work. */
  caller_run_id: number | null; caller_node_run_id: number | null; detached: number; run_key: string | null;
  /** Created and waiting for the server to have room for it (17.6). */
  queued: number;
  /** The run's own copy of a repository, when the workflow has `repo:` (17.4). */
  worktree: { repo: string; dir: string; branch: string } | null;
  tokens_in: number; tokens_out: number; cost_usd: number; error: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
}

export interface NodeRunRow {
  id: number; run_id: number; node_id: string; node_type: string; phase: "forward" | "compensate";
  attempt: number; parent_node_run_id: number | null; item_index: number | null;
  status: NodeRunStatus; input: any; output: any; session_id: string | null; usage: Usage | null;
  state: any; error: string | null; compensated_at: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
}

export interface GateRow {
  id: number; run_id: number; node_run_id: number | null; node_id: string | null;
  kind: "ask" | "select" | "approve" | "input"; reason: "node" | "needs_input" | "irreversible" | "budget" | "loop_limit" | "wait" | "wait_deadline";
  payload: any; answer: any; status: "waiting" | "answered" | "consumed" | "cancelled";
  created_at: string; answered_at: string | null;
}

export interface SideEffectRow {
  id: number; run_id: number; node_run_id: number; kind: string; ref: string | null; url: string | null;
  how_to_undo: string | null; irreversible: number; reverted_at: string | null; created_at: string;
}

export interface EventRow { id: number; run_id: number; node_run_id: number | null; ts: string; type: string; payload: any }

export type MessageDirection = "in" | "out" | "user" | "system";

/** One entry of a run's full record. `in` goes to the worker (agent CLI or script), `out` comes from it. */
export interface MessageRow {
  id: number; run_id: number; workflow_id: number; node_run_id: number | null; node_id: string | null;
  ts: string; direction: MessageDirection; kind: string; content: string; meta: any;
}

export interface McpServerRow { name: string; adapter: string; folder: string; source: "discovered" | "manual"; config: any; updated_at: string }

export interface ScheduleRow {
  id: number; workflow_id: number; cron: string; enabled: number; inputs: any; last_run_at: string | null; created_at: string;
}

/** An input data set: one named set of input values for one workflow, prepared over days and used when a run starts (15.122). */
export interface InputSetRow { id: number; workflow_id: number; name: string; values: any; created_at: string; updated_at: string }

/** One row of the assistant's conversation (task 9.64): a question, the exact prompt sent, or an answer. */
/**
 * `tool` is a call the CLI's own loop made, and its result: recorded so a conversation is as replayable as a run
 * (AGENTS.md: every run is recorded in full). It is not a chat turn, so the panel's conversation leaves it out and
 * shows it under the answer instead.
 */
export interface AssistantRow { id: number; ts: string; role: "user" | "prompt" | "assistant" | "tool"; content: string; meta: any; thread_id?: number | null }
/** One past conversation with chief bot: what it was about, when, and how many exchanges it holds. */
export interface AssistantThreadRow {
  id: number; title: string; created_at: string; updated_at: string; current: number; turns: number;
  /** A short summary of everything before `compacted_through`, written when the session grew too large (task 15.98). */
  memory: string | null;
  /** The last message id that went into `memory`: a session at or before it is retired and not resumed. */
  compacted_through: number | null;
  compacted_at: string | null;
}
