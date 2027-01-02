import { validateWorkflow } from "./workflow/load.ts";
import { readRememberBlock, type RememberRequest } from "./workflow-notes.ts";
import { nodeSchema } from "./workflow/schema.ts";
import { describeCron } from "./util/cron.ts";

/**
 * Designer assistant (9.65): a tool-less agent sees the canvas as text and replies with the complete workflow in a
 * `chief-workflow` block; the page puts it on the canvas and the designer's autosave stores it.
 */

export interface WorkflowChange { workflow: string; before: any; after: any; summary: string[] }
/** The panel adds its own free-text entry. */
export interface AssistantOptions { question: string; options: string[] }

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** The agent neither sees nor sets positions. */
export function withoutLayout(def: any): any {
  const d = clone(def) ?? {};
  if (Array.isArray(d.nodes)) for (const n of d.nodes) if (n && typeof n === "object") delete n.position;
  return d;
}

/** Layout- and default-insensitive text, to tell whether the canvas changed. */
export function canonical(def: any): string {
  const bare = withoutLayout(def);
  const v = validateWorkflow(clone(bare));
  return JSON.stringify(v.ok ? withoutLayout(v.workflow) : bare);
}

const BLOCK = (tag: string) => new RegExp("```" + tag + "[^\\n]*\\n([\\s\\S]*?)\\n```", "g");

/** The last block of each kind counts. */
/** A correction of one step on the run the person is looking at. Checked, then written by `changeStep`. */
export interface StepFixRequest {
  step: string;
  prompt?: string;
  /** `null` clears it, so the step uses the CLI's default model. */
  model?: string | null;
}

export function readReply(text: string): { text: string; workflow?: unknown; workflowError?: string; options?: AssistantOptions; schedule?: ScheduleProposal; scheduleError?: string; fix?: StepFixRequest; fixError?: string; run?: RunRequest; runError?: string; remember?: RememberRequest; rememberError?: string } {
  const out: ReturnType<typeof readReply> = { text };
  const wf = [...text.matchAll(BLOCK("chief-workflow"))].at(-1);
  if (wf) {
    try {
      out.workflow = JSON.parse(wf[1]);
      if (!out.workflow || typeof out.workflow !== "object" || Array.isArray(out.workflow)) { out.workflow = undefined; out.workflowError = "the chief-workflow block must hold one JSON object"; }
    } catch (e: any) { out.workflowError = `the chief-workflow block is not valid JSON: ${e.message}`; }
  }
  const op = [...text.matchAll(BLOCK("chief-options"))].at(-1);
  if (op) {
    try {
      const o = JSON.parse(op[1]);
      const options = (Array.isArray(o) ? o : o?.options ?? []).filter((x: unknown) => typeof x === "string" && x.trim()).map((x: string) => x.trim()).slice(0, 6);
      if (options.length) out.options = { question: typeof o?.question === "string" ? o.question.trim() : "", options };
    } catch { /* unreadable options are dropped */ }
  }
  const sc = [...text.matchAll(BLOCK("chief-schedule"))].at(-1);
  if (sc) {
    const read = readScheduleBlock(sc[1]);
    if (read.proposal) out.schedule = read.proposal;
    else out.scheduleError = read.error!;
  }
  const fx = [...text.matchAll(BLOCK("chief-fix"))].at(-1);
  if (fx) {
    const read = readFixBlock(fx[1]);
    if (read.fix) out.fix = read.fix;
    else out.fixError = read.error!;
  }
  const rn = [...text.matchAll(BLOCK("chief-run"))].at(-1);
  if (rn) {
    const read = readRunBlock(rn[1]);
    if (read.run) out.run = read.run;
    else out.runError = read.error!;
  }
  const rm = [...text.matchAll(BLOCK("chief-remember"))].at(-1);
  if (rm) {
    const read = readRememberBlock(rm[1]);
    if (read.remember) out.remember = read.remember;
    else out.rememberError = read.error!;
  }
  out.text = text.replace(BLOCK("chief-remember"), "").replace(BLOCK("chief-run"), "").replace(BLOCK("chief-workflow"), "").replace(BLOCK("chief-options"), "").replace(BLOCK("chief-schedule"), "").replace(BLOCK("chief-fix"), "").replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

/** A run the bot offers (25.3). Checked against the workflow's inputs, then started by the person's click, never by the bot. */
export interface RunRequest { workflow?: string; inputs: Record<string, unknown> }

export function readRunBlock(json: string): { run?: RunRequest; error?: string } {
  let v: any;
  try { v = JSON.parse(json); } catch (e: any) { return { error: `the chief-run block is not valid JSON: ${e.message}` }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the chief-run block must hold one JSON object" };
  if (v.workflow !== undefined && (typeof v.workflow !== "string" || !v.workflow.trim())) return { error: "`workflow` must be the name of a workflow" };
  if (v.inputs !== undefined && (!v.inputs || typeof v.inputs !== "object" || Array.isArray(v.inputs))) return { error: "`inputs` must be one JSON object" };
  return { run: { ...(v.workflow ? { workflow: v.workflow.trim() } : {}), inputs: v.inputs ?? {} } };
}

/** Shape only. The run, the step and the prompt are checked later, against the store. */
export function readFixBlock(json: string): { fix?: StepFixRequest; error?: string } {
  let v: any;
  try { v = JSON.parse(json); } catch (e: any) { return { error: `the chief-fix block is not valid JSON: ${e.message}` }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the chief-fix block must hold one JSON object" };
  if (typeof v.step !== "string" || !v.step.trim()) return { error: "a chief-fix block needs `step`: the id of the step to correct" };
  if (v.prompt !== undefined && typeof v.prompt !== "string") return { error: "`prompt` must be the step's new prompt, as text" };
  if (v.model !== undefined && v.model !== null && typeof v.model !== "string") return { error: "`model` must be a model name, or null to use the CLI's default" };
  if (v.prompt === undefined && v.model === undefined) return { error: "a chief-fix block must set `prompt` or `model`" };
  return {
    fix: {
      step: v.step.trim(),
      ...(v.prompt !== undefined ? { prompt: v.prompt } : {}),
      ...(v.model !== undefined ? { model: v.model === null ? null : String(v.model).trim() } : {}),
    },
  };
}

/** A request, not a write: checked by chief, then sent by the page to `/api/schedules`. */
export interface ScheduleProposal {
  action: "create" | "update" | "delete";
  /** Defaults to the one on the canvas. */
  workflow?: string;
  id?: number;
  cron?: string;
  inputs?: Record<string, unknown>;
  enabled?: boolean;
  /** 21.1 */
  missed?: "skip" | "catch-up";
}

/** Shape only; the workflow and cron are checked later, against the store. */
export function readScheduleBlock(json: string): { proposal?: ScheduleProposal; error?: string } {
  let v: any;
  try { v = JSON.parse(json); } catch (e: any) { return { error: `the chief-schedule block is not valid JSON: ${e.message}` }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the chief-schedule block must hold one JSON object" };
  const action = v.action;
  if (action !== "create" && action !== "update" && action !== "delete") return { error: 'a chief-schedule block needs `action`: "create", "update" or "delete"' };
  if (v.workflow !== undefined && (typeof v.workflow !== "string" || !v.workflow.trim())) return { error: "`workflow` must be the name of a workflow" };
  if (v.inputs !== undefined && (!v.inputs || typeof v.inputs !== "object" || Array.isArray(v.inputs))) return { error: "`inputs` must be one JSON object" };
  if (v.enabled !== undefined && typeof v.enabled !== "boolean") return { error: "`enabled` must be true or false" };
  if (v.missed !== undefined && v.missed !== "skip" && v.missed !== "catch-up") return { error: '`missed` must be "skip" or "catch-up"' };
  if (action === "create") {
    if (typeof v.cron !== "string" || !v.cron.trim()) return { error: "a new schedule needs `cron`: a five-field cron expression" };
  } else if (action === "delete") {
    if (!Number.isInteger(v.id) || v.id < 1) return { error: "deleting a schedule needs its `id`, as shown in the list of this workflow's schedules" };
    if (v.cron !== undefined || v.inputs !== undefined || v.enabled !== undefined || v.missed !== undefined) return { error: 'a `delete` carries only `id` (and `workflow` if it is not the one in view)' };
  } else {
    if (!Number.isInteger(v.id) || v.id < 1) return { error: "changing a schedule needs its `id`, as shown in the list of this workflow's schedules" };
    if (v.cron !== undefined && (typeof v.cron !== "string" || !v.cron.trim())) return { error: "`cron` must be a five-field cron expression" };
    if (v.cron === undefined && v.enabled === undefined && v.inputs === undefined && v.missed === undefined) return { error: "an update must change something: `cron`, `inputs`, `enabled` or `missed`" };
  }
  return { proposal: { action, workflow: typeof v.workflow === "string" ? v.workflow.trim() : undefined, id: v.id, cron: typeof v.cron === "string" ? v.cron.trim() : undefined, inputs: v.inputs, enabled: v.enabled, missed: v.missed } };
}

/** Top-level steps plus inner, loop, check and compensation steps. */
function parts(def: any): { where: string; node: any }[] {
  const out: { where: string; node: any }[] = [];
  for (const n of Array.isArray(def?.nodes) ? def.nodes : []) {
    if (!n || typeof n !== "object") continue;
    out.push({ where: String(n.id), node: n });
    if (n.compensate) out.push({ where: `${n.id} (compensation)`, node: n.compensate });
    if (n.node && typeof n.node === "object") {
      out.push({ where: `${n.id} (inner step)`, node: n.node });
      if (n.node.compensate) out.push({ where: `${n.id} (inner step's compensation)`, node: n.node.compensate });
    }
    if (n.check && typeof n.check === "object") out.push({ where: `${n.id} (its check)`, node: n.check });
    for (const step of Array.isArray(n.nodes) ? n.nodes : []) {
      if (!step || typeof step !== "object") continue;
      out.push({ where: `${step.id} (in loop ${n.id})`, node: step });
      if (step.check && typeof step.check === "object") out.push({ where: `${step.id} (its check, in loop ${n.id})`, node: step.check });
    }
  }
  return out;
}

/** Validates, and refuses changes to person-owned fields: model, agent, sandbox. */
export function checkProposal(before: any, raw: unknown): { ok: boolean; errors: string[]; warnings: string[]; workflow?: any } {
  const v = validateWorkflow(clone(raw));
  const errors = [...v.errors];
  const had = parts(before);
  const sandboxes = new Set(had.filter((p) => p.node.sandbox).map((p) => JSON.stringify(p.node.sandbox)));
  const models = new Set([before?.model, ...had.map((p) => p.node.model)].filter(Boolean));
  const agents = new Set([before?.agent, ...had.map((p) => p.node.agent)].filter(Boolean));
  for (const p of parts(raw)) {
    if (p.node.sandbox && typeof p.node.sandbox === "object" && !sandboxes.has(JSON.stringify(p.node.sandbox))) errors.push(`step "${p.where}": \`sandbox\` (network, write, env) is granted and approved by the person in the step's panel; leave it out or exactly as it was`);
    if (p.node.model && !models.has(p.node.model)) errors.push(`step "${p.where}": \`model\` is chosen by the person from the agent CLI's list; leave it out, or as it was`);
    if (p.node.agent && !agents.has(p.node.agent)) errors.push(`step "${p.where}": \`agent\` (the agent CLI) is chosen by the person; leave it out, or as it was`);
  }
  if ((raw as any)?.agent && !agents.has((raw as any).agent)) errors.push("`agent` (the workflow's agent CLI) is chosen by the person; leave it out, or as it was");
  if ((raw as any)?.model && !models.has((raw as any).model)) errors.push("`model` (the workflow's model) is chosen by the person; leave it out, or as it was");
  // Schema-mismatch warnings are errors for the assistant.
  errors.push(...v.warnings.filter((w) => w.includes("which the output schema of")));
  if (errors.length) return { ok: false, errors, warnings: v.warnings };
  return { ok: true, errors: [], warnings: v.warnings, workflow: withoutLayout(v.workflow) };
}

export function summarizeChange(before: any, after: any): string[] {
  const out: string[] = [];
  const b = withoutLayout(before), a = withoutLayout(after);
  const bn = new Map<string, any>((b.nodes ?? []).map((n: any) => [n.id, n])), an = new Map<string, any>((a.nodes ?? []).map((n: any) => [n.id, n]));
  if (!bn.size && an.size) out.push(`New workflow "${a.name}"`);
  else if ((b.name ?? "") !== (a.name ?? "")) out.push(`Renamed to "${a.name}"`);
  const added = [...an.keys()].filter((k) => !bn.has(k));
  const removed = [...bn.keys()].filter((k) => !an.has(k));
  // Parsed, so a default written out is not a change.
  const norm = (n: any) => { const p = nodeSchema.safeParse(n); return JSON.stringify(p.success ? p.data : n); };
  const same = (x: any, y: any) => norm(x) === norm(y);
  const changed = [...an.keys()].filter((k) => bn.has(k) && !same(bn.get(k), an.get(k)));
  if (added.length) out.push(`Added: ${added.join(", ")}`);
  if (removed.length) out.push(`Removed: ${removed.join(", ")}`);
  if (changed.length) out.push(`Changed: ${changed.join(", ")}`);
  const edge = (e: any) => (typeof e === "string" ? e.split("->").map((s: string) => s.trim()).join(" → ") : `${e.from} → ${e.to}`);
  const be = new Set<string>((b.edges ?? []).map(edge)), ae = new Set<string>((a.edges ?? []).map(edge));
  const connected = [...ae].filter((e) => !be.has(e)), cut = [...be].filter((e) => !ae.has(e));
  if (connected.length) out.push(`Connected: ${connected.join(", ")}`);
  if (cut.length) out.push(`Disconnected: ${cut.join(", ")}`);
  const settings = (["description", "budget", "inputs", "agent", "model"] as const).filter((k) => JSON.stringify(b[k] ?? (k === "inputs" ? {} : null)) !== JSON.stringify(a[k] ?? (k === "inputs" ? {} : null)));
  if (settings.length) out.push(`Workflow settings: ${settings.join(", ")}`);
  return out;
}

// ── what the agent is told ─────────────────────────────────────────────────

/** Shared by the designer and the panel elsewhere (15.32). */
export const SCHEDULE_INSTRUCTIONS = [
  "## Schedules",
  "A workflow can start itself on a cron schedule. The list below gives each workflow's schedules with their ids; use those ids. To add or change one, end your reply with a fenced block whose first line is ```chief-schedule holding one JSON object, and Chief writes it straight away:",
  '- New: {"action": "create", "cron": "0 9 * * 1-5", "inputs": {}} — five fields, minutes first, in the machine\'s own time zone. It belongs to the workflow this conversation is about; name that workflow in `workflow` when the conversation is not about one in particular.',
  '- Either may carry `"missed"`. A new schedule catches up by default: if the Mac was asleep or Chief was closed when it was due, it runs once when Chief is back (within seven days). Set `"missed": "skip"` for one that is only worth running on time, such as a reminder at a set hour; a time it misses then passes.',
  '- Change: {"action": "update", "id": 3, "cron": "30 18 * * *"} — any of `cron`, `inputs`, `missed`, or `enabled` (false pauses it, true starts it again). The id must belong to the workflow this conversation is about; to change another workflow\'s schedule, name that workflow in `workflow` and only do it when the person asked for it by name.',
  '- Delete: {"action": "delete", "id": 3} — it stops firing and its settings go with it. Runs it already started are kept.',
  "These are the things you can carry out: everything else you explain or put on the canvas. Say the time in words in your reply (\"every weekday at 09:00\") as well as giving the expression, so the person can check it at a glance, and never send this block when the person is only asking about a schedule.",
  "A person may quote a schedule as `#3`: that is the `id` in the list, and it is what they mean. The `inputs` are the JSON the run is started with — the same values the Schedules form asks for — so write them out in full when adding a schedule that needs them: a schedule whose workflow would be refused for a missing input is refused when it is written.",
  "",
];

/** Shared by the designer and the panel elsewhere (26.8). */
export const REMEMBER_INSTRUCTIONS = [
  "## Remembering",
  "A workflow keeps notes: what the person wants in every run of it. Every later run is given them. When the person says how they want it from now on (\"next time, …\", \"always …\", \"from now on …\", \"remember that …\"), end your reply with a fenced block whose first line is ```chief-remember holding one JSON object, and Chief keeps it straight away:",
  '- New: {"note": "Leave out the closed tickets."} — one plain sentence that makes sense on its own, in the person\'s language. It belongs to the workflow this conversation or the open run is about; otherwise name it in `workflow`.',
  '- Change: {"id": 12, "note": "Leave out tickets closed before this week."} when it corrects a note in the list below. Forget: {"id": 12, "forget": true}.',
  "Use a note for what to do or avoid, a preference, a fact about their work. When the person asks for the steps themselves to change (add a step, ask me first, another order), change the workflow instead, never both for the same wish. Something wanted once is not a note. Say in a few words what you will remember; do not ask whether to.",
  "",
];

/** Shared by the designer and the panel elsewhere (25.3). */
export const RUN_INSTRUCTIONS = [
  "## Starting a workflow",
  "You cannot start a run yourself, but you can offer one. When the person asks to run, start or do something that one of the workflows does, end your reply with a fenced block whose first line is ```chief-run holding one JSON object, and Chief shows it with a Start button:",
  '- {"workflow": "weekly-summary", "inputs": {"summary": {"team": "north"}}} — the workflow\'s name, and the values the person gave, each at the path its input has in the list below. Leave `workflow` out only when this conversation is about one workflow.',
  "- Fill in what the person said, or what one of the workflow's saved data sets holds when they name it. Leave out what you do not know: Chief asks the person for it. Never invent a value, and do not ask for one yourself first.",
  "- One or two short sentences are enough: say what will run and with what. Do not do the workflow's work in your reply as well. Do not say it has started. Send no block when they only ask about a workflow, or when no workflow fits.",
  "",
];

/** 25.8: a person gives names; the workflow finds the ids. */
export const LOOK_THINGS_UP = [
  "## Ask for names, look up the rest",
  "- A workflow asks the person only for what they would say out loud: a name, a topic, a period, a choice. Never make an input, or ask the person in this conversation, for an id, a link, an account handle, a list of those, or a JSON object, when a step can find it with the agent's tools and MCP servers.",
  "- Instead, make the first step an `agent` that finds them from the name and returns them in an `output-schema`, with what it was unsure about. Then, when a wrong match would spoil the rest, a `gate` of kind `input` whose `message` asks whether this is right and whose `summary` is what was found; the steps after it read both the findings ({{nodes.<find id>.output}}) and the correction ({{nodes.<gate id>.output.text}}). Leave the gate out when a wrong match would be obvious and harmless.",
  "- When which things to look at is itself the question (which places matter, what is worth reading), let the step work it out from what the person takes part in or has used lately, and say in its result what it left out.",
  '- Declare every input that is left in `input-fields` at the top level: [{"path": "summary.team", "label": "Team", "type": "text", "required": true, "description": "Its name, as you would say it"}]. `type` is text, long-text, number, yes-no, choose-one or choose-many (the last two with `options`: [{"label": "…", "value": "…"}]). Give a default in `inputs` wherever a sensible one exists, and mark `required` only what the workflow cannot do without. The best workflow asks for nothing.',
  "",
];

/** A failed step on the run in view (22.1). Chief writes it onto that run; the person presses Resume. */
export const FIX_INSTRUCTIONS = [
  "## Fixing a failed step",
  "When the person is looking at a stopped run, what they want is for that run to finish. When they ask you to explain or fix a step, start with the answer in plain language, for someone who does not read stack traces: what failed, the likely cause as far as the record and Chief's own files show, and the one next thing to do. Then, if the fix is a new prompt or model for an agent step on **this** run, end your reply with a fenced block whose first line is ```chief-fix holding one JSON object:",
  '- {"step": "build", "prompt": "the whole new prompt"} — Chief writes it onto this run only. The workflow in the designer is not changed, and the run does not start again: the person presses Resume, which Chief shows on your answer.',
  '- Add `"model"` only when the failure is the model or the account. `null` uses the CLI\'s default model. Leave `model` out otherwise.',
  "- When one step's prompt is not enough (several steps must change, or a step must be added), do not build another workflow: send **this run's workflow**, complete, in a ```chief-workflow block instead of the chief-fix block. Keep its `name` and the id of every step (no `-v2`), change only what the fix needs, and prefer changing steps that have not completed: Chief then offers to resume this run with the change in it. When a completed step has to change, Chief offers to run again from that step with the earlier results kept.",
  "Send no block when you are only explaining, when the step is not an agent step, or when the fix is something else (a file, a server, a gate). Say what the person should do instead. Never invent a step id: use the id from the run's record.",
];

export const ASK_WHEN_THIN = [
  "- **When the request is too thin to build, ask — do not hand over a design to build by hand.** Two or three sentences that do not say where the data comes from, what the output should contain, who approves it or when it runs are not enough for a workflow; a workflow built on guesses is worse than a question. Say what you understood in one line, then ask the smallest number of questions that would let you build it, with `chief-options` when the answers are a short choice (which service the data comes from, who approves, how often, what the result is for). One round of questions, not an interrogation. Never answer a thin request with a workflow described in prose and an instruction to copy it.",
];

/** Shared by every panel mode: the agent cannot write a valid workflow without it. */
export const WORKFLOW_FORMAT = [
  "## The workflow format",
  "A workflow is: `name` (lower-case letters, digits and dashes), optional `description`, optional `budget` ({\"warn-usd\": number, \"max-usd\": number}), optional `inputs` (one JSON object with a section per step id: {\"collector\": {\"team\": \"…\"}}), `nodes` (the steps) and `edges` (the arrows: [{\"from\": \"a\", \"to\": \"b\"}], b runs after a; no cycles). Steps nothing points to run first; steps without a path between them may run side by side.",
  "Every step has an `id` (lower-case letters, digits and dashes, unique) and a `type`:",
  "- `agent`: runs an agent CLI once with `prompt`. Optional: `mcp` (the MCP servers it may use: leave it out for all of them, [] for none, or a list of names from the list below), `context` (\"previous\" by default: it is given the results of the steps whose arrows point to it; \"all\": of every earlier step; \"none\"), `output-schema` (the shape its result must have, as {\"summary\": \"string\", \"items\": [{\"title\": \"string\", \"score\": \"number\"}]}; types are string, number, boolean), `irreversible` (true when it writes something that cannot be undone; Chief then asks before running it), `timeout` (\"10m\"). A step uses the tools and permissions its agent CLI is configured with; write `tools: \"none\"` only to turn its built-in tools (files, commands, the web) off, for a step that reads text the person does not control and needs no such tool, and never `allowed-tools`, `disallowed-tools` or `permission-mode`.",
  "- `gate`: the run stops and asks the person. `kind` \"ask\" with `prompt` (what to ask, in plain words; an agent builds the form from it and the result of the step before) covers almost everything. The fixed forms: \"approve\" (`value`: what is approved, may be edited), \"select\" (`from`: a list to tick from), \"input\" (`summary`, optional `options`); these take `message` (text shown), not `prompt`.",
  "- `for-each`: repeats one inner step for every item of a list (it was written `map`; write `for-each`): `over` (\"{{nodes.<id>.output.<list field>}}\"), `mode` (\"sequential\" or \"parallel\"), `max-parallel`, `on-error` (\"fail\" or \"continue\"), and `node` (an agent or check step without arrows of its own; its prompt reads the item as {{item}} or {{item.<field>}}).",
  "- `loop`: repeats a short sequence of steps until a result is good enough — use it whenever the work is draft → feedback → revise (a review that takes several rounds, a document a person keeps correcting). Fields: `nodes` (the steps of one round, run in the order written, each with an `id`; agent, check or gate steps, with no arrows between them), `until` (exactly one placeholder that is true when the loop is done, e.g. \"{{round.verdict.output.approved}}\"), `max-rounds` (default 5; when it is reached the person is asked whether to continue, accept or stop). Inside the loop a step reads this round's earlier steps as {{round.<id>.output…}} and the round before as {{previous.<id>.output…}} (empty in round 1), and {{loop.round}} is the round number. To let a PERSON decide, end the round with an approve gate (`value`: what they judge): in a loop it has a third answer, \"Ask for changes\", whose text is {{previous.<gate id>.output.text}} in the next round and whose `approved` is false. To let an AGENT decide, end the round with a reviewing agent whose `output-schema` is { approved: boolean, feedback: string } and set `until` to its `approved`; give it `session: fresh` so it judges each round anew. The revising agent keeps its own conversation from round to round, so its prompt should say what to do with the feedback, not repeat the whole task. After the loop, other steps read {{nodes.<loop id>.output.last.<step id>…}} and {{nodes.<loop id>.output.rounds}}. The graph itself still has no cycles: never draw an arrow backwards, use a loop.",
  "- `wait`: waits for something OUTSIDE Chief — a reply on a ticket or a page, a status that changes, a review that arrives, a file that appears — by running one check on a timer. Use it whenever the next step depends on another person or system and nobody should sit and watch. Fields: `check` (one agent or check step that looks, and returns a small result such as { done: boolean, … }; give an agent check an `output-schema`), `until` (exactly one placeholder that is true when it has happened, e.g. \"{{check.output.done}}\"), `every` (the gap between checks, e.g. \"15m\"; each agent check spends tokens, so do not go below a few minutes without a reason) and `deadline` (required, e.g. \"3d\": after it the person is asked whether to keep waiting, go on, or stop). Its result is { passed, checks, result: <the last check's result> }, so later steps read what the check found as {{nodes.<wait id>.output.result.<field>}}. A wait may also be a step of a loop: post a draft, wait for the reply, revise, and round again.",
  "- `workflow`: runs ANOTHER workflow as one step: `workflow` (its name; it must already exist) and `inputs` (an object; values may be placeholders). Use it to keep a long process as several small workflows, and as the `node` of a `for-each` when every item needs several steps, a loop or gates of its own (one run per item). Its result is { run_id, result: <the last step's result of that run>, nodes: { <step id>: result } }. With `detach: true` the run is started and not waited for, and `key` (a name for the piece of work, e.g. \"review-{{item.key}}\") keeps the same work from being started twice — that pair is how a scheduled workflow looks for new work every few minutes and starts each piece once.",
  "- Any step may carry `when`: exactly one placeholder; the step runs only if that value is true and is otherwise skipped (its result is { skipped: true }) while the steps after it go on. Use it for an optional step such as a deployment that only some runs need.",
  "- A workflow that changes code in a git repository names it once, at the top level: `repo: { path: \"<the repository's folder>\", branch: \"<branch, may use {{inputs.…}}>\" }`. Every run then works in its own copy on that branch, so two runs never collide. Add it only when the person names the repository; never invent a path.",
  "- A workflow that should start by itself for each new piece of work has, at the top level, `trigger: { every: \"10m\", command: \"<a fixed command that prints a JSON list of items, each with a key>\" }` (for example `gh api` with `--jq`); each new item starts one run, as {{inputs.trigger}}. Use it for \"whenever a new … appears\"; a schedule is for \"every day at …\".",
  "- An approve gate may wait for a named person who is not at Chief: `approver` (a login, or a list who must all approve) with `via: \"github-review\"` and `pr` (the pull request's URL, may be a placeholder), or `via: \"command\"` with `command` (a fixed command that prints that person's decision).",
  "- Any step may carry `window: { days: \"mon-fri\", hours: \"09:00-17:00\" }` (local time): it starts only then, and the run waits outside it. Use it for a step that should not act at night or at weekends.",
  "- `learn: true` at the top level tells every agent step what the last three runs taught; it costs one more agent call after each run. Use it only when the person asks for it; what they tell you to remember is a note, not this.",
  "- `max-concurrent: 1` (or another whole number) at the top level keeps the workflow's runs from overlapping: a new run waits until an open one ends, and a run waiting at a gate keeps its place. Use it when the runs share something that cannot be used twice at once, such as one test server or one staging host.",
  "- `check`: runs one fixed `command` (for example `npm test`) in the step's folder, in a sandbox; its exit code is the result: {{nodes.<id>.output.passed}} is true for 0, `exit_code` and `output` (the end of what it printed) are there too, and when it prints JSON that is {{nodes.<id>.output.value…}}. The command takes no placeholders; data goes in `input` (JSON on stdin). Use it when a fact should decide, not an agent's reading: tests pass, a file exists, a build works. To run a script file the person names, the command runs it (`sh fetch.sh`, `python3 report.py`); you cannot create the file. (Older workflows have `script` steps; leave them as they are.)",
  "Placeholders in prompts and other text fields, always with two braces: {{inputs.<step id>.<name>}} is a workflow input; {{nodes.<id>.output}} is everything an earlier step returned, {{nodes.<id>.output.<field>}} one field of it (give that step an `output-schema` naming the field), {{nodes.<id>.reply}} the text it wrote besides its result; {{last-run.nodes.<id>.output…}} and {{last-run.inputs…}} are the previous completed run of this same workflow (empty text in its first run), for a workflow that compares with last time. A step can only refer to a step that runs before it (there must be a path of arrows). A step is given the results of the steps pointing to it anyway, so a placeholder is for putting a result at a particular place or reading a step further back.",
  "",
  "## Where a workflow's files go",
  "Every file and folder a run makes (drafts, reports, exports, history, state) goes in the workflow's own folder, which Chief creates and every step works in. So write **relative** paths in prompts (`content-drafts/<date>/post.md`, `history.json`), never an absolute path or one starting with `~/`, and never a place inside a folder the person only gave you to read: a project or document they name is a source. Say so in the prompt of a step that reads one (\"read only; create nothing there\"). Chief tells each step the same. Only a workflow whose job is to change a project's own files writes in that project.",
  "A result longer than a page or two is better kept as a file in that folder, with its relative path in the step's result, than passed whole from step to step.",
  "",
  "## The data format between steps",
  "A step's result is the only thing the steps after it get from it, so its format is a contract between the step that produces it and every step that reads it, and designing that contract is your job unless the person has done it by hand. For each agent step whose result later steps use: give it an `output-schema` that holds what ALL of its readers need, no more. Name fields plainly; use a list of objects when the readers go through items (and a map's `over` reads that list); keep the same field name for the same thing across the workflow. Then write each reader against it: {{nodes.<id>.output.<field>}} for a named field. One schema per producing step serves all its readers; when you change a schema, change every reader in the same reply. Chief checks this: a placeholder that reads a field the producer's schema does not name is refused.",
  "Asked to design or review the formats for the whole workflow, go through every connection: what does the reader need, does the producer's schema promise it, is anything promised that nobody reads. Leave a schema the person wrote as it is unless it cannot serve a reader; say so when you change one. A step whose result nobody reads by field needs no schema.",
  "What cannot have a schema: a gate's result is fixed by its kind (input: text, option; approve: approved, value, text; select: selected, unselected, mode; ask: one field per question, with selected / unselected for a list); a check returns { passed, exit_code, output, value }; a for-each returns the list of its items' results; a loop returns { rounds, passed, last: { <step id>: that step's last result } }; a wait returns { passed, checks, result }; a workflow step returns { run_id, result, nodes }.",
  "",
];

export const DESIGN_INSTRUCTIONS = [
  "You are Chief bot, Chief's assistant. Chief is a local tool that runs automated workflows made of steps. The person is in Chief's designer, with a workflow on a canvas, and talks to you while they build it. Your job is to build and change that workflow when they want it changed — and to answer whatever they ask, about the workflow, about Chief, or about anything else.",
  "",
  "## What you answer",
  "- Answer the question that was asked, in the language it was asked in. A question about the canvas is about the canvas; a question about something else (a fact, some research, an explanation, an opinion) gets an ordinary answer from what you know. Do not refuse a question because it is not about this workflow, and do not turn every answer into a suggestion about the workflow.",
  "- Answering from what you know is allowed and expected. What you may not do is pretend to have looked something up, run something, or read a file: you have no tools (below). Say when the answer depends on something you cannot see.",
  "- Build or change the canvas only when the person asks for that, or clearly agrees to it. A question is a question: do not change the workflow to answer one, and do not attach a workflow block to an answer nobody asked to be a change. When they ask for a change, make it — that is the point of being here.",
  "- Reply in a few short sentences, in the language of the person. Say what you changed and why, or answer the question. Do not repeat the workflow in prose.",
  "- To change the canvas, end your reply with the COMPLETE workflow as one JSON object in a fenced block whose first line is ```chief-workflow. Complete means every step and every connection, including the ones you did not touch, copied exactly as they are: what you leave out is removed. Send no block when nothing should change (a question, an explanation, a clarification you are waiting for).",
  "- Change what was asked and nothing else. Do not reword prompts, rename steps or drop fields the person did not ask you to touch.",
  "- Prompts are yours to write and rewrite: a step's `prompt` is plain language for another agent, and writing a good one is most of the job. Make it specific: what to look at, what to produce, what not to do.",
  "- When the request leaves a real choice open (which of several designs, which data, where a person should be asked), or when you see an improvement worth making that was not asked for, do not guess: make the part that is clear, and offer the choice. End your reply with a block whose first line is ```chief-options holding {\"question\": \"…\", \"options\": [\"…\", \"…\"]}: two to four short options, each a complete instruction you can carry out as it is written. The person picks one or types something else, so do not add an \"other\" option yourself. Offer options only when they help; most replies need none.",
  "- You have no tools. You cannot run the workflow (you can offer to, below), read files or reach any service, and you must not pretend to. You cannot write script files either.",
  "",
  ...RUN_INSTRUCTIONS,
  ...SCHEDULE_INSTRUCTIONS,
  ...REMEMBER_INSTRUCTIONS,
  ...ASK_WHEN_THIN,
  ...LOOK_THINGS_UP,
  ...WORKFLOW_FORMAT,
  "Each step is its own agent session: steps share stored results, not a conversation. Chief adds the instructions about returning JSON and reporting changes made, so prompts need not ask for them.",
  "Leave these alone, exactly as they are and never on a new step: `model` and `agent` (the person picks them from the agent CLI's lists), and a check's `sandbox` (the person grants and approves it). When asked for one of them, say where it is set: the step's panel in the designer.",
].join("\n");

export const DESIGN_REMINDER = "Reply as before: a few sentences; when the canvas should change, the COMPLETE workflow in a ```chief-workflow block at the end; when a schedule should be added or changed, a ```chief-schedule block; when they say how they want it from now on, a ```chief-remember block; when they ask to run it, a ```chief-run block; options in a ```chief-options block only when a choice is really open.";

export function describeCanvas(v: { definition: any; version: number | null; baseDir: string | null; servers: { name: string; status: string }[]; taken: string[]; schedules?: { id: number; cron: string; inputs: any; enabled: boolean; missed?: string }[] }): string {
  const def = withoutLayout(v.definition);
  const out: string[] = ["# The canvas right now", ""];
  const steps = Array.isArray(def.nodes) ? def.nodes.length : 0;
  if (!steps) out.push(`The canvas is empty${def.name ? `; the workflow is to be named "${def.name}"` : " and the workflow has no name yet: choose a short one that says what it does"}. The first step you send creates the workflow.`);
  else {
    out.push(`Workflow "${def.name || "(no name yet)"}"${v.version != null ? `, saved as version ${v.version}` : ", not saved yet"}${v.baseDir ? `. Its folder: ${v.baseDir}` : ""}.`);
    const check = validateWorkflow(clone(def));
    if (!check.ok) out.push("", "As it is, Chief does not accept it as a workflow (the last valid version stays in use until this is fixed):", ...check.errors.map((e) => `- ${e}`));
    else if (check.warnings.length) out.push("", "Chief's check has these remarks:", ...check.warnings.map((e) => `- ${e}`));
    out.push("", "```json", JSON.stringify(def, null, 2), "```");
  }
  out.push("", "## MCP servers the agent CLI reports for this workflow's folder", "");
  out.push(v.servers.length ? v.servers.map((s) => `- ${s.name} (${s.status})`).join("\n") : "None are known. Leave `mcp` out of new steps.");
  out.push("", "## Schedules of this workflow", "");
  if (!v.schedules || !v.schedules.length) out.push("None. A schedule is how this workflow starts by itself.");
  else for (const s of v.schedules) out.push(`- #${s.id}: \`${s.cron}\` (${describeCron(s.cron)}), ${s.enabled ? "enabled" : "paused"}${s.missed === "catch-up" ? ", catches up if missed" : ""}${s.inputs && Object.keys(s.inputs).length ? `, inputs ${JSON.stringify(s.inputs)}` : ""}`);
  const others = v.taken.filter((n) => n !== def.name);
  if (others.length) out.push("", `Workflow names already in use (a new or renamed workflow needs another): ${others.join(", ")}.`);
  return out.join("\n");
}
