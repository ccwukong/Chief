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

/** One placeholder (no expression language); the step is skipped unless it is true, and later steps go on (17.5). */
const when = z.string().min(1).optional();

const common = {
  id,
  label: z.string().optional(),
  when,
  cwd: z.string().optional(),
  timeout: duration.optional(),
  /** chief asks before running the node unless `confirm: false`. */
  irreversible: z.boolean().optional(),
  confirm: z.boolean().optional(),
  /** 20.3: run only within these days and hours (local time); outside them the run parks until they come. */
  window: z.object({ days: z.string().optional(), hours: z.string().optional() }).strict().optional(),
  compensate: compensate.optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
};

const agentFields = {
  type: z.literal("agent"),
  prompt: z.string().min(1),
  /** Omitted: every server the agent CLI is connected to. A list: only those. Empty: none. */
  mcp: z.array(z.string()).optional(),
  agent: z.string().optional(),
  model: z.string().optional(),
  "output-schema": z.any().optional(),
  /** Earlier results added to the prompt unasked (default `previous`); one the prompt already refers to is not added twice. */
  context: z.enum(["previous", "all", "none"]).optional(),
  /**
   * `none` turns the step's built-in tools off (18.12). Any other value does nothing since 18.11 (the agent CLI's own tools
   * and permissions apply) and is still read so an older file loads, with a warning.
   */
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

/**
 * 19.3: a command whose exit code is the result, run in the script sandbox like a script. The command is fixed text:
 * data reaches it on stdin (`input`, as for a script), never on the command line.
 */
const checkFields = {
  type: z.literal("check"),
  command: z.string().min(1).refine((c) => !c.includes("{{"), "`command` is fixed text; a check is given data on stdin (`input`), never in the command line"),
  input: z.any().optional(),
  sandbox: sandbox.optional(),
};

const agentNode = z.object({ ...common, ...agentFields }).strict();
const scriptNode = z.object({ ...common, ...scriptFields }).strict();
const checkNode = z.object({ ...common, ...checkFields }).strict();

const gateNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("gate"),
    kind: z.enum(["ask", "select", "approve", "input"]),
    /** Shown above the form; not an instruction (that is an ask gate's `prompt`). */
    message: z.string().optional(),
    /** ask: an agent turns this into a form when the run reaches the gate. */
    prompt: z.string().optional(),
    /** ask: used to work out the form. */
    model: z.string().optional(),
    agent: z.string().optional(),
    /** select only. */
    from: z.any().optional(),
    modes: z.array(z.enum(["all", "by-priority", "one-by-one"])).optional(),
    /** approve: may be edited before approval. */
    value: z.any().optional(),
    /** 20.2, approve only: who must approve, and where their answer is checked. */
    approver: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    via: z.enum(["github-review", "command"]).optional(),
    pr: z.string().optional(),
    command: z.string().min(1).refine((c) => !c.includes("{{"), "an approver `command` is fixed text; it is given the gate on stdin").optional(),
    sandbox: sandbox.optional(),
    every: duration.optional(),
    /** input only. */
    summary: z.any().optional(),
    options: z.array(z.string()).optional(),
  })
  .strict();

/**
 * Run another workflow as one step (17.2); its result is that run's result. With `detach: true` it does not wait, and
 * `key` stops a run already started under that name from being started again.
 */
const workflowNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("workflow"),
    /** A workflow's name, or one placeholder that gives it when the step runs (19.2). */
    workflow: z.string().refine((w) => /^[a-z0-9][a-z0-9-]*$/.test(w) || /^\s*\{\{[^{}]+\}\}\s*$/.test(w), "`workflow` is the name of the workflow to run, or one placeholder that gives it, such as {{item.workflow}}"),
    inputs: z.record(z.string(), z.any()).optional(),
    key: z.string().min(1).optional(),
    detach: z.boolean().optional(),
  })
  .strict();

const innerNode = z.discriminatedUnion("type", [
  agentNode.extend({ id: id.optional() }),
  scriptNode.extend({ id: id.optional() }),
  checkNode.extend({ id: id.optional() }),
  workflowNode.extend({ id: id.optional() }),
]);

/** Run `check` every `every` until `until` is true (17.1); parked between checks, no process held. Asks the person after `deadline`. */
const waitNode = z
  .object({
    id,
    label: z.string().optional(),
    position: common.position,
    when,
    type: z.literal("wait"),
    check: z.discriminatedUnion("type", [agentNode.extend({ id: id.optional() }), scriptNode.extend({ id: id.optional() }), checkNode.extend({ id: id.optional() })]),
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
    /** Optional to the schema only: a for-each still being drawn has none yet, and is kept. */
    over: z.any().optional(),
    mode: z.string().default("sequential"),
    "max-parallel": z.number().int().positive().default(3),
    "on-error": z.enum(["fail", "continue"]).default("fail"),
    node: innerNode,
  })
  .strict();

/** `session`: `continue` (default) resumes the agent's previous-round session; `fresh` starts clean each round. */
const loopStep = z.discriminatedUnion("type", [
  agentNode.extend({ session: z.enum(["continue", "fresh"]).optional() }),
  scriptNode,
  checkNode,
  gateNode,
  waitNode,
  workflowNode,
]);

/** A container (16.6), so the graph stays acyclic: `nodes` run in order, then `until` (one lookup, not an expression) is read. */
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

export const nodeSchema = z.discriminatedUnion("type", [agentNode, scriptNode, checkNode, gateNode, mapNode, loopNode, waitNode, workflowNode]);

/** A declared run input (15.119). Deliberately no `default`: the default is `inputs[path]`, one source only. */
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



const edge = z.union([
  z.string().regex(/^\s*[a-z0-9-]+\s*->\s*[a-z0-9-]+\s*$/, 'edges look like "a -> b"'),
  z.object({ from: id, to: id }).strict(),
]);

export const workflowSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "workflow names are lower-case kebab-case"),
    description: z.string().optional(),
    agent: z.string().optional(),
    /** 26.6: the model its steps run on, one of `agent`'s. */
    model: z.string().optional(),
    /** `false`: no takeaway is written automatically when a run finishes. */
    takeaway: z.boolean().optional(),
    /** 20.8, 24.1: agent steps are given the workflow's standing knowledge, or the last three takeaways when there is none yet. */
    learn: z.boolean().optional(),
    /** 21.2: at most this many of its runs open at once; a run waiting at a gate, a wait or a window keeps its slot. */
    "max-concurrent": z.number().int().positive().optional(),
    /** Each run works in its own git worktree of this repository, on its own branch (17.4). */
    /** 20.1: start a run for each new item a command lists, on an interval, under `chief serve`. */
    trigger: z
      .object({
        every: duration.default("5m"),
        command: z.string().min(1).refine((c) => !c.includes("{{"), "the trigger's `command` is fixed text"),
        sandbox: sandbox.optional(),
      })
      .strict()
      .optional(),
    repo: z
      .object({
        /** A folder, or one placeholder over the run's inputs (19.1), rendered when the run starts. */
        path: z.string().min(1),
        /** Made from `base` when it does not exist. Default `chief/run-<number>`. */
        branch: z.string().min(1).optional(),
        base: z.string().min(1).optional(),
        /** `true`: the worktree is left in place when the run ends. */
        keep: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Older finished runs are deleted when a run completes (17.6). */
    "keep-runs": z.number().int().positive().optional(),
    budget: z.object({ "warn-usd": z.number().positive().optional(), "max-usd": z.number().positive().optional() }).strict().optional(),
    inputs: z.record(z.string(), z.any()).default({}),
    "input-fields": z.array(inputField).optional(),
    nodes: z.array(nodeSchema).min(1),
    edges: z.array(edge).default([]),
  })
  .strict();

export type GateNode = z.infer<typeof gateNode>;
export type MapNode = z.infer<typeof mapNode>;
export type LoopNode = z.infer<typeof loopNode>;
export type WaitNode = z.infer<typeof waitNode>;
export type CallNode = z.infer<typeof workflowNode>;
export type WorkflowNode = z.infer<typeof nodeSchema>;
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

// output-schema shorthand: a type name, null/"any" for anything, an object of fields, or a one-element array.

const TYPE_NAMES = ["string", "number", "boolean", "object", "array", "any"];

export function checkShorthand(schema: unknown, path = "output-schema"): string[] {
  if (schema == null) return [];
  if (typeof schema === "string") return TYPE_NAMES.includes(schema) ? [] : [`${path}: unknown type "${schema}"`];
  if (Array.isArray(schema)) return schema.length <= 1 ? checkShorthand(schema[0], `${path}[]`) : [`${path}: an array schema has exactly one element`];
  if (typeof schema === "object") return Object.entries(schema).flatMap(([k, v]) => checkShorthand(v, `${path}.${k}`));
  return [`${path}: unsupported schema value`];
}

/** Problems found; empty when valid. */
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
