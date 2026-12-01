import { mkdirSync } from "node:fs";
import { getAdapter } from "./adapters/index.ts";
import { assistantAdapterFor } from "./ask.ts";
import { extractJson } from "./engine/contract.ts";
import { EngineError } from "./engine/engine.ts";
import { log } from "./log.ts";
import { defaultWorkspace } from "./paths.ts";
import type { Store } from "./store/store.ts";
import type { PatternsBody, PatternsRow } from "./store/types.ts";

/**
 * What several runs say together (task 16.14).
 *
 * A takeaway is one run read once. Some things only show when runs are laid side by side: the same idea met in three
 * reviews, the same thing left open every week, the same correction given to the same step. Those are what change how
 * a person works — and how their workflows are built: a pattern in what a step gets wrong is a change to that step,
 * and a chore that keeps being left "still open" is a workflow nobody has made yet.
 *
 * So this is one call over the takeaways (never the runs' records: the takeaways are already the small, bounded form),
 * asked for three things, each of which must name the runs it rests on. An item that cites fewer runs than a pattern
 * needs is dropped here, not trusted: one run is an anecdote.
 */
const MAX = { takeaways: 40, ideas: 5, improve: 4, create: 3 } as const;
/** How many new takeaways make a reading worth its call when nobody asked for one. */
export const PATTERNS_EVERY = 5;

function digest(store: Store) {
  const rows = store.readyTakeaways(MAX.takeaways).reverse();
  return rows.filter((t) => t.body).map((t) => ({
    run: t.run_id, workflow: t.workflow_name, date: t.created_at.slice(0, 10),
    outcome: t.body!.outcome,
    learned: (t.body!.learn ?? []).map((l) => ({ idea: l.idea, next: l.next, step: l.step ?? undefined })),
    remember: t.body!.remember?.length ? t.body!.remember : undefined,
    points: t.body!.points.map((p) => p.text),
    decided: t.body!.decisions.map((d) => ({ text: d.text, step: d.step ?? undefined })),
    open: t.body!.open,
    repeated_feedback: t.body!.lessons.map((l) => ({ text: l.text, step: l.step ?? undefined })),
    my_note: t.note || undefined,
  }));
}

/** Each workflow's steps by name, so a suggested change can point at a step that exists. */
function workflowSteps(store: Store): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const w of store.liveWorkflows()) {
    const ids: string[] = [];
    for (const n of ((w.definition as any)?.nodes ?? []) as any[]) {
      if (n?.id) ids.push(n.id);
      if (n?.node?.id) ids.push(n.node.id);
      if (n?.check?.id) ids.push(n.check.id);
      for (const s of Array.isArray(n?.nodes) ? n.nodes : []) if (s?.id) ids.push(s.id);
    }
    out[w.name] = ids;
  }
  return out;
}

export function patternsPrompt(store: Store): string {
  return [
    "You are reading the takeaways of a person's recent runs of automated workflows, side by side, to tell them what the runs say TOGETHER that no single run says.",
    "",
    "Each takeaway below is one run, already reduced to what mattered. Look across them for what recurs: an idea that turned up in more than one run, a kind of finding that keeps coming back, the same thing left open again and again, the same correction given at a gate more than once, a step whose result keeps needing the same fix, work the person keeps doing by hand around the runs.",
    "",
    "Reply with exactly one fenced ```json block and nothing else, in this shape:",
    "",
    "```json",
    JSON.stringify({
      ideas: [{ idea: "a general statement the runs together support, about the subject itself", why: "the reason behind it", next: "when it will matter again, and what to do then", runs: [12, 15] }],
      improve: [{ workflow: "the name of an existing workflow", step: "the id of the step to change, or null for the workflow as a whole", change: "the concrete change to its design: what to add to a prompt, a step or gate to add or remove, an input to declare, a check to add", because: "the pattern in the runs that calls for it", runs: [12, 15] }],
      create: [{ name: "a-short-kebab-case-name", what: "what a new workflow would do, start to end, in two sentences", because: "the recurring need in the runs that it would meet", runs: [12, 15] }],
    }, null, 2),
    "```",
    "",
    "Rules:",
    `- \`ideas\`: at most ${MAX.ideas}. Only what at least TWO different runs support; \`runs\` lists them. State the idea so it stands without the runs. Prefer one that crosses workflows.`,
    `- \`improve\`: at most ${MAX.improve}. Only for a workflow named below, and \`step\` only from that workflow's steps. The change must be something a person could do in the workflow's design today, and the pattern behind it must show in at least two runs — except repeated feedback inside one run, which already is a pattern. Do not suggest a change the runs do not call for.`,
    `- \`create\`: at most ${MAX.create}, and usually none. Only when the runs show the same need at least twice that no existing workflow meets: a follow-up always left open, a manual step always done after a run, two workflows always run one after the other.`,
    "- Every `runs` list holds run numbers from the takeaways below and nothing else.",
    "- If the runs are too few or too different to say anything together, return three empty lists. An invented pattern is worse than none.",
    "- Plain sentences, at most 40 words each. No markdown, no praise, no mention of tokens or cost. Write in the language the takeaways are written in.",
    "",
    "## The workflows that exist, with their steps",
    "",
    JSON.stringify(workflowSteps(store), null, 2),
    "",
    "## The takeaways, oldest first",
    "",
    JSON.stringify(digest(store), null, 2),
  ].join("\n");
}

const words = (s: unknown, max = 50) => String(s ?? "").replace(/\s+/g, " ").trim().split(" ").slice(0, max).join(" ");

/** The reply, held to the shape, the limits and the evidence: runs that were not given are not evidence. */
export function shapePatterns(value: any, covers: Set<number>, workflows: Record<string, string[]>): PatternsBody | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const runs = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => covers.has(n)))];
  const list = (v: unknown) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === "object");
  return {
    ideas: list(value.ideas).map((x: any) => ({ idea: words(x.idea, 40), why: words(x.why), next: words(x.next), runs: runs(x.runs) }))
      .filter((x) => x.idea && x.runs.length >= 2).slice(0, MAX.ideas),
    improve: list(value.improve).map((x: any) => ({ workflow: String(x.workflow ?? ""), step: typeof x.step === "string" && workflows[String(x.workflow)]?.includes(x.step) ? x.step as string : null, change: words(x.change), because: words(x.because), runs: runs(x.runs) }))
      .filter((x) => x.change && workflows[x.workflow] && x.runs.length >= 1).slice(0, MAX.improve),
    create: list(value.create).map((x: any) => ({ name: String(x.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40), what: words(x.what, 60), because: words(x.because), runs: runs(x.runs) }))
      .filter((x) => x.name && x.what && x.runs.length >= 2).slice(0, MAX.create),
  };
}

let running: Promise<PatternsRow> | null = null;

/** Read the takeaways again. One call, no tools, no session; a reading in progress is the one that is returned. */
export function generatePatterns(store: Store): Promise<PatternsRow> {
  if (running) return running;
  const rows = store.readyTakeaways(MAX.takeaways).filter((t) => t.body);
  if (rows.length < 2) throw new EngineError("Patterns need at least two runs with a takeaway.");
  const covers = rows.map((t) => t.run_id);
  const row = store.beginPatterns(covers, Math.max(...rows.map((t) => t.id)));
  running = (async () => {
    const adapterName = assistantAdapterFor(store, {});
    const model = store.getSetting<string>("assistant-model", "") || undefined;
    try {
      const adapter = getAdapter(store, adapterName);
      const cwd = defaultWorkspace();
      mkdirSync(cwd, { recursive: true });
      const r = await adapter.run({ prompt: patternsPrompt(store), model, cwd, timeoutMs: 5 * 60_000, builtinTools: "none", servers: [], allServers: [], unrestricted: false });
      if (r.error) throw new Error(r.error);
      const parsed = extractJson(r.text);
      const body = parsed.ok ? shapePatterns(parsed.value, new Set(covers), workflowSteps(store)) : null;
      if (!body) throw new Error("the reply was not in the expected shape");
      store.finishPatterns(row.id, { body, adapter: adapterName, model: r.usage?.model ?? model ?? null, usage: r.usage });
      log(`patterns: ${covers.length} runs read — ${body.ideas.length} ideas, ${body.improve.length} changes, ${body.create.length} new workflows`);
    } catch (e: any) {
      store.finishPatterns(row.id, { error: String(e?.message ?? e).slice(0, 500), adapter: adapterName, model: model ?? null });
      log(`patterns: could not be read: ${String(e?.message ?? e).slice(0, 200)}`);
    } finally {
      running = null;
    }
    return store.latestPatterns()!;
  })();
  return running;
}
