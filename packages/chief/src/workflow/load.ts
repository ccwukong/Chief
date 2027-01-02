import YAML from "yaml";
import { checkWindow } from "../util/window.ts";
import { collectRefs, lookup, TemplateError, type TemplateRef } from "./template.ts";
import { checkShorthand, workflowSchema, type Workflow, type WorkflowNode } from "./schema.ts";

export interface ValidationResult { ok: boolean; errors: string[]; warnings: string[]; workflow?: Workflow }

/** YAML or JSON. */
export function parseText(text: string): unknown {
  return YAML.parse(text);
}

export function toYaml(wf: Workflow): string {
  const out: any = { ...wf, edges: wf.edges.map((e) => `${e.from} -> ${e.to}`) };
  if (!Object.keys(out.inputs ?? {}).length) delete out.inputs;
  return YAML.stringify(out, { lineWidth: 0 });
}

/** Throws when the graph has a cycle. */
export function topoOrder(wf: Workflow): string[] {
  const indeg = new Map(wf.nodes.map((n) => [n.id, 0]));
  for (const e of wf.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const order: string[] = [];
  const queue = wf.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const e of wf.edges.filter((x) => x.from === cur)) {
      indeg.set(e.to, indeg.get(e.to)! - 1);
      if (indeg.get(e.to) === 0) queue.push(e.to);
    }
  }
  if (order.length !== wf.nodes.length) throw new Error("workflow has a cycle");
  return order;
}

export const predecessors = (wf: Workflow, nodeId: string) => wf.edges.filter((e) => e.to === nodeId).map((e) => e.from);

export function ancestors(wf: Workflow, nodeId: string): Set<string> {
  const seen = new Set<string>();
  const stack = predecessors(wf, nodeId);
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...predecessors(wf, cur));
  }
  return seen;
}

/** A loop step may read this round's earlier steps (`before`) and any step of the round before. */
interface LoopRefs { ids: string[]; before: string[] }

function checkRefs(refs: TemplateRef[], where: string, wf: Workflow, nodeId: string, allowed: { item?: boolean; output?: boolean; loop?: LoopRefs; check?: boolean }, errors: string[]) {
  const anc = ancestors(wf, nodeId);
  for (const r of refs) {
    const [root, second, third] = r.path;
    if (root === "inputs") continue;
    if (root === "backlog") { errors.push(`${where}: {{${r.raw}}} is no longer available; the backlog was removed`); continue; }
    if (root === "item") { if (!allowed.item) errors.push(`${where}: {{item}} is only available inside a for-each step`); continue; }
    if (root === "round" || root === "previous" || root === "loop") {
      const lp = allowed.loop;
      if (!lp) { errors.push(`${where}: {{${r.raw}}} is only available inside a loop`); continue; }
      if (root === "loop") { if (second !== "round" && second !== "max-rounds") errors.push(`${where}: {{${r.raw}}}: a loop offers {{loop.round}} and {{loop.max-rounds}}`); continue; }
      if (!lp.ids.includes(second)) errors.push(`${where}: {{${r.raw}}} refers to "${second}", which is not a step of this loop (its steps: ${lp.ids.join(", ")})`);
      else if (root === "round" && !lp.before.includes(second)) errors.push(`${where}: {{${r.raw}}} refers to "${second}", which has not run yet in the round; read the round before with {{previous.${second}…}}`);
      else if (third !== "output" && third !== "reply") errors.push(`${where}: use {{${root}.${second}.output…}} or {{${root}.${second}.reply}}`);
      continue;
    }
    if (root === "last-run") {
      // 19.6: the previous completed run of this workflow.
      if (!["nodes", "inputs", "id", "finished_at"].includes(second)) errors.push(`${where}: {{${r.raw}}}: the previous run offers {{last-run.nodes.<step>.output…}}, {{last-run.inputs…}}, {{last-run.id}} and {{last-run.finished_at}}`);
      else if (second === "nodes") {
        if (!wf.nodes.some((n) => n.id === third)) errors.push(`${where}: {{${r.raw}}} refers to "${third}", which is not a step of this workflow`);
        else if (r.path[3] !== "output" && r.path[3] !== "reply") errors.push(`${where}: use {{last-run.nodes.${third}.output…}} or {{last-run.nodes.${third}.reply}}`);
      }
      continue;
    }
    if (root === "check") {
      if (!allowed.check) errors.push(`${where}: {{${r.raw}}} is only available in a wait step's \`until\``);
      else if (second !== "output" && second !== "reply") errors.push(`${where}: use {{check.output…}} (what the check returned) or {{check.reply}}`);
      continue;
    }
    if (root === "output" || root === "side_effects") { if (!allowed.output) errors.push(`${where}: {{${root}}} is only available in compensate`); continue; }
    if (root === "nodes") {
      if (!wf.nodes.some((n) => n.id === second)) errors.push(`${where}: {{${r.raw}}} refers to unknown node "${second}"`);
      else if (!anc.has(second)) errors.push(`${where}: {{${r.raw}}} refers to "${second}", which does not run before "${nodeId}"`);
      else if (third !== "output" && third !== "reply") errors.push(`${where}: use {{nodes.${second}.output…}} (the step's result) or {{nodes.${second}.reply}} (what it wrote besides the result)`);
      else if (third === "output") checkContainerField(r, wf.nodes.find((n) => n.id === second), where, errors);
      continue;
    }
    errors.push(`${where}: unknown template root "${root}" in {{${r.raw}}}${root === "input" ? `; write {{inputs${r.raw.slice(5)}}}` : ""}`);
  }
}

/**
 * 18.7. A loop, a wait and a workflow step return a result of a fixed shape, so a field they never return is known
 * before the run, not when the step that reads it fails after the ones before it were paid for. `skipped` is what any
 * step with `when` returns when it does not run.
 */
const CONTAINER_FIELDS: Record<string, string[]> = {
  loop: ["rounds", "passed", "accepted", "last", "skipped"],
  wait: ["passed", "checks", "result", "skipped"],
  workflow: ["run_id", "workflow", "status", "result", "nodes", "started", "skipped"],
};

function checkContainerField(r: TemplateRef, node: WorkflowNode | undefined, where: string, errors: string[]) {
  const fields = node ? CONTAINER_FIELDS[node.type] : undefined;
  const field = r.path[3];
  if (!node || !fields || field === undefined) return;
  if (!fields.includes(field)) {
    errors.push(`${where}: {{${r.raw}}} reads "${field}", which a ${node.type} step does not return (it returns ${fields.filter((f) => f !== "skipped").join(", ")})`);
    return;
  }
  if (node.type === "loop" && field === "last" && r.path[4] !== undefined) {
    const steps = (node as any).nodes.map((s: any) => s.id) as string[];
    if (!steps.includes(r.path[4])) errors.push(`${where}: {{${r.raw}}} reads the last round of "${r.path[4]}", which is not a step of loop "${node.id}" (its steps: ${steps.join(", ")})`);
  }
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

// A placeholder written with single braces would reach the agent as plain text, so it is an error.
const SINGLE_BRACE = /(?<!\{)\{\s*(inputs?|nodes|item|round|previous)((?:\.[A-Za-z0-9_-]+)*)\s*\}(?!\})/g;

function checkNearMisses(value: unknown, where: string, errors: string[]) {
  for (const text of strings(value)) {
    for (const m of text.matchAll(SINGLE_BRACE)) {
      if (m[1] === "nodes" && !m[2]) continue;
      const root = m[1] === "input" ? "inputs" : m[1];
      errors.push(`${where}: "${m[0]}" is not a placeholder and would be sent to the agent as it is written; write {{${root}${m[2]}}} (two braces${m[1] === "input" ? ", and `inputs`" : ""})`);
    }
  }
}

function checkNodeTemplates(node: any, wf: Workflow, topId: string, inMap: boolean, errors: string[], loop?: LoopRefs) {
  const where = `node "${node.id ?? topId}"`;
  const { compensate, node: inner, nodes: steps, until, check, ...rest } = node;
  const oneValue = (v: unknown) => { const refs = collectRefs(v); return refs.length === 1 && /^\s*\{\{[^{}]*\}\}\s*$/.test(String(v)) ? refs : null; };
  checkNearMisses({ ...rest, compensate }, where, errors);
  try {
    checkRefs(collectRefs(rest), where, wf, topId, { item: inMap, loop }, errors);
    if (compensate) checkRefs(collectRefs(compensate), `${where} compensate`, wf, topId, { item: inMap, output: true }, errors);
  } catch (e) {
    if (e instanceof TemplateError) errors.push(`${where}: ${e.message}`); else throw e;
  }
  try {
    if (rest.when !== undefined && !oneValue(rest.when)) errors.push(`${where}: \`when\` is one value, written {{nodes.<step>.output.<field>}} or {{inputs.<name>}}; the step runs when that value is true`);
  } catch { /* reported above */ }
  if (inner) checkNodeTemplates(inner, wf, topId, true, errors);
  if (node.type === "wait" && check) {
    // `until` may read the check's result plus the usual roots.
    checkNodeTemplates(check, wf, topId, inMap, errors, loop);
    try {
      const refs = oneValue(until);
      if (!refs) errors.push(`${where}: \`until\` is one value, written {{check.output.<field>}}; the waiting is over when that value is true`);
      else checkRefs(refs, `${where} until`, wf, topId, { item: inMap, loop, check: true }, errors);
    } catch (e) {
      if (e instanceof TemplateError) errors.push(`${where}: ${e.message}`); else throw e;
    }
  }
  if (node.type === "loop" && Array.isArray(steps)) {
    const ids = steps.map((s: any) => s.id);
    steps.forEach((s: any, i: number) => checkNodeTemplates(s, wf, topId, false, errors, { ids, before: ids.slice(0, i) }));
    // `until` is read when the round is over, so it may read any step of it; it must be exactly one lookup.
    try {
      const refs = collectRefs(until);
      if (refs.length !== 1 || !/^\s*\{\{[^{}]*\}\}\s*$/.test(String(until))) errors.push(`${where}: \`until\` is one value, written {{round.<step>.output.<field>}}; it is done when that value is true`);
      else checkRefs(refs, `${where} until`, wf, topId, { loop: { ids, before: ids } }, errors);
    } catch (e) {
      if (e instanceof TemplateError) errors.push(`${where}: ${e.message}`); else throw e;
    }
  }
}

/** Warns on a placeholder reading a field the producing agent step's output schema does not name (9.66). */
function contractWarnings(wf: Workflow): string[] {
  const schemas = new Map<string, any>();
  for (const n of wf.nodes) {
    const s = n.type === "agent" ? n["output-schema"] : undefined;
    if (s && typeof s === "object" && !Array.isArray(s)) schemas.set(n.id, s);
  }
  const out = new Set<string>();
  // A loop's `last.<step>` is that step's result as it was in the last round (18.7).
  const loopSteps = new Map<string, Map<string, any>>();
  for (const n of wf.nodes) {
    if (n.type !== "loop") continue;
    loopSteps.set(n.id, new Map((n as any).nodes.filter((s: any) => s.type === "agent" && s["output-schema"] && typeof s["output-schema"] === "object" && !Array.isArray(s["output-schema"])).map((s: any) => [s.id, s["output-schema"]])));
  }
  for (const n of wf.nodes) {
    let refs: TemplateRef[];
    try { refs = collectRefs(n); } catch { continue; }
    for (const r of refs) {
      const [root, id, third, fourth, step, field] = r.path;
      if (root === "nodes" && third === "output" && fourth === "last" && field !== undefined && loopSteps.get(id)?.has(step)) {
        const schema = loopSteps.get(id)!.get(step);
        if (!(field in schema) && field !== "side_effects") {
          out.add(`node "${n.id}": {{${r.raw}}} reads "${field}" from the last round of "${step}", whose output schema does not name it (it names: ${Object.keys(schema).join(", ")})${field === "output" ? `; {{nodes.${id}.output.last.${step}}} already is that step's result, so leave out ".output"` : ""}`);
        }
        continue;
      }
    }
  }
  for (const n of wf.nodes) {
    let refs: TemplateRef[];
    try { refs = collectRefs(n); } catch { continue; }
    for (const r of refs) {
      const [root, id, third, ...rest] = r.path;
      if (root !== "nodes" || third !== "output" || !schemas.has(id)) continue;
      let cur: any = schemas.get(id);
      const walked: string[] = [];
      for (const seg of rest) {
        // A list, a plain type or "any": nothing more to check.
        if (cur == null || typeof cur !== "object" || Array.isArray(cur)) break;
        walked.push(seg);
        if (!(seg in cur)) {
          // Every agent result carries the changes it reports, whatever its schema.
          if (walked.length > 1 || seg !== "side_effects") out.add(`node "${n.id}": {{${r.raw}}} reads "${walked.join(".")}", which the output schema of "${id}" does not name (it names: ${Object.keys(cur).join(", ") || "nothing"}); add the field to that schema or read one it names`);
          break;
        }
        cur = cur[seg];
      }
    }
  }
  return [...out];
}

/** Self-contradicting `input-fields` declarations (15.119). */
function checkInputFields(wf: Workflow, errors: string[]) {
  const list = (wf as any)["input-fields"] as any[] | undefined;
  if (!list?.length) return;
  const seen = new Set<string>();
  for (const f of list) {
    const at = `input-fields: "${f.path}"`;
    if (seen.has(f.path)) errors.push(`${at}: declared twice`);
    seen.add(f.path);
    const r = lookup(wf.inputs ?? {}, String(f.path).split("."));
    if (f.required && r.found && r.value !== "") errors.push(`${at}: \`required\` with a default (inputs.${f.path}) says two things: it is given when the run starts, and it is not. Remove one`);
    const choice = f.type === "choose-one" || f.type === "choose-many";
    if (choice) {
      if (!f.options?.length) errors.push(`${at}: a ${f.type} field needs \`options\` to choose from`);
      for (const [i, o] of (f.options ?? []).entries()) {
        if (!o || typeof o !== "object" || !("value" in o)) errors.push(`${at}: option ${i + 1} has no \`value\` (what the step receives when it is picked)`);
      }
    } else if (f.options) errors.push(`${at}: \`options\` only belongs on a choose-one or choose-many field`);
    if (r.found && r.value !== "" && typeof r.value === "object" && r.value !== null) errors.push(`${at}: the default is an object or a list, which no ${f.type} field can hold; leave the field undeclared (it is then edited as JSON)`);
  }
}

/** zod 4 says "Invalid input: expected string, received undefined" for a field that is not there. */
const plainIssue = (m: string) => m.replace(/^Invalid input: expected .*, received undefined$/, "Required").replace(/^Invalid input: expected /, "Expected ");

/** Schema + graph + template validation; environment-dependent checks (MCP servers, sandbox paths) live in the engine. */
export function validateWorkflow(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (raw && typeof raw === "object") {
    for (const n of (raw as any).nodes ?? []) {
      for (const cand of [n, n?.node, n?.compensate, n?.node?.compensate]) {
        if (cand && "sandbox" in cand && (typeof cand.sandbox !== "object" || cand.sandbox === null)) {
          errors.push(`node "${n.id}": the script sandbox cannot be disabled; \`sandbox\` only accepts { network, write, env }`);
          delete cand.sandbox;
        }
      }
    }
  }
  if (raw && typeof raw === "object") {
    for (const n of (raw as any).nodes ?? []) {
      if (n && typeof n === "object" && "unselected-to-backlog" in n) {
        errors.push(`node "${n.id}": \`unselected-to-backlog\` is no longer available; the backlog was removed. Items that were not picked are in the gate's output as \`unselected\``);
        delete n["unselected-to-backlog"];
      }
    }
  }
  // Legacy `map` (before 16.5) is read as `for-each`.
  if (raw && typeof raw === "object") {
    for (const n of (raw as any).nodes ?? []) if (n && typeof n === "object" && n.type === "map") n.type = "for-each";
  }
  const parsed = workflowSchema.safeParse(raw);
  if (!parsed.success) {
    for (const i of parsed.error.issues) errors.push(`${i.path.join(".") || "workflow"}: ${plainIssue(i.message)}`);
    return { ok: false, errors, warnings };
  }
  if (errors.length) return { ok: false, errors, warnings };
  const wf: Workflow = {
    ...parsed.data,
    edges: parsed.data.edges.map((e) => {
      if (typeof e !== "string") return e;
      const [from, to] = e.split("->").map((s) => s.trim());
      return { from, to };
    }),
  };
  // Default id goes first so an export round-trips to the same text.
  for (const n of wf.nodes) if (n.type === "for-each" && !n.node.id) n.node = { id: `${n.id}-item`, ...n.node };
  for (const n of wf.nodes) for (const w of (n.type === "loop" ? n.nodes : [n]) as any[]) if (w.type === "wait" && !w.check.id) w.check = { id: `${w.id}-check`, ...w.check };

  if (wf.model && !wf.agent) errors.push("`model` needs `agent` beside it: the agent CLI that has this model");
  const ids = new Set<string>();
  for (const n of wf.nodes) {
    if (ids.has(n.id)) errors.push(`duplicate node id "${n.id}"`);
    ids.add(n.id);
  }
  // Loop step ids share the top-level namespace.
  const inner = new Set<string>();
  for (const n of wf.nodes) {
    if (n.type !== "loop") continue;
    for (const s of n.nodes) {
      if (ids.has(s.id) || inner.has(s.id)) errors.push(`duplicate node id "${s.id}" (in loop "${n.id}")`);
      inner.add(s.id);
    }
  }
  for (const n of wf.nodes) for (const w of (n.type === "loop" ? n.nodes : [n]) as any[]) {
    if (w.type !== "wait") continue;
    if (ids.has(w.check.id) || inner.has(w.check.id)) errors.push(`duplicate node id "${w.check.id}" (the check of "${w.id}")`);
    inner.add(w.check.id);
  }
  for (const { top, node: x } of leafSteps(wf as Workflow)) {
    // 20.3: a window that cannot be read is refused rather than read as "always".
    if (x.window) { const problem = checkWindow(x.window); if (problem) errors.push(`node "${x.id ?? top.id}": window: ${problem}`); }
    if (x.type !== "workflow") continue;
    if (x.key !== undefined && !x.detach) errors.push(`node "${top.id}": \`key\` belongs with \`detach: true\`: it keeps a run that is started and left to itself from being started twice`);
    if (x.workflow === wf.name) errors.push(`node "${top.id}": a workflow cannot run itself`);
    if (x.workflow.includes("{{")) warnings.push(`node "${top.id}": the workflow to run is chosen when the step runs (${x.workflow.trim()}); it must exist then, and cannot be this workflow`);
  }
  for (const e of wf.edges) {
    if (!ids.has(e.from)) errors.push(`edge "${e.from} -> ${e.to}": unknown node "${e.from}"`);
    if (!ids.has(e.to)) errors.push(`edge "${e.from} -> ${e.to}": unknown node "${e.to}"`);
    if (e.from === e.to) errors.push(`edge "${e.from} -> ${e.to}": a node cannot depend on itself`);
  }
  if (!errors.length) {
    try { topoOrder(wf); } catch (e: any) { errors.push(e.message); }
  }
  if (!errors.length) checkInputFields(wf, errors);
  // 19.1: the repository is chosen before the first step, so it can read only the run's inputs.
  if (wf.repo) {
    for (const field of ["path", "branch", "base"] as const) {
      const v = (wf.repo as any)[field];
      if (typeof v !== "string") continue;
      try {
        for (const r of collectRefs(v)) if (r.path[0] !== "inputs") errors.push(`repo.${field}: {{${r.raw}}} — the repository is chosen before the first step, so it can read only {{inputs.…}}`);
      } catch (e) { if (e instanceof TemplateError) errors.push(`repo.${field}: ${e.message}`); else throw e; }
    }
  }
  if (!errors.length) {
    for (const n of wf.nodes) {
      checkNodeTemplates(n, wf, n.id, false, errors);
      const exec: any[] = leafSteps({ ...wf, nodes: [n] } as Workflow).map((l) => l.node);
      for (const x of exec) {
        if (x.type === "agent") errors.push(...checkShorthand(x["output-schema"]).map((m) => `node "${n.id}": ${m}`));
      }
      for (const g of (n.type === "loop" ? n.nodes : [n]) as any[]) {
        if (g.type !== "gate") continue;
        if (g.kind === "select" && g.from === undefined) errors.push(`node "${g.id}": a select gate needs \`from\``);
        if (g.kind === "ask" && !g.prompt?.trim()) errors.push(`node "${g.id}": an ask gate needs \`prompt\`: describe in plain words what you should be asked`);
        // 20.2: a routed gate names who decides, where, and how that is checked.
        if (g.via || g.approver) {
          if (g.kind !== "approve") errors.push(`node "${g.id}": \`approver\` and \`via\` are for an approve gate`);
          else if (!g.via || !g.approver) errors.push(`node "${g.id}": a gate answered elsewhere needs both \`approver\` (who) and \`via\` (github-review or command)`);
          else if (g.via === "github-review" && !g.pr) errors.push(`node "${g.id}": \`via: github-review\` needs \`pr\`, the pull request whose reviews decide`);
          else if (g.via === "command" && !g.command) errors.push(`node "${g.id}": \`via: command\` needs \`command\`, which prints who decided`);
        }
        if (g.kind !== "ask" && g.prompt !== undefined) warnings.push(`node "${g.id}": \`prompt\` is only used by an ask gate; a ${g.kind} gate shows \`message\` and does not follow instructions`);
      }
    }
    if (!errors.length) warnings.push(...contractWarnings(wf));
    if ((wf as any).learn === true && (wf as any).takeaway === false) warnings.push("`learn: true` reads the takeaways of earlier runs, and `takeaway: false` stops them being written: the steps would be told nothing");
    // 18.11: a step's tools and permissions are the agent CLI's. The fields still load, so a file from before is not refused.
    for (const { top, node: x } of leafSteps(wf as Workflow)) {
      if (x.type !== "agent") continue;
      // `tools: none` is the step's off switch (18.12); any other value is from before 18.11.
      const old = ["tools", "allowed-tools", "disallowed-tools", "permission-mode"].filter((k) => x[k] !== undefined && !(k === "tools" && x[k] === "none"));
      if (old.length) warnings.push(`node "${x.id ?? top.id}": ${old.map((k) => `\`${k}\``).join(", ")} ${old.length > 1 ? "do" : "does"} nothing since 18.11: a step uses the tools and permissions its agent CLI is configured with (Settings › Agent CLIs › Agent permissions); remove ${old.length > 1 ? "them" : "it"}, or write \`tools: none\` to turn the step's built-in tools off`);
    }
    if (wf.budget?.["warn-usd"] && wf.budget["max-usd"] && wf.budget["warn-usd"] > wf.budget["max-usd"]) {
      warnings.push("budget: warn-usd is above max-usd");
    }
  }
  return { ok: errors.length === 0, errors, warnings, workflow: errors.length ? undefined : wf };
}

/** Every non-container step, flattened out of for-each, loop and wait. */
export function leafSteps(wf: Workflow): { top: WorkflowNode; node: any }[] {
  const out: { top: WorkflowNode; node: any }[] = [];
  const add = (top: WorkflowNode, n: any) => {
    if (n.type === "for-each") add(top, n.node);
    else if (n.type === "loop") for (const s of n.nodes) add(top, s);
    else if (n.type === "wait") add(top, n.check);
    else out.push({ top, node: n });
  };
  for (const n of wf.nodes) add(n, n);
  return out;
}

export function executableNodes(wf: Workflow): { top: WorkflowNode; node: any }[] {
  return leafSteps(wf).filter((l) => l.node.type === "agent" || l.node.type === "script" || l.node.type === "check");
}
