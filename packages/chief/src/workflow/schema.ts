import { z } from "zod";

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "ids are lower-case kebab-case");

const sandbox = z
  .object({
    network: z.boolean().default(false),
    write: z.array(z.string()).default([]),
    env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
  })
  .strict();

const duration = z.union([z.number().positive(), z.string().regex(/^\d+(ms|s|m|h|d)$/, "a duration is a number and a unit: 30s, 15m, 2h, 3d")]);

const compensate = z
  .object({
    prompt: z.string().optional(),
    run: z.string().optional(),
    interpreter: z.string().optional(),
    mcp: z.array(z.string()).optional(),
    model: z.string().optional(),
    sandbox: sandbox.optional(),
    timeout: duration.optional(),
  })
  .strict()
  .refine((c) => !!c.prompt !== !!c.run, "compensate needs exactly one of `prompt` or `run`");

/**
 * `when`: the step runs only if this value is true; otherwise it is skipped, and the steps after it go on (17.5). One
 * placeholder, like a loop's `until`, for the same reason: chief has no expression language.
 */
const when = z.string().min(1).optional();

const common = {
  id,
  label: z.string().optional(),
  when,
  cwd: z.string().optional(),
  timeout: duration.optional(),
  /** The node performs writes that cannot be undone; chief asks before running it. */
  irreversible: z.boolean().optional(),
  /** Set to false to skip the confirmation gate of an irreversible node. */
  confirm: z.boolean().optional(),
  compensate: compensate.optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
};

const agentFields = {
  type: z.literal("agent"),
  prompt: z.string().min(1),
  /**
   * Which MCP servers the node may use. Omitted: all the agent CLI is connected to (the agent
   * decides). A list: only those. An empty list: none.
   */
  mcp: z.array(z.string()).optional(),
  agent: z.string().optional(),
  model: z.string().optional(),
  "output-schema": z.any().optional(),
  /**
   * What the step is told about earlier steps without the prompt asking for it: the results of
   * the steps directly before it (`previous`, the default), of every earlier step (`all`), or
   * nothing (`none`). A result the prompt already refers to is never added twice.
   */
  context: z.enum(["previous", "all", "none"]).optional(),
  /** Built-in tool set: none (default), read-only, default, or an explicit list. */
  tools: z.union([z.enum(["none", "read-only", "default"]), z.array(z.string())]).optional(),
  "allowed-tools": z.array(z.string()).optional(),
  "disallowed-tools": z.array(z.string()).optional(),
  "permission-mode": z.string().optional(),
};

const scriptFields = {
  type: z.literal("script"),
  run: z.string().min(1),
  interpreter: z.string().optional(),
  args: z.array(z.string()).optional(),
  input: z.any().optional(),
  sandbox: sandbox.optional(),
};

const agentNode = z.object({ ...common, ...agentFields }).strict();
const scriptNode = z.object({ ...common, ...scriptFields }).strict();

const gateNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("gate"),
    kind: z.enum(["ask", "select", "approve", "input"]),
    /** Text shown to the user above the form. Not an instruction (use `prompt` on an `ask` gate for that). */
    message: z.string().optional(),
    /** ask: what the human should be asked, in plain words. An agent turns it into a form when the run reaches the gate. */
    prompt: z.string().optional(),
    /** ask: the model and agent CLI that work out the form. */
    model: z.string().optional(),
    agent: z.string().optional(),
    /** select: the list to choose from. */
    from: z.any().optional(),
    modes: z.array(z.enum(["all", "by-priority", "one-by-one"])).optional(),
    /** approve: the value being approved (may be edited before approval). */
    value: z.any().optional(),
    /** input: context shown above the text box. */
    summary: z.any().optional(),
    options: z.array(z.string()).optional(),
  })
  .strict();

/**
 * Run another workflow as one step (17.2). The step's result is that run's result, so a long process is written as a
 * few small workflows instead of one large one — and a `for-each` over this step gives every item a run of its own,
 * with as many steps, loops and gates as that workflow has.
 *
 * `key` names the piece of work ("review-PROJ-12"): a run already started under that name is not started again.
 * `detach: true` starts the run and moves on without waiting for it.
 */
const workflowNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("workflow"),
    workflow: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "`workflow` is the name of the workflow to run"),
    inputs: z.record(z.any()).optional(),
    key: z.string().min(1).optional(),
    detach: z.boolean().optional(),
  })
  .strict();

const innerNode = z.discriminatedUnion("type", [
  agentNode.extend({ id: id.optional() }),
  scriptNode.extend({ id: id.optional() }),
  workflowNode.extend({ id: id.optional() }),
]);

/**
 * Wait for something outside chief (17.1): run `check` every so often until `until` is true. Between checks the run
 * holds no process — it is parked like a run at a gate, and `chief serve` wakes it when the next check is due. After
 * `deadline` it stops checking and asks the person what to do. `until` reads the check as `{{check.output.<field>}}`.
 */
const waitNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("wait"),
    check: z.discriminatedUnion("type", [agentNode.extend({ id: id.optional() }), scriptNode.extend({ id: id.optional() })]),
    until: z.string().min(1, "a wait needs `until`: the value that says the waiting is over"),
    every: duration.default("15m"),
    deadline: duration,
  })
  .strict();

const mapNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("for-each"),
    over: z.any(),
    mode: z.string().default("sequential"),
    "max-parallel": z.number().int().positive().default(3),
    "on-error": z.enum(["fail", "continue"]).default("fail"),
    node: innerNode,
  })
  .strict();

/**
 * A step inside a `loop`. An agent step there may say whether each round continues its own conversation
 * (`session: continue`, the default: round 2 resumes round 1's session, so the reviser keeps what it already
 * read) or starts clean (`session: fresh`: a reviewer that should judge each round without its earlier opinion).
 */
const loopStep = z.discriminatedUnion("type", [
  agentNode.extend({ session: z.enum(["continue", "fresh"]).optional() }),
  scriptNode,
  gateNode,
  waitNode,
  workflowNode,
]);

/**
 * Repeat a short sequence of steps until a result is good enough (task 16.6). A container, like `for-each`,
 * so the graph itself stays acyclic: the steps in `nodes` run in the order written, then `until` is read.
 * `until` is a lookup, not an expression — one `{{round.<step>.output.<field>}}` whose value is true when
 * the loop is done — because chief has no expression language and should not grow one for this.
 */
const loopNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("loop"),
    nodes: z.array(loopStep).min(1, "a loop needs at least one step"),
    until: z.string().min(1, "a loop needs `until`: the value that says it is done"),
    "max-rounds": z.number().int().positive().max(50).default(5),
  })
  .strict();

export const nodeSchema = z.discriminatedUnion("type", [agentNode, scriptNode, gateNode, mapNode, loopNode, waitNode, workflowNode]);

/**
 * A run input, described so that a screen can ask for it in words (task 15.119). `path` is the
 * `{{inputs.<path>}}` dotted path; `type` is the ask gate's vocabulary, plus `number`, so chief keeps
 * one form language (`checkForm` / `AskGate`). Deliberately **no `default`**: the default is
 * `inputs[path]`, and one value with two sources is how they drift apart.
 */
const inputField = z
  .object({
    path: z.string().regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/, "a path is one or more segments of letters, digits, dashes and underscores, separated by dots"),
    label: z.string().min(1, "a field needs a label: what the person is asked"),
    type: z.enum(["text", "long-text", "number", "choose-one", "choose-many", "yes-no"]),
    required: z.boolean().default(false),
    description: z.string().optional(),
    options: z.array(z.object({ label: z.string().min(1), detail: z.string().optional(), value: z.any() }).strict()).optional(),
  })
  .strict();

export type InputField = z.infer<typeof inputField>;


const edge = z.union([
  z.string().regex(/^\s*[a-z0-9-]+\s*->\s*[a-z0-9-]+\s*$/, 'edges look like "a -> b"'),
  z.object({ from: id, to: id }).strict(),
]);

export const workflowSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "workflow names are lower-case kebab-case"),
    description: z.string().optional(),
    agent: z.string().optional(),
    /** `false`: no takeaway is written when a run of this workflow finishes (it can still be asked for on the run's page). */
    takeaway: z.boolean().optional(),
    /**
     * The repository this workflow works on (17.4). Every run gets its own copy of it — a git worktree on its own
     * branch — so two runs never write over each other, and the steps' folder is that copy.
     */
    repo: z
      .object({
        path: z.string().min(1).refine((p) => !p.includes("{{"), "`repo.path` is a folder, written out; it cannot be a placeholder"),
        /** The branch the run works on; made from `base` when it does not exist. Default `chief/run-<number>`. */
        branch: z.string().min(1).optional(),
        base: z.string().min(1).optional(),
        /** `true`: the copy is left in place when the run ends. */
        keep: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Keep only this many finished runs of the workflow; older ones are deleted when a run completes (17.6). */
    "keep-runs": z.number().int().positive().optional(),
    budget: z.object({ "warn-usd": z.number().positive().optional(), "max-usd": z.number().positive().optional() }).strict().optional(),
    inputs: z.record(z.any()).default({}),
    "input-fields": z.array(inputField).optional(),
    nodes: z.array(nodeSchema).min(1),
    edges: z.array(edge).default([]),
  })
  .strict();

export type AgentNode = z.infer<typeof agentNode>;
export type ScriptNode = z.infer<typeof scriptNode>;
export type GateNode = z.infer<typeof gateNode>;
export type MapNode = z.infer<typeof mapNode>;
export type LoopNode = z.infer<typeof loopNode>;
export type WaitNode = z.infer<typeof waitNode>;
export type CallNode = z.infer<typeof workflowNode>;
export type InnerNode = z.infer<typeof innerNode>;
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type Compensate = z.infer<typeof compensate>;
export type SandboxSpec = z.infer<typeof sandbox>;
export interface Workflow extends Omit<z.infer<typeof workflowSchema>, "edges"> {
  edges: { from: string; to: string }[];
}

export function parseDuration(d: string | number | undefined, fallbackMs: number): number {
  if (d == null) return fallbackMs;
  if (typeof d === "number") return d * 1000;
  const m = d.match(/^(\d+)(ms|s|m|h|d)$/)!;
  return Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "ms" | "s" | "m" | "h" | "d"];
}

// ── output-schema shorthand ───────────────────────────────────────────────
// `{ summary: string, items: [{ title, kind }] }`: a type name, null/"any" for anything,
// an object of fields, or a one-element array describing the element.

const TYPE_NAMES = ["string", "number", "boolean", "object", "array", "any"];

export function checkShorthand(schema: unknown, path = "output-schema"): string[] {
  if (schema == null) return [];
  if (typeof schema === "string") return TYPE_NAMES.includes(schema) ? [] : [`${path}: unknown type "${schema}"`];
  if (Array.isArray(schema)) return schema.length <= 1 ? checkShorthand(schema[0], `${path}[]`) : [`${path}: an array schema has exactly one element`];
  if (typeof schema === "object") return Object.entries(schema).flatMap(([k, v]) => checkShorthand(v, `${path}.${k}`));
  return [`${path}: unsupported schema value`];
}

/** Validate a value against the shorthand. Returns a list of problems (empty when valid). */
export function validateShorthand(schema: unknown, value: unknown, path = "$"): string[] {
  if (schema == null || schema === "any") return [];
  if (typeof schema === "string") {
    const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
    return actual === schema ? [] : [`${path}: expected ${schema}, got ${actual}`];
  }
  if (Array.isArray(schema)) {
    if (!Array.isArray(value)) return [`${path}: expected array`];
    return value.flatMap((v, i) => validateShorthand(schema[0], v, `${path}[${i}]`));
  }
  if (typeof schema === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path}: expected object`];
    return Object.entries(schema as object).flatMap(([k, s]) =>
      k in (value as any) ? validateShorthand(s, (value as any)[k], `${path}.${k}`) : [`${path}.${k}: missing`],
    );
  }
  return [];
}

export function describeShorthand(schema: unknown): string {
  return schema == null ? "any JSON object" : JSON.stringify(schema);
}
