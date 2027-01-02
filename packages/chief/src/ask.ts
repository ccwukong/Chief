import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { enabledProviders } from "./providers.ts";
import { getAdapter } from "./adapters/index.ts";
import { EngineError } from "./engine/engine.ts";
import { log } from "./log.ts";
import { defaultModel, workflowModel } from "./model-checks.ts";
import { chiefDbInvocation } from "./db-command.ts";
import { chiefRoot, defaultWorkspace } from "./paths.ts";
import { hookPaths, secretPaths } from "./sandbox/sandbox.ts";
import type { Store } from "./store/store.ts";
import type { BuiltinTools } from "./adapters/types.ts";
import type { McpServerRow, MessageRow, NodeRunRow, RunRow } from "./store/types.ts";
import { describeInputs, mergeInputs, missingInputs, missingRequired, setInputPath, type InputField } from "./workflow/inputs.ts";
import { ASK_WHEN_THIN, canonical, checkProposal, describeCanvas, DESIGN_INSTRUCTIONS, DESIGN_REMINDER, FIX_INSTRUCTIONS, LOOK_THINGS_UP, readReply, REMEMBER_INSTRUCTIONS, RUN_INSTRUCTIONS, SCHEDULE_INSTRUCTIONS, summarizeChange, WORKFLOW_FORMAT, withoutLayout, type AssistantOptions, type RunRequest, type ScheduleProposal, type StepFixRequest, type WorkflowChange } from "./assistant-design.ts";
import { remember, type RememberChange } from "./workflow-notes.ts";
import { asRepair, isRepairOf, planRepair, type Repair } from "./repair.ts";
import { addSchedule, changeStep, checkSchedule, findStep, setSchedule } from "./ops.ts";
import { describeCron, minuteKey, nextRun } from "./util/cron.ts";

/** Ask about a run (9.62): an agent answers from the run's own record; the exchange is written to that record. */

/** Message kinds of the ask conversation; these rows carry no step. */
export const ASK_KINDS = { question: "ask_question", prompt: "ask_prompt", answer: "ask_answer" } as const;
const ASK_PREFIX = "ask_";

export interface AskTurn { id: number; ts: string; role: "user" | "assistant"; text: string; meta?: { adapter: string; model: string | null; cost_usd: number; resumed: boolean; error?: string | null } }

export interface AskResult {
  answer: string;
  adapter: string;
  model: string | null;
  session_id: string | null;
  cost_usd: number;
  resumed: boolean;
  conversation: AskTurn[];
}

export function askAdapter(store: Store, run: RunRow): string {
  return workflowModel(store, run.definition).agent;
}

export function askConversation(store: Store, runId: number): AskTurn[] {
  if (!store.getRun(runId)) throw new EngineError(`run ${runId} not found`);
  return store.messages(runId, { kinds: [ASK_KINDS.question, ASK_KINDS.answer] }).map((m) => m.kind === ASK_KINDS.question
    ? { id: m.id, ts: m.ts, role: "user" as const, text: m.content }
    : { id: m.id, ts: m.ts, role: "assistant" as const, text: m.content, meta: { adapter: m.meta?.adapter ?? "", model: m.meta?.model ?? null, cost_usd: m.meta?.cost_usd ?? 0, resumed: !!m.meta?.resumed, error: m.meta?.error ?? null } });
}

export async function askAboutRun(store: Store, runId: number, v: { question: string; model?: string }): Promise<AskResult> {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  const question = String(v.question ?? "").trim();
  if (!question) throw new EngineError("there is no question yet: type what you want to know about this run");
  const adapterName = askAdapter(store, run);
  const adapter = getAdapter(store, adapterName);
  const model = v.model || workflowModel(store, run.definition).model;

  // Resume the previous CLI session only while the run's record has not grown; otherwise start fresh with the full record.
  const recordSize = store.messageCount(runId, { excludeKindPrefix: ASK_PREFIX });
  const earlier = askConversation(store, runId);
  const last = store.messages(runId, { kinds: [ASK_KINDS.answer] }).at(-1);
  const canResume = !!last?.meta?.session_id && last.meta.adapter === adapterName && last.meta.record_messages === recordSize && !last.meta.error;

  store.addMessage(runId, { direction: "user", kind: ASK_KINDS.question, content: question, meta: { model } });

  const cwd = run.base_dir && existsSync(run.base_dir) ? run.base_dir : defaultWorkspace();
  mkdirSync(cwd, { recursive: true });
  const tooling = assistantTooling(store, cwd);
  const call = async (prompt: string, resume: string | null) => {
    let argv: string[] = [];
    const res = await adapter.run({
      prompt, resumeSessionId: resume, model: model ?? undefined, cwd, timeoutMs: 5 * 60_000,
      ...(() => { const t = tooling; return { servers: t.servers, allServers: t.allServers, unrestricted: t.unrestricted, builtinTools: t.builtin, readScope: t.readScope }; })(),
      onEvent: (e) => {
        if (e.type === "sent") { argv = e.argv; store.addMessage(runId, { direction: "in", kind: ASK_KINDS.prompt, content: e.prompt, meta: { argv: e.argv, command: e.argv.join(" "), adapter: adapterName, model, resume } }); }
      },
    });
    return { res, argv };
  };

  let resumed = canResume;
  let { res } = await call(resumed ? followUpPrompt(run, question) : fullPrompt(store, run, question, earlier, tooling), resumed ? last!.meta.session_id : null);
  if (res.error && resumed) {
    // The CLI may have lost the session: retry fresh.
    resumed = false;
    ({ res } = await call(fullPrompt(store, run, question, earlier, tooling), null));
  }
  const text = res.text.trim();
  const error = res.error ?? (res.interrupted || res.cancelled ? "the agent was stopped" : !text ? "the agent returned nothing" : null);
  const cost = res.usage?.cost_usd ?? 0;
  store.addMessage(runId, {
    direction: "out", kind: ASK_KINDS.answer, content: text,
    meta: { adapter: adapterName, model, session_id: res.sessionId, usage: res.usage, cost_usd: cost, resumed, record_messages: recordSize, error },
  });
  if (error) {
    const why = explainAgentError(error);
    throw new EngineError(`${adapterName} could not answer: ${error}${why ? `\n\n${why}` : ""}`);
  }
  log(`run ${runId}: question answered by ${adapterName}${model ? ` (${model})` : ""}${resumed ? ", session continued" : ""}, $${cost.toFixed(4)}`);
  return { answer: text, adapter: adapterName, model, session_id: res.sessionId, cost_usd: cost, resumed, conversation: askConversation(store, runId) };
}

// ── the prompts ────────────────────────────────────────────────────────────

const INSTRUCTIONS = [
  "You are the assistant in Chief, a local tool that runs automated workflows made of steps: `agent` (an agent CLI given a prompt and MCP servers), `script` (a sandboxed local script), `gate` (the run stops and asks the person), `for-each` (one inner step repeated over a list; older workflows wrote it `map`) `loop` (a short sequence of steps repeated in rounds until a value says it is done), `wait` (one check repeated on a timer until something outside Chief has happened; between checks the run is parked and costs nothing) and `workflow` (another workflow run as one step, as a run of its own). Any step may have `when`, which skips it unless a value is true. Every step is its own agent session; steps share stored results, not a conversation.",
  "A person using Chief asks you a question. Answer it from the record below when the question is about Chief, a workflow or a run; when it is about anything else, answer from what you know.",
  "",
  "How to answer:",
  "- Start with the answer in one or two sentences, then the evidence: name the step, quote the error text or the tool call that shows it. Keep the whole reply short: a few short paragraphs or a short list. Write in the language of the question.",
  "- Say only what the record shows when you are talking about the record. When it does not tell, say so plainly instead of guessing — and when the question is not about the record at all, an ordinary answer is the right one: do not refuse because this machine's state has nothing to do with it.",
  "- When something failed or stopped, explain what failed, the likely cause as far as the record shows it, and the next move in terms of what Chief offers: change the failed step's model or prompt for this run (on the run page, or `chief runs set-model` / `chief runs set-prompt`) and press Resume, so that only that step and the ones after it run again; answer the waiting gate; fix the MCP server's connection in the agent CLI and Resume; fix the step in the designer, then Resume uses the new version; Run again (a new run with the same inputs); Revert (runs the steps' compensations); Cancel.",
  ...RUN_INSTRUCTIONS,
  ...SCHEDULE_INSTRUCTIONS,
  ...REMEMBER_INSTRUCTIONS,
];

type Reach = { builtin: BuiltinTools; servers: McpServerRow[]; label: string; chiefRoot?: string; queryCommand?: string };

/** Must match what the call is actually given, or the agent refuses work it can do (or claims work it cannot). */
function reachInstructions(t: Reach): string[] {
  const hasTools = t.builtin !== "none";
  const hasMcp = t.servers.length > 0;
  if (!hasTools && !hasMcp) {
    return ["- You have no tools and no access to anything but this text. Do not pretend to have looked anything up. Do not reply with a JSON block — except for a run you offer, a schedule, a note to remember, and a correction of a step on the open run, below."];
  }
  const lines = [
    `- You can act: ${t.label}. Use them when the answer depends on the code, on a run's record or on a service — read the file, search, query the database, call the tool — instead of guessing, and say which file or call the answer came from.`,
  ];
  if (hasTools && t.builtin === "read-only") {
    lines.push("- Your tools are read-only (reading and searching). Do not claim to have changed a file; propose the change and let the person make it, or write it into the workflow on the canvas. Correcting a step on the open run is a chief-fix block, which Chief writes, not a file you edit.");
    if (t.chiefRoot) {
      lines.push(`- You may read and search two places: the folder you are working in, and every file under Chief's directory \`${t.chiefRoot}\` (its database, logs, workspace and the desktop app's files). You may not read anywhere else. Credentials and the agent CLIs' own folders stay closed.`);
      if (t.queryCommand) lines.push(`- To query a SQLite database under that directory, run exactly this command and no other shell command: \`${t.queryCommand} "<sql>"\` or \`${t.queryCommand} "<sql>" <database path>\`. With no path the database is chief.db in Chief's state folder. Only one read is accepted (SELECT, WITH, EXPLAIN, or a PRAGMA that describes the database). A statement that changes data is refused. Do not write to these files.`);
    }
  }
  if (hasMcp) lines.push(`- Your MCP servers are: ${t.servers.map((s) => s.name).join(", ")}. A server that fails is an error to report, not one to work around.`);
  lines.push("- Do not reply with a JSON prose block; a workflow, a run you offer, a schedule, a note to remember and a step correction have their own fenced blocks, below.");
  return lines;
}

/** Outside the designer a `chief-workflow` block proposes a new workflow, which the person creates. */
const NEW_WORKFLOW_INSTRUCTIONS = [
  "## Proposing a workflow",
  "- You are **not** in the designer, so there is no canvas to change. When the person asks for a workflow to be built or changed, end your reply with the COMPLETE workflow as one JSON object in a fenced block whose first line is ```chief-workflow — the same format as above. Chief checks it and offers it as a new workflow; the person creates it with one click and lands in the designer with it open. Nothing is created until they do. A correction of the stopped run on the page is not a new workflow: see \"Fixing a failed step\".",
  "- **When the person wants something done now and no workflow does it**, propose the smallest workflow that does: usually one `agent` step, with everything they said written into its prompt, no inputs and no questions. They can run it once and keep it afterwards if it was good, so do not make them design anything: ask first only when the request could mean two quite different things. Its `name` says what it does.",
  "- Send no block when you are only answering a question, or when you are asking something first. A block means \"this is a workflow I propose\".",
  "- A new workflow cannot carry `model`, `agent` or a script step's `sandbox`: those are the person's choices in the designer, and Chief refuses a workflow that sets them. Leave them out.",
];

function instructionsFor(t: Reach): string {
  return [...INSTRUCTIONS, ...reachInstructions(t), ...FIX_INSTRUCTIONS, ...ASK_WHEN_THIN, ...LOOK_THINGS_UP, ...WORKFLOW_FORMAT, ...NEW_WORKFLOW_INSTRUCTIONS, ""].join("\n");
}

function followUpPrompt(run: RunRow, question: string): string {
  return [`Follow-up question about run #${run.id} (the same run; its record has not changed since your last answer). Answer it the same way, from the record you were given.`, "", question].join("\n");
}

function fullPrompt(store: Store, run: RunRow, question: string, earlier: AskTurn[], reach?: Reach): string {
  const parts = [reach ? instructionsFor(reach) : INSTRUCTIONS.join("\n"), "", "## The question", "", question, "", describeRun(store, run)];
  if (earlier.length) {
    parts.push("", "## Earlier questions and answers in this conversation", "");
    for (const t of earlier) parts.push(t.role === "user" ? `Person: ${t.text}` : `You: ${clip(t.text, LIMIT.answer)}`, "");
  }
  return parts.join("\n");
}

// ── the run's record, described for the agent ──────────────────────────────

/** Characters kept per piece; the rest is cut with a marker. */
const LIMIT = { prompt: 3000, result: 3000, reply: 1500, trail: 800, trailRows: 24, answer: 1500, inputs: 2000, total: 160_000 };

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}\n…[cut: ${s.length - n} more characters not shown]` : s;
}
const j = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2));

export function describeRun(store: Store, run: RunRow): string {
  const wf = store.getWorkflow(run.workflow_id);
  const out: string[] = ["## Run", "", `Run #${run.id} of workflow "${wf?.name ?? run.workflow_id}" (version ${run.workflow_version}). Status: ${run.status}.`];
  if (run.error) out.push(`Run error: ${run.error}`);
  out.push(`Created ${run.created_at}${run.started_at ? `, started ${run.started_at}` : ""}${run.finished_at ? `, finished ${run.finished_at}` : ""}. Cost so far $${(run.cost_usd ?? 0).toFixed(4)} (${run.tokens_in} tokens in, ${run.tokens_out} out).`);
  const def = run.definition ?? {};
  const inputs = mergeInputs(def.inputs, run.inputs);
  if (inputs && Object.keys(inputs).length) out.push("Inputs the run ran with:", "```json", clip(j(inputs), LIMIT.inputs), "```");
  out.push("", "## The workflow's steps, as drawn", "");
  for (const n of def.nodes ?? []) {
    const inner = n.type === "for-each" ? n.node : n;
    const bits = [n.type === "for-each" ? `for each item of ${j(n.over)} (${n.mode ?? "sequential"}), inner step: ${inner?.type ?? "?"}` : n.type === "loop" ? `loop: repeats ${(n.nodes ?? []).map((s: any) => `${s.id} (${s.type})`).join(" → ")} until ${j(n.until)}, at most ${n["max-rounds"] ?? 5} rounds` : n.type === "wait" ? `wait: checks every ${n.every ?? "15m"} with a ${n.check?.type ?? "?"} step until ${j(n.until)}, for at most ${n.deadline}` : n.type === "workflow" ? `${n.detach ? "starts" : "runs"} the workflow ${j(n.workflow)}${n.key ? `, once per ${j(n.key)}` : ""}` : n.type];
    if (n.when) bits.push(`only when ${j(n.when)}`);
    if (n.type === "gate") bits.push(`kind ${n.kind}`);
    if (inner?.model) bits.push(`model ${inner.model}`);
    if (inner?.agent) bits.push(`agent CLI ${inner.agent}`);
    if (Array.isArray(inner?.mcp)) bits.push(`MCP servers: ${inner.mcp.length ? inner.mcp.join(", ") : "none"}`);
    if (inner?.tools) bits.push(`built-in tools: ${j(inner.tools)}`);
    if (inner?.context) bits.push(`context: ${inner.context}`);
    if (n.irreversible || inner?.irreversible) bits.push("marked irreversible (asks before running)");
    out.push(`- ${n.id}: ${bits.join("; ")}`);
  }
  const edges = (def.edges ?? []).map((e: any) => (typeof e === "string" ? e : `${e.from} -> ${e.to}`));
  if (edges.length) out.push(`Connections: ${edges.join(", ")}`);

  const byNodeRun = new Map<number, MessageRow[]>();
  for (const m of store.messages(run.id)) if (m.node_run_id != null) (byNodeRun.get(m.node_run_id) ?? byNodeRun.set(m.node_run_id, []).get(m.node_run_id)!).push(m);
  const gates = store.gates({ runId: run.id });
  const nodeRuns = store.nodeRuns(run.id);
  out.push("", "## What ran, in order", "");
  if (!nodeRuns.length) out.push("Nothing has run yet.");
  for (const n of nodeRuns) out.push(...describeStep(n, byNodeRun.get(n.id) ?? [], gates.filter((g) => g.node_run_id === n.id)), "");
  const started = new Set(nodeRuns.map((n) => n.node_id));
  const notStarted = (def.nodes ?? []).filter((n: any) => !started.has(n.id)).map((n: any) => n.id);
  if (notStarted.length) out.push(`Steps that have not started: ${notStarted.join(", ")}.`);

  const loose = gates.filter((g) => g.node_run_id == null || !nodeRuns.some((n) => n.id === g.node_run_id));
  if (loose.length) {
    out.push("", "## Gates that belong to no step (a budget stop, for example)", "");
    for (const g of loose) out.push(`- gate ${g.id} (${g.kind}, ${g.reason}): ${g.status}. Asked: ${clip(j(g.payload), LIMIT.reply)}${g.answer != null ? `\n  Answered: ${clip(j(g.answer), LIMIT.reply)}` : ""}`);
  }

  const effects = store.sideEffects({ runId: run.id });
  if (effects.length) {
    out.push("", "## Side effects the steps reported (writes to other systems)", "");
    for (const e of effects) out.push(`- ${e.kind} ${e.ref ?? ""} ${e.url ?? ""}${e.irreversible ? " [irreversible]" : ""}${e.reverted_at ? " [reverted]" : ""}${e.how_to_undo ? ` (how to undo: ${e.how_to_undo})` : ""}`.replace(/\s+/g, " "));
  }

  const NOTE = /repair|truncat|output_large|budget|engine_error|step_changed|denied|interrupt|cancel|pause|resume|revert|rerun|mcp/;
  const events = store.events(run.id, 0, 5000).filter((e) => NOTE.test(e.type)).slice(-40);
  if (events.length) {
    out.push("", "## Events of note", "");
    for (const e of events) out.push(`- ${e.ts} ${e.type}${e.node_run_id != null ? ` (step attempt ${e.node_run_id})` : ""}: ${clip(j(e.payload), 400).replace(/\n/g, " ")}`);
  }

  let text = out.join("\n");
  if (text.length > LIMIT.total) text = `${text.slice(0, LIMIT.total)}\n…[the record is longer than can be shown here: ${text.length - LIMIT.total} more characters were left out]`;
  return text;
}

function describeStep(n: NodeRunRow, msgs: MessageRow[], gates: ReturnType<Store["gates"]>): string[] {
  const label = `${n.node_id}${n.item_index != null ? `[item ${n.item_index}]` : ""}`;
  const u = n.usage;
  const head = [`### Step ${label} (${n.node_type}${n.phase === "compensate" ? ", compensation" : ""}, attempt ${n.attempt}): ${n.status}`];
  const facts: string[] = [];
  if (n.started_at) facts.push(`started ${n.started_at}`);
  if (n.finished_at) facts.push(`finished ${n.finished_at}`);
  if (u?.model) facts.push(`model ${u.model}`);
  if (u) facts.push(`cost $${(u.cost_usd ?? 0).toFixed(4)}`);
  if (facts.length) head.push(facts.join(", ") + ".");
  if (n.error) head.push(`Error: ${n.error}`);

  const sent = msgs.find((m) => ["prompt", "stdin", "gate_question"].includes(m.kind));
  if (sent) head.push("", sent.kind === "prompt" ? "Prompt sent to the agent (cut to its start):" : sent.kind === "stdin" ? "What the script was given on stdin:" : "What the person was asked:", clip(sent.content, LIMIT.prompt));
  for (const g of gates) if (g.status !== "waiting") head.push(`The person answered the gate (${g.kind}): ${clip(j(g.answer), LIMIT.reply)}`); else head.push(`This gate is still waiting for the person (${g.kind}, ${g.reason}).`);

  const tools = msgs.filter((m) => m.kind === "tool_use");
  if (tools.length) {
    const counts = new Map<string, number>();
    for (const t of tools) counts.set(t.meta?.name ?? "?", (counts.get(t.meta?.name ?? "?") ?? 0) + 1);
    const failed = msgs.filter((m) => m.kind === "tool_result" && m.meta?.is_error).length;
    head.push("", `Tool calls: ${tools.length} (${[...counts].map(([k, v]) => `${k} ×${v}`).join(", ")})${failed ? `, ${failed} returned an error` : ""}.`);
  }
  const denied = msgs.filter((m) => /denied|permission/.test(m.kind));
  for (const d of denied) head.push(`Permission denied: ${clip(d.content, 300)}`);

  if (n.output != null) head.push("", "Result (what is passed on to the next steps):", clip(j(n.output), LIMIT.result));
  const reply = typeof n.state?.reply === "string" ? n.state.reply : "";
  if (reply.trim()) head.push("", "Text the step wrote besides its result:", clip(reply, LIMIT.reply));
  const stderr = msgs.filter((m) => m.kind === "stderr").at(-1);
  if (stderr?.content.trim()) head.push("", "stderr:", clip(stderr.content, LIMIT.trail));

  if (n.status !== "completed") {
    const trail = msgs.filter((m) => ["tool_use", "tool_result", "agent_text", "result", "stdout"].includes(m.kind)).slice(-LIMIT.trailRows);
    if (trail.length) {
      head.push("", `Last recorded activity (${trail.length} of ${msgs.length} entries):`);
      for (const m of trail) {
        const what = m.kind === "tool_use" ? `tool call ${m.meta?.name ?? ""}` : m.kind === "tool_result" ? `tool result${m.meta?.is_error ? " (error)" : ""}` : m.kind;
        head.push(`- [${m.ts.slice(11, 19)}] ${what}: ${clip(m.content, LIMIT.trail).replace(/\n/g, "\n  ")}`);
      }
    }
  }
  return head;
}

// ── the assistant (9.64): the chat panel ─────────────────────────────────

export interface AssistantTurn {
  id: number; ts: string; role: "user" | "assistant"; text: string;
  meta?: {
    adapter: string; model: string | null; cost_usd: number; resumed: boolean; run_id: number | null; error?: string | null;
    /** The designer canvas's workflow when asked (9.65). */
    workflow?: string | null;
    change?: WorkflowChange | null;
    change_error?: string | null;
    schedule?: ScheduleChange | null;
    schedule_error?: string | null;
    options?: AssistantOptions | null;
    fix?: StepFixChange | null;
    fix_error?: string | null;
    run_offer?: RunOffer | null;
    run_offer_error?: string | null;
    /** What the workflow was told to remember, or to forget (26.8). */
    remember?: RememberChange | null;
    remember_error?: string | null;
    /** The run the person started from this answer's card. */
    started_run?: number | null;
  };
}

/** A run the bot offers (25.3): checked, not started. `missing` is what the person still has to give. */
export interface RunOffer { workflow: string; inputs: Record<string, unknown>; values: { label: string; value: unknown }[]; missing: string[]; asks: number }

/** A step Chief bot corrected on the open run (22.1). `changes` is what Undo puts back. */
export interface StepFixChange {
  run_id: number;
  step: string;
  summary: string;
  changes: { field: "model" | "prompt"; from: string | null; to: string | null }[];
}

/** A schedule the assistant asked for, checked against the store. */
export interface ScheduleChange {
  action: "create" | "update" | "delete";
  workflow: string;
  /** null for a create until written. */
  id: number | null;
  cron?: string;
  inputs?: Record<string, unknown>;
  enabled?: boolean;
  missed?: "skip" | "catch-up";
  description: string;
}

export interface AssistantResult { answer: string; adapter: string; model: string | null; session_id: string | null; cost_usd: number; resumed: boolean; run_id: number | null; workflow: string | null; change: WorkflowChange | null; change_error: string | null; schedule: ScheduleChange | null; schedule_error: string | null; fix: StepFixChange | null; fix_error: string | null; run_offer: RunOffer | null; run_offer_error: string | null; remember: RememberChange | null; remember_error: string | null; options: AssistantOptions | null; conversation: AssistantTurn[] }

/** The bot's tool calls in order, each paired with its result. */
export function assistantActions(store: Store, thread?: number): { tool: string; input: unknown; result: string | null; isError: boolean }[] {
  const rows = store.assistantMessages({ roles: ["tool"], thread: thread ?? store.currentAssistantThread() });
  const out: { tool: string; input: unknown; result: string | null; isError: boolean }[] = [];
  let pending: { tool: string; input: unknown; result: string | null; isError: boolean } | null = null;
  for (const r of rows) {
    if (r.meta?.call === "use") {
      if (pending) out.push(pending);
      pending = { tool: r.content, input: r.meta?.input ?? null, result: null, isError: false };
    } else if (r.meta?.call === "result") {
      if (pending) { pending.result = r.content; pending.isError = !!r.meta?.is_error; out.push(pending); pending = null; }
      else out.push({ tool: "?", input: null, result: r.content, isError: !!r.meta?.is_error });
    }
  }
  if (pending) out.push(pending);
  return out;
}

export function assistantConversation(store: Store, thread?: number): AssistantTurn[] {
  return store.assistantMessages({ roles: ["user", "assistant"], thread: thread ?? store.currentAssistantThread() }).map((m) => m.role === "user"
    ? { id: m.id, ts: m.ts, role: "user" as const, text: m.content, meta: { adapter: "", model: null, cost_usd: 0, resumed: false, run_id: m.meta?.run_id ?? null, workflow: m.meta?.workflow ?? null, files: m.meta?.files ?? null, auto: !!m.meta?.auto } }
    : { id: m.id, ts: m.ts, role: "assistant" as const, text: m.content, meta: { adapter: m.meta?.adapter ?? "", model: m.meta?.model ?? null, cost_usd: m.meta?.cost_usd ?? 0, resumed: !!m.meta?.resumed, run_id: m.meta?.run_id ?? null, error: m.meta?.error ?? null, workflow: m.meta?.workflow ?? null, change: m.meta?.change ?? null, change_error: m.meta?.change_error ?? null, schedule: m.meta?.schedule ?? null, schedule_error: m.meta?.schedule_error ?? null, fix: m.meta?.fix ?? null, fix_error: m.meta?.fix_error ?? null, run_offer: m.meta?.run_offer ?? null, run_offer_error: m.meta?.run_offer_error ?? null, remember: m.meta?.remember ?? null, remember_error: m.meta?.remember_error ?? null, started_run: m.meta?.started_run ?? null, options: m.meta?.options ?? null, compacted_from: m.meta?.compacted_from ?? null, proposal: m.meta?.proposal ?? null, repair: m.meta?.repair ?? null, proposal_error: m.meta?.proposal_error ?? null } });
}

/** Exchanges a fresh session is reminded of. */
const HISTORY = 10;
/** Exchanges compaction notes are written from; more than HISTORY because the notes replace them. */
const COMPACT_TURNS = 40;

/** Tokens (the last answer's `input_tokens`) a resumed session may reach before compaction; setting `assistant-context-budget`. */
const DEFAULT_CONTEXT_BUDGET = 100_000;
export const contextBudget = (store: Store): number => {
  const n = Number(store.getSetting<number>("assistant-context-budget", DEFAULT_CONTEXT_BUDGET));
  return Number.isFinite(n) && n >= 10_000 ? n : DEFAULT_CONTEXT_BUDGET;
};

/**
 * Chief compacts because not every CLI compacts its own session (cursor-agent refuses once full). Prompt and answer are
 * both bounded so compaction cannot itself overflow.
 */
export function compactionPrompt(history: AssistantTurn[]): string {
  return [
    "You are compacting a conversation between a person and an assistant about Chief (a local workflow runner) so it can continue in a fresh session.",
    "Write notes to your successor: what the person is trying to do, what was decided, the facts and identifiers that matter (workflow names, run ids, step ids, paths, URLs), what is still open, and anything you tried that did not work.",
    "Be specific and keep every id and number that a later answer would need. Do not add commentary about the conversation itself, and do not greet anyone.",
    "At most 700 words, as plain text with short headings. Nothing else in your reply.",
    "",
    "## The conversation so far",
    "",
    ...history.map((t) => `${t.role === "user" ? "Person" : "You"}: ${clip(t.text ?? "", 4000)}`),
  ].join("\n");
}

export function memoryBlock(memory: string): string {
  return ["## What this conversation has already established", "(Notes Chief wrote when the earlier session grew too large. They are the summary of the conversation before this point.)", "", clip(memory.trim(), 6000)].join("\n");
}

/** The designer's working copy, valid or not. */
export interface CanvasInput { definition: unknown; base_dir?: string | null }

// One answer at a time: the panel disables Ask while it waits.
/** Conversations being answered, and those of them the person stopped. Places answer side by side (26.7). */
const answering = new Set<number>();
const cancelling = new Set<number>();

/** Stops the answer in one place, or without a place every answer. */
export function cancelAssistantAnswer(thread?: number | null): boolean {
  const stop = thread === undefined ? [...answering] : thread != null && answering.has(thread) ? [thread] : [];
  for (const t of stop) cancelling.add(t);
  return stop.length > 0;
}
export const isAnswering = (thread: number | null) => thread != null && answering.has(thread);

/** 26.7: where a question is asked. Throws on anything else. */
export function checkPlace(v: unknown): string {
  const place = String(v ?? "");
  if (!/^(today|chief|run:\d+|workflow:.{0,100})$/.test(place)) throw new EngineError(`"${place.slice(0, 60)}" is not a place: use today, chief, run:<id> or workflow:<name>`);
  return place;
}

const under = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Chief's directory, both as given and resolved (macOS `/var` is `/private/var`). */
function chiefRoots(): string[] {
  const given = chiefRoot();
  let real = given;
  try { real = realpathSync(given); } catch { /* not there yet */ }
  return [...new Set([given, real])];
}

const inChief = (p: string) => chiefRoots().some((r) => under(p, r));

/** The folder the bot works in, and Chief's own directory. Protected paths outside that directory stay closed. */
export function botReadScope(folder: string, files: string[] = []): { allow: string[]; deny: string[]; files?: string[] } {
  const given = resolve(folder);
  let real = given;
  try { real = realpathSync(given); } catch { /* not there yet: the given path is all there is */ }
  const allow = [...new Set([given, real, ...chiefRoots()])];
  // 22.2: Chief's directory is readable, including the database the sandbox still hides from a script.
  const deny = secretPaths().filter((p) => !inChief(p) && allow.some((a) => under(p, a)));
  return { allow, deny, ...(files.length ? { files } : {}) };
}

/** 20.7: a file the person linked in a question, as it is now. */
export interface LinkedFile { path: string; size: number; sha256: string }

const MAX_LINKED = 10;
const MAX_LINKED_BYTES = 5 * 1024 * 1024;

/** The person's paths, checked: files that exist, not in a protected place (keys, tokens, shell start-up files). Chief's own directory is allowed. */
export function linkFiles(paths: unknown): LinkedFile[] {
  if (paths == null) return [];
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) throw new EngineError("`files` must be a list of paths");
  if (paths.length > MAX_LINKED) throw new EngineError(`link at most ${MAX_LINKED} files to one question`);
  const protectedPaths = [...secretPaths(), ...hookPaths()];
  const out: LinkedFile[] = [];
  for (const raw of paths as string[]) {
    const given = raw.trim().replace(/^~(?=$|\/)/, homedir());
    if (!given) continue;
    const expanded = resolve(given);
    // Refused before "no such file", so a missing key is still a protected path.
    if (!inChief(expanded) && protectedPaths.some((p) => under(expanded, p))) throw new EngineError(`${raw}: Chief bot is never given files in this place (keys, tokens, shell start-up files)`);
    let real: string;
    try { real = realpathSync(expanded); } catch { throw new EngineError(`${raw}: no such file`); }
    const st = statSync(real);
    if (!st.isFile()) throw new EngineError(`${raw}: not a file (link files, not folders)`);
    if (!inChief(real) && protectedPaths.some((p) => under(real, p))) throw new EngineError(`${raw}: Chief bot is never given files in this place (keys, tokens, shell start-up files)`);
    if (st.size > MAX_LINKED_BYTES) throw new EngineError(`${raw}: larger than 5 MB`);
    if (!out.some((f) => f.path === real)) out.push({ path: real, size: st.size, sha256: createHash("sha256").update(readFileSync(real)).digest("hex") });
  }
  return out;
}

/** The files linked anywhere in this conversation, read again now: a file that is gone is left out. */
function conversationFiles(store: Store, thread: number, added: LinkedFile[]): LinkedFile[] {
  const earlier = store.assistantMessages({ roles: ["user"], thread }).flatMap((m) => (m.meta?.files ?? []) as LinkedFile[]).map((f) => f.path);
  const out = [...added];
  for (const p of earlier) {
    if (out.some((f) => f.path === p)) continue;
    try { out.push(...linkFiles([p])); } catch { /* gone or moved: not linked any more */ }
  }
  return out;
}

function filesBlock(files: LinkedFile[]): string {
  if (!files.length) return "";
  return [
    "", "## Files the person linked", "",
    "The person linked these files to this conversation. Read them with your tools when the question needs them; they are not copied here.",
    ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
  ].join("\n");
}

/**
 * The bot's tools and MCP servers, from settings. Defaults are read-only tools and no MCP servers: the bot can rewrite
 * the canvas, so a write-capable bot reading an untrusted file is a prompt-injection path. `unasked` (26.7): nobody
 * pressed anything, so it only reads, whatever the settings allow.
 */
export function assistantTooling(store: Store, folder: string, files: string[] = [], unasked = false): { builtin: BuiltinTools; servers: McpServerRow[]; allServers: McpServerRow[]; unrestricted: boolean; label: string; readScope?: { allow: string[]; deny: string[]; files?: string[] }; chiefRoot?: string; queryCommand?: string } {
  const chosen = store.getSetting<string>("assistant-tools", "read-only");
  const tools = unasked && chosen !== "none" ? "read-only" : chosen;
  const mcp = unasked ? "none" : store.getSetting<string>("assistant-mcp", "none");
  const allServers = store.mcpServers(undefined, resolve(folder));
  const unstructured = mcp === "all";
  const builtin: BuiltinTools = tools === "default" ? "default" : tools === "none" ? "none" : "read-only";
  return {
    builtin: builtin as BuiltinTools,
    servers: unstructured ? allServers : [],
    allServers,
    unrestricted: unstructured,
    // 18.9: read-only means these places only. Without a scope it was every file on the machine, `~/.ssh` included.
    // 22.2: Chief's directory is one of the places, so a failure can be read from the database and the logs.
    ...(builtin === "read-only" ? { readScope: botReadScope(folder, files), chiefRoot: chiefRoots()[0], queryCommand: chiefDbInvocation() } : {}),
    label: `${builtin === "read-only" ? "read-only tools in its folder and in Chief's directory" : builtin === "default" ? "all its own tools" : "no tools"}${unstructured ? ", every MCP server" : ", no MCP servers"}`,
  };
}

/** The single source for the assistant's CLI: its own choice in Settings, else the one default, whatever the page (26.6). */
export function assistantAdapterFor(store: Store): string {
  const chosen = store.getSetting<string>("assistant-adapter", "");
  if (chosen && chosen !== "auto") return chosen;
  // `default-adapter` may name a CLI since switched off.
  const fallback = store.getSetting<string>("default-adapter", "claude-code");
  const may = enabledProviders(store);
  return may.includes(fallback) ? fallback : (may[0] ?? fallback);
}

/** 26.4: a model belongs to one CLI, and no other is given it. Without a choice for questions it is the default (26.6). */
export function assistantModelFor(store: Store, adapter: string): string | null {
  const chosen = store.getSetting<string>("assistant-adapter", "");
  const standard = defaultModel(store);
  const own = store.getSetting<string>("assistant-model", "") || null;
  if (chosen && chosen !== "auto") return adapter === chosen ? own : null;
  return adapter === standard.agent ? own ?? standard.model : null;
}

/** 26.7: a failed run whose cause Chief does not know is explained once, unasked. `CHIEF_EXPLAIN=off` for tests and unattended use. */
export const explainsFailures = (store: Store) => process.env.CHIEF_EXPLAIN !== "off" && store.getSetting<boolean>("explain-failures", true) !== false;

export function explainAgentError(text: string): string | null {
  if (/usage limit|weekly usage|quota|credit|rate.?limit|actionrequired/i.test(text)) {
    return "This CLI's plan or quota refused the request, so this is not something Chief can retry. The message above is the CLI's own: it names the limit and when it resets, or which model is not included. Choose another model in Settings.";
  }
  if (/is not included|not available on|unsupported model|model .* not found/i.test(text)) {
    return "That model is not on this CLI's plan. Choose another in Settings.";
  }
  if (/context|too many tokens|token limit/i.test(text)) {
    return "The conversation is longer than this model accepts. Press New to start a fresh chat — the old one stays in the history, and a fresh session is given only the last few exchanges.";
  }
  return null;
}

export async function assistantAnswer(store: Store, v: { question: string; model?: string; runId?: number | null; workflow?: CanvasInput | null; files?: unknown; place?: string; auto?: boolean }): Promise<AssistantResult> {
  if (!String(v.question ?? "").trim()) throw new EngineError("there is no question yet: type what you want to know");
  const held = v.place ? store.placeAssistantThread(v.place) : store.currentAssistantThread();
  if (v.place && isAnswering(held)) throw new EngineError("the last question here is still being answered");
  let thread = held, opened = false;
  const open = () => { opened = true; thread ??= store.createAssistantThread("", v.place); store.useAssistantThread(thread); answering.add(thread); return thread; };
  try {
    return await answerNow(store, v, open);
  } finally {
    if (opened && thread != null) { answering.delete(thread); cancelling.delete(thread); }
  }
}

async function answerNow(store: Store, v: { question: string; model?: string; runId?: number | null; workflow?: CanvasInput | null; files?: unknown; place?: string; auto?: boolean }, open: () => number): Promise<AssistantResult> {
  const typed = String(v.question ?? "").trim();
  const added = linkFiles(v.files);
  if (added.length && store.getSetting<string>("assistant-tools", "read-only") === "none") throw new EngineError("Chief has no tools (Settings › Advanced), so it could not read a linked file");
  const canvas = v.workflow ? canvasOf(v.workflow) : null;
  const run = !canvas && v.runId != null ? store.getRun(v.runId) : null;
  if (!canvas && v.runId != null && !run) throw new EngineError(`run ${v.runId} not found`);
  const runId = run?.id ?? null;
  const adapterName = assistantAdapterFor(store);
  const adapter = getAdapter(store, adapterName);
  // null means the CLI's default model.
  const model = v.model || assistantModelFor(store, adapterName);
  const workflowName = canvas ? String(canvas.definition.name ?? "") : null;

  const thread = open();
  const stopped = () => cancelling.has(thread);
  const keep = (m: Parameters<Store["addAssistantMessage"]>[0]) => store.addAssistantMessage({ ...m, thread });
  // 20.7: the conversation's linked files, as they are now; one that changed since the last answer starts a fresh session.
  const files = conversationFiles(store, thread, added);
  const linked = files.map((f) => `${f.path}:${f.sha256}`);
  // As they are now: one kept or changed by this answer starts the next question afresh, with its number.
  const notes = store.notesMark();
  const fingerprint = canvas
    ? JSON.stringify({ design: canonical(canvas.definition), files: linked, notes })
    : JSON.stringify({ run: runId, record: run ? store.messageCount(run.id, { excludeKindPrefix: ASK_PREFIX }) : null, event: store.lastEventId(), runs: store.countRuns(), files: linked, notes, ...(v.auto ? { auto: true } : {}) });
  const question = typed + filesBlock(files);
  // This conversation's last answer: a new chat must not continue the previous chat's session.
  const last = store.assistantMessages({ roles: ["assistant"], limit: 1, thread })[0];
  const memory = store.assistantThreadMemory(thread);
  // Not resumed after writing a schedule (the prompt must list its new id) or once compacted. `compactedThrough` is an
  // id, not a flag, so a session begun after a compaction still resumes.
  const retired = memory.compactedThrough != null && (last?.id ?? 0) <= memory.compactedThrough;
  const canResume = !!last?.meta?.session_id && last.meta.adapter === adapterName && last.meta.fingerprint === fingerprint && !last.meta.error && !last.meta.schedule && !retired;
  const history = assistantConversation(store, thread).slice(-HISTORY * 2);
  const remembered = canResume ? null : memory.memory;

  keep({ role: "user", content: typed, meta: { run_id: runId, model, workflow: workflowName, ...(v.auto ? { auto: true } : {}), ...(added.length ? { files: added } : {}) } });

  const folder = canvas?.baseDir ?? run?.base_dir ?? null;
  const cwd = folder && existsSync(folder) ? folder : defaultWorkspace();
  mkdirSync(cwd, { recursive: true });
  const call = (prompt: string, resume: string | null) => adapter.run({
    prompt, resumeSessionId: resume, model: model ?? undefined, cwd, timeoutMs: 5 * 60_000,
    ...(() => { const t = assistantTooling(store, cwd, files.map((f) => f.path), v.auto); return { servers: t.servers, allServers: t.allServers, unrestricted: t.unrestricted, builtinTools: t.builtin, readScope: t.readScope }; })(),
    shouldStop: () => (stopped() ? "cancel" : null),
    onEvent: (e) => {
      if (e.type === "sent") keep({ role: "prompt", content: e.prompt, meta: { argv: e.argv, command: e.argv.join(" "), adapter: adapterName, model, resume, run_id: runId, workflow: workflowName } });
      // Every execution path is recorded in full (AGENTS.md), the bot's tool loop included.
      else if (e.type === "tool_use") keep({ role: "tool", content: String(e.name ?? ""), meta: { call: "use", input: e.input ?? null, adapter: adapterName, model } });
      else if (e.type === "tool_result") keep({ role: "tool", content: String(e.content ?? "").slice(0, 4000), meta: { call: "result", is_error: !!e.is_error, adapter: adapterName, model } });
    },
  });
  // The prompt and the call share one description of the agent's reach, so they cannot disagree.
  const reach = () => assistantTooling(store, cwd, [], v.auto);
  let memoryNow = remembered;
  const full = () => canvas ? designPrompt(store, canvas, adapterName, question, history, memoryNow) : assistantPrompt(store, run, question, history, reach(), memoryNow);

  // Compact before answering, retiring the session. A failed compaction is not a failed answer: the old session is used.
  const compactedFrom = canResume ? store.assistantThreadSessionTokens(thread) : 0;
  let compacted: number | null = null;
  if (canResume && compactedFrom >= contextBudget(store)) {
    const older = assistantConversation(store, thread).slice(-COMPACT_TURNS * 2);
    const note = await adapter.run({
      prompt: compactionPrompt(older), cwd, timeoutMs: 3 * 60_000, builtinTools: "none", servers: [], allServers: [], unrestricted: false,
      shouldStop: () => (stopped() ? "cancel" : null),
    }).then((r) => (r.error || !r.text.trim() ? null : r.text.trim())).catch(() => null);
    if (note) {
      const through = last?.id ?? 0;
      store.setAssistantThreadMemory(thread, note, through);
      store.addAssistantMessage({ role: "tool", content: note, thread, meta: { call: "compaction", adapter: adapterName, model, tokens: compactedFrom } });
      memoryNow = note;
      compacted = compactedFrom;
    }
  }

  let resumed = compacted ? false : canResume;
  let res = await call(resumed ? (canvas ? designFollowUp(question) : assistantFollowUp(run, question)) : full(), resumed ? last!.meta.session_id : null);
  if (res.error && resumed) { resumed = false; res = await call(full(), null); }
  let cost = res.usage?.cost_usd ?? 0;
  const replies = [res.text];

  // Schedules are accepted in every mode (15.32); outside the designer the block must name its workflow.
  const canvasName = canvas ? workflowName : null;
  // One correction round is asked for when the workflow or schedule is refused.
  let text = res.text.trim();
  /** A new workflow proposed outside the designer, checked, awaiting the person. */
  let proposal: { name: string; definition: any; steps: number } | null = null;
  let proposalError: string | null = null;
  /** The same, when it corrects the stopped run on the page (26.16). */
  let repair: Repair | null = null;
  let change: WorkflowChange | null = null;
  let changeError: string | null = null;
  let schedule: ScheduleChange | null = null;
  let scheduleError: string | null = null;
  let fix: StepFixChange | null = null;
  let fixError: string | null = null;
  let runOffer: RunOffer | null = null;
  let runOfferError: string | null = null;
  let noted: RememberChange | null = null;
  let notedError: string | null = null;
  let options: AssistantOptions | null = null;
  if (!res.error) {
    // An explanation nobody asked for only explains: it may not change a step or write a schedule.
    const read = (t: string): ReturnType<typeof readReply> => { const r = readReply(t); return v.auto ? { text: r.text } : r; };
    let reply = read(text);
    let checked = canvas && reply.workflow ? checkProposal(canvas.definition, reply.workflow) : null;
    const ownName = run ? store.getWorkflow(run.workflow_id)?.name : undefined;
    const mends = (w: unknown) => !!ownName && isRepairOf(run, ownName, w);
    // A new workflow is checked against an empty definition so nothing is inherited; a correction keeps what its run has.
    const checkOwn = (w: unknown) => mends(w) ? checkProposal(run!.definition, asRepair(run!, ownName!, w)) : checkProposal({ nodes: [] }, w);
    const proposalProblems = (w: unknown, err: string | undefined, prior: string[]) => {
      // A correction that never arrived keeps the earlier refusal.
      if (!w) return prior;
      if (err) return [err];
      const v = checkOwn(w);
      const missing = v.ok && mends(w) ? missingInputs(v.workflow, mergeInputs(v.workflow.inputs, run!.inputs)) : [];
      return v.ok ? missing.map((m) => `this run has no value for inputs.${m}: correct it without a new input`) : v.errors;
    };
    const fixProblemsOf = (r: { fix?: StepFixRequest; fixError?: string }, prior: string[]) => {
      if (r.fixError) return [r.fixError];
      if (!r.fix) return prior;
      return stepFixProblems(store, run, r.fix);
    };
    let problems = canvas ? (reply.workflowError ? [reply.workflowError] : checked && !checked.ok ? checked.errors : []) : proposalProblems(reply.workflow, reply.workflowError, []);
    let sched = checkScheduleReply(store, canvasName, reply, !!canvas);
    let schedProblems = reply.scheduleError ? [reply.scheduleError] : sched.error ? [sched.error] : [];
    let fixProblems = fixProblemsOf(reply, []);
    let offered = checkRunReply(store, canvasName, reply);
    const about = canvasName || (run ? store.getWorkflow(run.workflow_id)?.name ?? null : null);
    const noteProblem = (r: ReturnType<typeof readReply>): string | null => {
      if (!r.remember) return r.rememberError ?? null;
      try { remember(store, r.remember, about, runId, true); return null; } catch (e: any) { return e.message; }
    };
    notedError = noteProblem(reply);
    if ((problems.length || schedProblems.length || fixProblems.length || offered.error || notedError) && res.sessionId) {
      // Kept so a correction that never comes still reports the original reason.
      const workflowReasons = problems;
      const scheduleReasons = schedProblems;
      const fixReasons = fixProblems;
      const runReasons = offered.error ? [offered.error] : [];
      const noteReasons = notedError ? [notedError] : [];
      const want = [workflowReasons.length ? "the complete corrected workflow in a ```chief-workflow block" : null, scheduleReasons.length ? "the corrected schedule in a ```chief-schedule block" : null, fixReasons.length ? "the corrected step in a ```chief-fix block" : null, runReasons.length ? "the corrected run in a ```chief-run block" : null, noteReasons.length ? "the corrected note in a ```chief-remember block" : null].filter(Boolean).join(" and ");
      const again = await call(["Chief did not accept that, so nothing was changed:", ...[...workflowReasons, ...scheduleReasons, ...fixReasons, ...runReasons, ...noteReasons].map((p) => `- ${p}`), "", `Send your reply again with ${want}.`].join("\n"), res.sessionId);
      cost += again.usage?.cost_usd ?? 0;
      replies.push(again.text);
      if (!again.error && again.text.trim()) {
        res = again;
        reply = read(again.text.trim());
        checked = canvas && reply.workflow ? checkProposal(canvas.definition, reply.workflow) : null;
        problems = canvas
          ? (reply.workflowError ? [reply.workflowError] : checked && !checked.ok ? checked.errors : workflowReasons.length && !reply.workflow ? workflowReasons : [])
          : proposalProblems(reply.workflow, reply.workflowError, workflowReasons);
        sched = checkScheduleReply(store, canvasName, reply, !!canvas);
        schedProblems = reply.scheduleError ? [reply.scheduleError] : sched.error ? [sched.error] : scheduleReasons.length && !reply.schedule ? scheduleReasons : [];
        fixProblems = fixProblemsOf(reply, fixReasons);
        offered = checkRunReply(store, canvasName, reply);
        notedError = reply.remember || reply.rememberError ? noteProblem(reply) : noteReasons[0] ?? null;
        if (!offered.offer && !offered.error && runReasons.length) offered = { offer: null, error: runReasons[0] };
      }
    }
    text = reply.text;
    options = reply.options ?? null;
    // Without a canvas a refusal belongs in `proposalError`, not `changeError` (the canvas's field).
    if (!canvas && problems.length) proposalError = problems.join("\n");
    else if (!canvas && reply.workflow) {
      const v = checkOwn(reply.workflow);
      // Read again: the run may have been resumed while the bot was writing.
      if (mends(reply.workflow)) repair = planRepair(store, store.getRun(run!.id) ?? run!, v.workflow);
      if (!repair) proposal = { name: String(v.workflow.name ?? ""), definition: v.workflow, steps: Array.isArray(v.workflow.nodes) ? v.workflow.nodes.length : 0 };
    }
    if (problems.length) changeError = problems.join("\n");
    else if (canvas && checked?.ok && canonical(checked.workflow) !== canonical(canvas.definition)) {
      change = { workflow: checked.workflow.name, before: canvas.definition, after: checked.workflow, summary: summarizeChange(canvas.definition, checked.workflow) };
      if (!text) text = "Done.";
    }
    if (schedProblems.length) scheduleError = schedProblems.join("\n");
    else if (sched.change) {
      // Written now, not drafted (15.33), so the answer records what was really written.
      try {
        schedule = writeSchedule(store, sched.change);
        if (!text) text = schedule.action === "create" ? "Scheduled." : "Changed the schedule.";
      } catch (e: any) { scheduleError = e.message; }
    }
    if (reply.remember && !notedError) {
      try {
        noted = remember(store, reply.remember, about, runId);
        if (!text) text = noted.action === "forgot" ? "Forgotten." : "I will remember that.";
      } catch (e: any) { notedError = e.message; }
    }
    runOffer = offered.offer;
    runOfferError = offered.error;
    if (runOffer && !text) text = `Ready to run ${runOffer.workflow}.`;
    if (fixProblems.length) fixError = fixProblems.join("\n");
    else if (reply.fix && run) {
      try {
        const written = changeStep(store, run.id, reply.fix.step, {
          ...(reply.fix.prompt !== undefined ? { prompt: reply.fix.prompt } : {}),
          ...(reply.fix.model !== undefined ? { model: reply.fix.model } : {}),
        });
        if (written.changed) {
          fix = { run_id: run.id, step: reply.fix.step, summary: fixSummary(reply.fix.step, written.changes), changes: written.changes };
          if (!text) text = "Updated the step.";
        }
      } catch (e: any) { fixError = e.message; }
    }
  }

  // A person's Stop is not reported as a failure.
  const stoppedByPerson = stopped() || res.cancelled;
  const error = stoppedByPerson
    ? (res.error && !/cancel|stop|abort|interrupt/i.test(res.error) ? res.error : "stopped")
    : res.error ?? (res.interrupted ? "the agent was stopped" : !text && !repair && !changeError && !scheduleError && !fixError && !runOfferError && !notedError ? "the agent returned nothing" : null);
  // A workflow named or renamed here takes its conversation along.
  if (change && v.place?.startsWith("workflow:")) store.moveAssistantThread(thread, `workflow:${change.workflow}`);
  keep({
    role: "assistant", content: text,
    meta: {
      adapter: adapterName, model, session_id: res.sessionId, usage: res.usage, cost_usd: cost, resumed, run_id: runId, error,
      // Tokens before compaction; set only on the answer that followed one.
      ...(compacted ? { compacted_from: compacted } : {}),
      // The canvas expected after this answer; the session resumes while it still matches.
      fingerprint: canvas ? JSON.stringify({ design: canonical(change ? change.after : canvas.definition), files: linked, notes }) : fingerprint,
      ...(canvas ? { workflow: change?.workflow ?? workflowName, change, change_error: changeError, schedule, schedule_error: scheduleError, fix, fix_error: fixError, run_offer: runOffer, run_offer_error: runOfferError, remember: noted, remember_error: notedError, options, replies } : { proposal, repair, proposal_error: proposalError, schedule, schedule_error: scheduleError, fix, fix_error: fixError, run_offer: runOffer, run_offer_error: runOfferError, remember: noted, remember_error: notedError, options, replies }),
    },
  });
  if (error) throw new EngineError(`${adapterName} could not answer: ${error}`);
  log(`assistant: question answered by ${adapterName}${model ? ` (${model})` : ""}${runId != null ? ` about run ${runId}` : ""}${canvas ? ` in the designer (${workflowName || "new workflow"})${change ? `, canvas changed: ${change.summary.join("; ")}` : changeError ? ", a change was not accepted" : ""}` : ""}${schedule ? `, schedule ${schedule.action === "create" ? "created" : "changed"}: ${schedule.description}` : scheduleError ? ", a schedule was not accepted" : ""}${fix ? `, step ${fix.step} updated` : fixError ? ", a step was not changed" : ""}${runOffer ? `, a run of ${runOffer.workflow} offered` : runOfferError ? ", a run was not offered" : ""}${noted ? `, a note ${noted.action} for ${noted.workflow}` : notedError ? ", a note was not kept" : ""}${resumed ? ", session continued" : ""}, $${cost.toFixed(4)}`);
  return { answer: text, adapter: adapterName, model, session_id: res.sessionId, cost_usd: cost, resumed, run_id: runId, workflow: canvas ? change?.workflow ?? workflowName : null, change, change_error: changeError, schedule, schedule_error: scheduleError, fix, fix_error: fixError, run_offer: runOffer, run_offer_error: runOfferError, remember: noted, remember_error: notedError, options, conversation: assistantConversation(store, thread) };
}

function canvasOf(w: CanvasInput): { definition: any; baseDir: string | null } {
  const d = w.definition;
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new EngineError("`workflow.definition` must be the workflow on the canvas, as a JSON object");
  return { definition: d, baseDir: typeof w.base_dir === "string" && w.base_dir.trim() ? resolve(w.base_dir.trim()) : null };
}

function designFollowUp(question: string): string {
  return ["Follow-up (the canvas is as you last saw or left it).", "", question, "", DESIGN_REMINDER].join("\n");
}

/** The Schedules form's check, plus: a change's id must belong to this workflow. */
function checkScheduleReply(store: Store, canvasName: string | null, reply: { schedule?: ScheduleProposal }, inDesigner = true): { change: ScheduleChange | null; error: string | null } {
  const p = reply.schedule;
  if (!p) return { change: null, error: null };
  try {
    if (p.action === "create") {
      // Outside the designer the workflow must be named.
      const name = p.workflow ?? canvasName;
      if (!name) throw new EngineError(inDesigner ? "this workflow has no name yet: name it before scheduling it" : "say which workflow to schedule, by its name");
      if (!p.workflow && !inDesigner) throw new EngineError("say which workflow to schedule, by its name");
      const wf = store.getWorkflow(name);
      if (!wf) throw new EngineError(`workflow "${name}" not found`);
      const checked = checkSchedule(store, name, p.cron!, p.inputs ?? {});
      return { change: { action: "create", workflow: wf.name, id: null, cron: checked.cron, inputs: p.inputs ?? {}, ...(p.missed ? { missed: p.missed } : {}), description: `${cronPhrase(checked.cron)}${p.missed === "skip" ? "" : ", catching up if missed"}` }, error: null };
    }
    const row = store.schedule(p.id!);
    if (!row) throw new EngineError(`schedule ${p.id} not found`);
    if (p.action === "delete") {
      const targetName = p.workflow ?? canvasName;
      if (targetName && targetName !== row.workflow_name) throw new EngineError(`schedule ${p.id} belongs to "${row.workflow_name}", not "${targetName}"`);
      // Cron and inputs are kept so a mistaken delete can be recreated.
      return { change: { action: "delete", workflow: row.workflow_name, id: row.id, cron: row.cron, inputs: row.inputs ?? {}, description: cronPhrase(row.cron) }, error: null };
    }
    // Another workflow's schedule is touched only when that workflow is named.
    const target = p.workflow ?? canvasName;
    if (target && target !== row.workflow_name) throw new EngineError(`schedule ${p.id} belongs to "${row.workflow_name}", not "${target}"`);
    // Check the resulting cron+inputs pair: a new cron may need inputs the old one did not.
    const checked = checkSchedule(store, row.workflow_name, p.cron ?? row.cron, p.inputs ?? row.inputs ?? {});
    const enabled = p.enabled ?? !!row.enabled;
    return {
      change: { action: "update", workflow: row.workflow_name, id: row.id, cron: p.cron !== undefined ? checked.cron : undefined, inputs: p.inputs, enabled: p.enabled, missed: p.missed, description: `${cronPhrase(checked.cron)}, ${enabled ? "enabled" : "paused"}` },
      error: null,
    };
  } catch (e: any) {
    return { change: null, error: e.message };
  }
}

/** Paths of the values in `given`, as far down as the workflow's inputs go: an input may itself hold an object. */
function givenPaths(given: unknown, fields: InputField[], at = ""): string[] {
  if (at && fields.some((f) => f.path === at)) return [at];
  if (!given || typeof given !== "object" || Array.isArray(given)) return [at];
  return Object.entries(given).flatMap(([k, v]) => givenPaths(v, fields, at ? `${at}.${k}` : k));
}
const valueAt = (given: unknown, path: string) => path.split(".").reduce((v: any, k) => v?.[k], given);

/** 25.3: the workflow exists and can run, and every value is one it asks for. What is missing is asked of the person. */
function checkRunReply(store: Store, canvasName: string | null, reply: { run?: RunRequest; runError?: string }): { offer: RunOffer | null; error: string | null } {
  if (reply.runError) return { offer: null, error: reply.runError };
  if (!reply.run) return { offer: null, error: null };
  const name = reply.run.workflow ?? canvasName;
  if (!name) return { offer: null, error: "say which workflow to run, by its name" };
  const wf = store.getWorkflow(name);
  if (!wf) return { offer: null, error: `workflow "${name}" not found` };
  if (wf.archived_at) return { offer: null, error: `workflow "${name}" is archived, so it cannot be run` };
  const fields = describeInputs(wf.definition);
  const paths = givenPaths(reply.run.inputs, fields).filter(Boolean);
  const unknown = paths.filter((p) => !fields.some((f) => f.path === p));
  if (unknown.length) return { offer: null, error: `"${name}" does not ask for ${unknown.join(", ")}. ${fields.length ? `Its inputs are: ${fields.map((f) => `${f.path} (${f.label})`).join(", ")}` : "It asks for nothing"}` };
  const inputs = structuredClone(reply.run.inputs);
  // An optional field nobody mentioned is empty, not a reason to stop: the form would let it stay empty too.
  for (const f of fields) if (f.declared && !f.required && !f.has_default && !paths.includes(f.path)) setInputPath(inputs, f.path, "");
  const merged = mergeInputs(wf.definition.inputs, inputs);
  const missing = new Set([...missingRequired(wf.definition, merged).map((f) => f.path), ...missingInputs(wf.definition, merged)]);
  return {
    offer: {
      workflow: wf.name, inputs, asks: fields.length,
      values: fields.filter((f) => paths.includes(f.path)).map((f) => ({ label: f.label, value: valueAt(reply.run!.inputs, f.path) })),
      missing: fields.filter((f) => missing.has(f.path)).map((f) => f.label),
    },
    error: null,
  };
}

const STOPPED_FOR_FIX = ["failed", "paused", "interrupted", "waiting_gate"];

/** Why a chief-fix block cannot be written, or none. Does not write. */
function stepFixProblems(store: Store, run: RunRow | null, fix: StepFixRequest): string[] {
  if (!run) return ["a step is changed only while its run is open"];
  if (!STOPPED_FOR_FIX.includes(run.status)) return [`run ${run.id} is ${run.status}: a step can be changed only while the run is stopped`];
  const found = findStep(run.definition, fix.step);
  if (!found) return [`step "${fix.step}" not found in run ${run.id}`];
  if (!found.agent) return [`step "${fix.step}" is not an agent step: only an agent step's prompt or model can be changed`];
  const last = store.latestNodeRun(run.id, found.top.id);
  if (last?.status === "completed") return [`step "${fix.step}" has already completed and its result is kept`];
  if (fix.prompt !== undefined && !fix.prompt.trim()) return ["the prompt cannot be empty"];
  if (fix.model) {
    const to = fix.model.trim();
    if (to && !/^[A-Za-z0-9._:/[\]-]{1,100}$/.test(to)) return [`"${to}" is not a model name`];
  }
  return [];
}

function fixSummary(step: string, changes: { field: string; to: string | null }[]): string {
  const bits = changes.map((c) => c.field === "prompt" ? "its prompt" : `its model${c.to ? ` to ${c.to}` : " (the CLI's default)"}`);
  return `Updated ${bits.join(" and ")} of step ${step} on this run. Press Resume to run the step again. The workflow in the designer is unchanged.`;
}

function cronPhrase(cron: string): string {
  const next = nextRun(cron);
  return `${describeCron(cron)}${next ? ` (next ${minuteKey(next)})` : ""}`;
}

function writeSchedule(store: Store, c: ScheduleChange): ScheduleChange {
  if (c.action === "delete") {
    if (!store.removeSchedule(c.id!)) throw new EngineError(`schedule ${c.id} not found`);
    return c;
  }
  const row = c.action === "create"
    ? addSchedule(store, c.workflow, c.cron!, c.inputs ?? {}, c.missed)
    : setSchedule(store, c.id!, {
      ...(c.cron !== undefined ? { cron: c.cron } : {}),
      ...(c.inputs !== undefined ? { inputs: c.inputs } : {}),
      ...(c.enabled !== undefined ? { enabled: c.enabled } : {}),
      ...(c.missed !== undefined ? { missed: c.missed } : {}),
    });
  return { ...c, id: row.id };
}

function designPrompt(store: Store, canvas: { definition: any; baseDir: string | null }, adapterName: string, question: string, history: AssistantTurn[], memory?: string | null): string {
  const name = typeof canvas.definition.name === "string" ? canvas.definition.name : "";
  const stored = name ? store.getWorkflow(name) : null;
  // Same folder resolution as the designer's server list.
  const set = store.getSetting<string | null>("workspace-dir", null);
  const workspace = resolve(set ? set.replace(/^~(?=$|\/)/, homedir()) : defaultWorkspace());
  const folder = canvas.baseDir ?? stored?.base_dir ?? (name ? join(workspace, name) : workspace);
  const rows = store.mcpServers(adapterName, resolve(folder));
  const servers = (rows.length ? rows : store.mcpServers(adapterName, workspace)).map((s) => ({ name: s.name, status: String(s.config?.status ?? "unknown") }));
  const parts = [DESIGN_INSTRUCTIONS, "", "## What the person says", "", question, "", describeCanvas({ definition: canvas.definition, version: stored?.version ?? null, baseDir: folder, servers, taken: store.listWorkflows().map((w) => w.name), schedules: name ? store.schedules().filter((s) => s.workflow_name === name).map((s) => ({ id: s.id, cron: s.cron, inputs: s.inputs, enabled: !!s.enabled, missed: s.missed })) : [] })];
  parts.push("", describeOverview(store, null));
  if (memory) parts.push("", memoryBlock(memory));
  if (history.length) {
    parts.push("", "## Earlier in this conversation", "");
    for (const t of history) parts.push(t.role === "user" ? `Person: ${t.text}` : `You: ${clip(t.text, LIMIT.answer)}${t.meta?.change ? `\n(You changed the canvas: ${t.meta.change.summary.join("; ")})` : ""}${t.meta?.schedule ? `\n(You scheduled: ${t.meta.schedule.description})` : ""}${t.meta?.options ? `\n(You offered: ${t.meta.options.options.join(" | ")})` : ""}`, "");
  }
  return parts.join("\n");
}

function assistantFollowUp(run: RunRow | null, question: string): string {
  return [`Follow-up question (nothing has changed in Chief since your last answer${run ? `; the person is still looking at run #${run.id}` : ""}). Answer it the same way, from what you were given.`, "", question].join("\n");
}

function assistantPrompt(store: Store, run: RunRow | null, question: string, history: AssistantTurn[], reach?: Reach, memory?: string | null): string {
  const parts = [reach ? instructionsFor(reach) : INSTRUCTIONS.join("\n"), "", "## The question", "", run ? `(The person is looking at the page of run #${run.id}.)` : "(The person is not looking at a particular run.)", "", question, "", describeOverview(store, run?.id ?? null)];
  if (memory) parts.push("", memoryBlock(memory));
  if (run) parts.push("", "# The run the person is looking at", "", describeRun(store, run));
  // Whole, because a correction of it has to be complete (26.16); the record above cuts long prompts.
  if (run && STOPPED_FOR_FIX.includes(run.status)) {
    const whole = JSON.stringify(withoutLayout(run.definition), null, 2);
    if (whole.length <= LIMIT.total) parts.push("", "## This run's workflow, complete", "", "```json", whole, "```");
  }
  if (history.length) {
    parts.push("", "## Earlier questions and answers in this conversation", "");
    for (const t of history) parts.push(t.role === "user" ? `Person${t.meta?.run_id != null ? ` (on run #${t.meta.run_id})` : ""}: ${t.text}` : `You: ${clip(t.text, LIMIT.answer)}`, "");
  }
  return parts.join("\n");
}

function describeOverview(store: Store, openRunId: number | null): string {
  const out: string[] = ["# Chief right now", "", "## Workflows", ""];
  const workflows = store.liveWorkflows();
  const archived = store.archivedWorkflows();
  if (!workflows.length) out.push("No workflows yet.");
  for (const w of workflows) {
    const steps = (w.definition?.nodes ?? []).map((n: any) => `${n.id} (${n.type})`);
    const about = w.definition?.description;
    out.push(`- ${w.name} (version ${w.version})${about ? `: ${clip(String(about), 300).replace(/\s+/g, " ")}` : ""}`, `  - steps: ${steps.length ? steps.join(", ") : "none"}`);
    // 25.3: what a run of it is given, so a run can be offered with the values in the right places.
    const fields = describeInputs(w.definition);
    out.push(fields.length ? "  - inputs:" : "  - inputs: none, it can be run as it is");
    for (const f of fields) out.push(`    - ${f.path} (${f.label}, ${f.type}${f.required ? ", required" : ""})${f.description ? `: ${clip(f.description, 160)}` : ""}${f.has_default && f.default !== "" ? ` — default ${clip(j(f.default), 120).replace(/\s+/g, " ")}` : ""}${f.options ? ` — one of ${f.options.map((o) => JSON.stringify(o.value)).join(", ")}` : ""}`);
    for (const n of store.workflowNotes(w.name)) out.push(`  - remembers (note ${n.id}): ${n.text}`);
    for (const set of store.listInputSets(5, 0, w.id)) out.push(`  - saved data set "${set.name}": ${clip(JSON.stringify(set.values ?? {}), 600)}`);
  }
  if (archived.length) out.push("", `Archived, so not to be run or scheduled: ${archived.slice(0, 30).map((w) => w.name).join(", ")}${archived.length > 30 ? `, and ${archived.length - 30} more` : ""}.`);
  // Ids are listed because the schedule block needs them (15.32).
  const all = store.schedules();
  out.push("", "## Schedules", "");
  if (!all.length) out.push("None yet. A schedule is how a workflow starts by itself.");
  for (const w of workflows) {
    const mine = all.filter((s) => s.workflow_name === w.name);
    if (!mine.length) continue;
    out.push(`- ${w.name}:`, ...mine.map((s) => `  - #${s.id}: \`${s.cron}\` (${describeCron(s.cron)}), ${s.enabled ? "enabled" : "paused"}${s.missed === "catch-up" ? ", catches up if missed" : ""}${s.inputs && Object.keys(s.inputs).length ? `, inputs ${JSON.stringify(s.inputs)}` : ""}`));
  }
  const total = store.countRuns();
  const runs = store.listRuns(20);
  out.push("", `## Runs (the newest ${runs.length} of ${total})`, "");
  if (!runs.length) out.push("No runs yet.");
  for (const r of runs) out.push(`- run #${r.id}${r.id === openRunId ? " (the one on show)" : ""}: ${r.workflow_name} v${r.workflow_version}, ${r.status}, created ${r.created_at}, $${(r.cost_usd ?? 0).toFixed(4)}${r.error ? `, error: ${clip(r.error, 300).replace(/\n/g, " ")}` : ""}`);
  const waiting = store.gates({ status: "waiting" });
  out.push("", "## Gates waiting for the person", "");
  if (!waiting.length) out.push("None.");
  for (const g of waiting) out.push(`- gate ${g.id} in run #${g.run_id}${g.node_id ? ` at step ${g.node_id}` : ""} (${g.kind}, ${g.reason}): ${clip(j(g.payload?.message ?? g.payload?.title ?? g.payload), 300).replace(/\n/g, " ")}`);
  return out.join("\n");
}
