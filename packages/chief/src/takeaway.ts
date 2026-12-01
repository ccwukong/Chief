import { mkdirSync } from "node:fs";
import { getAdapter } from "./adapters/index.ts";
import { assistantAdapterFor, describeRun } from "./ask.ts";
import { extractJson } from "./engine/contract.ts";
import { EngineError } from "./engine/engine.ts";
import { log } from "./log.ts";
import { defaultWorkspace } from "./paths.ts";
import type { Store } from "./store/store.ts";
import type { RunRow, TakeawayBody, TakeawayRow } from "./store/types.ts";

/**
 * A run's takeaway (tasks 16.10–16.12).
 *
 * An agent run produces far more than a person can hold: every step's result, every prompt, every answer. The
 * record keeps all of it, and that is the source of truth — but a person does not *internalise* a record. So when a
 * run finishes, one call reads its record and writes the part worth carrying away, in a shape small enough to
 * remember: what came out, what was decided, what to keep.
 *
 * The limits below are the feature. "At most five" is not a formatting preference: a takeaway that grows with the
 * run is just a second report nobody reads. What does not fit is still in the record, one click away, and every
 * point names the step it came from so that the click exists.
 */
const MAX = { points: 5, decisions: 4, remember: 3, learn: 3, check: 2, open: 4, lessons: 3, fresh: 3, words: 28 } as const;

/** Whether a finished run gets a takeaway without being asked. `CHIEF_TAKEAWAYS=off` is for unattended and test use. */
export function takeawaysOn(store: Store, run: RunRow): boolean {
  if (process.env.CHIEF_TAKEAWAYS === "off") return false;
  if (store.getSetting<boolean>("takeaways", true) === false) return false;
  return (run.definition as any)?.takeaway !== false;
}

export function takeawayPrompt(store: Store, run: RunRow, previous: TakeawayRow | null): string {
  const hasLoop = ((run.definition as any)?.nodes ?? []).some((n: any) => n?.type === "loop");
  const out = [
    "You are writing the takeaway of one finished run of an automated workflow, for the person who started it.",
    "",
    "It has two jobs, and the second is the one that matters. First, say what happened, briefly. Second, TEACH: turn what this run found into knowledge the person keeps — things they will know, understand and use after they have forgotten this run. A summary tells them what the run said; knowledge changes what they do next time. A summary is not knowledge.",
    "",
    "They will not read the run's full record: it is far too much. Your takeaway is the part they carry away in their head. So it is short on purpose, it is about substance rather than about the run's mechanics, and every claim in it must come from the record below — never from what such a run usually produces. If the record does not say it, leave it out.",
    "",
    "Reply with exactly one fenced ```json block and nothing else, in this shape:",
    "",
    "```json",
    JSON.stringify({
      outcome: "one sentence: what this run produced or established",
      points: [{ text: "a finding, result or number that matters", step: "the id of the step it came from" }],
      decisions: [{ text: "what the person chose or changed at a gate, and its effect", step: "the gate's step id" }],
      learn: [{
        idea: "one general statement that is true beyond this run, about the subject itself (the codebase, the domain, the method), written so it makes sense to someone who never saw the run",
        why: "the mechanism or reason behind it, so it is understood and not just believed",
        here: "the concrete instance in this run that shows it",
        next: "the situation in which they will meet it again, and what to do then",
        step: "the id of the step it came from",
      }],
      check: [{ q: "a question that can only be answered by someone who understood an idea above", a: "the answer, in one sentence" }],
      open: ["something left undone, uncertain or needing a follow-up"],
      lessons: [{ text: "feedback the person gave more than once, phrased as a standing instruction", step: "the step whose prompt it belongs in" }],
      new_since_last: ["what is different from the previous run's takeaway"],
    }, null, 2),
    "```",
    "",
    "Rules:",
    `- \`outcome\`: one sentence, at most ${MAX.words} words. Say the result itself ("Three of the five pull requests are safe to merge"), not that a run happened.`,
    `- \`points\`: at most ${MAX.points}, the ones that matter most, each at most ${MAX.words} words and each with the \`step\` id it comes from. Prefer a concrete fact, name or number to a description of one.`,
    `- \`decisions\`: at most ${MAX.decisions}. Only what the PERSON decided — a gate they answered, a value they edited, feedback they gave. Empty when the run had no gate.`,
    `- \`learn\`: at most ${MAX.learn}. This is the heart of the takeaway. For each, go from the particular to the general: find something the run established (a finding, a correction, a surprise, a mistake that was caught, a reason a choice was made) and state the idea BEHIND it. "The frontend ignores this endpoint's result" is a finding; "in this codebase the store is filled by X, so changing what an endpoint returns changes nothing until X reads it — check the reader before reviewing the writer" is knowledge. Prefer what the person most likely did not already know, or assumed wrongly. \`idea\` at most ${MAX.words} words; \`why\`, \`here\` and \`next\` at most 40 words each. \`next\` is a cue and an action ("when you …, first …"). Never pad: if the run taught nothing that outlives it — a routine run with the expected result — return an empty list. An invented lesson is worse than none.`,
    `- \`check\`: at most ${MAX.check}, and none when \`learn\` is empty. Each question asks the person to USE an idea from \`learn\` in a situation, not to recall a detail of this run. They will try to answer before looking.`,
    `- \`open\`: at most ${MAX.open}. Empty when nothing is left open.`,
    hasLoop
      ? `- \`lessons\`: at most ${MAX.lessons}. This run repeated steps in rounds. Where the person's feedback in different rounds asked for the same kind of change, write it once as an instruction that could be added to that step's prompt so the first draft is right next time. Empty when no feedback repeated.`
      : "- `lessons`: an empty list (this run had no rounds of feedback).",
    previous?.body
      ? `- \`new_since_last\`: at most ${MAX.fresh}. Compare with the previous run's takeaway, given at the end, and say only what changed. Empty when nothing material did.`
      : "- `new_since_last`: an empty list (there is no earlier run to compare with).",
    "- Plain sentences. No markdown, no headings, no emoji, no praise, no mention of tokens or cost.",
    "- Write in the language the run's results are written in.",
    "",
    describeRun(store, run),
  ];
  if (previous?.body) out.push("", `## The previous run's takeaway (run #${previous.run_id})`, "", JSON.stringify({ outcome: previous.body.outcome, points: previous.body.points.map((p) => p.text), open: previous.body.open }, null, 2));
  return out.join("\n");
}

const words = (s: unknown, max = 60) => String(s ?? "").replace(/\s+/g, " ").trim().split(" ").slice(0, max).join(" ");
const texts = (v: unknown, n: number): string[] => (Array.isArray(v) ? v : []).map((x) => words(typeof x === "string" ? x : (x as any)?.text)).filter(Boolean).slice(0, n);
const cited = (v: unknown, n: number, steps: Set<string>) => (Array.isArray(v) ? v : [])
  .map((x) => ({ text: words(typeof x === "string" ? x : (x as any)?.text), step: typeof (x as any)?.step === "string" && steps.has((x as any).step) ? (x as any).step as string : null }))
  .filter((x) => x.text).slice(0, n);

/** The model's reply, held to the shape and the limits. The limits are enforced here, not hoped for. */
export function shapeTakeaway(value: any, steps: Set<string>): TakeawayBody | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const outcome = words(value.outcome, 40);
  if (!outcome) return null;
  return {
    outcome,
    points: cited(value.points, MAX.points, steps),
    decisions: cited(value.decisions, MAX.decisions, steps),
    remember: texts(value.remember, MAX.remember),
    learn: (Array.isArray(value.learn) ? value.learn : [])
      .map((x: any) => ({ idea: words(x?.idea, 40), why: words(x?.why), here: words(x?.here), next: words(x?.next), step: typeof x?.step === "string" && steps.has(x.step) ? x.step as string : null }))
      .filter((x: { idea: string }) => x.idea).slice(0, MAX.learn),
    check: (Array.isArray(value.check) ? value.check : []).map((x: any) => ({ q: words(x?.q), a: words(x?.a) })).filter((x: { q: string; a: string }) => x.q && x.a).slice(0, MAX.check),
    open: texts(value.open, MAX.open),
    lessons: cited(value.lessons, MAX.lessons, steps),
    new_since_last: texts(value.new_since_last, MAX.fresh),
  };
}

/** Every step id a point may cite: the workflow's steps and the steps inside its for-each and loop steps. */
function stepIds(run: RunRow): Set<string> {
  const ids = new Set<string>();
  for (const n of ((run.definition as any)?.nodes ?? []) as any[]) {
    if (n?.id) ids.add(n.id);
    if (n?.node?.id) ids.add(n.node.id);
    for (const s of Array.isArray(n?.nodes) ? n.nodes : []) if (s?.id) ids.add(s.id);
  }
  return ids;
}

const running = new Map<number, Promise<TakeawayRow>>();

/**
 * Write (or rewrite) a run's takeaway. One call, no session, no tools: it reads what chief hands it and nothing else,
 * so it can neither act nor look anything up. The call is recorded in the run's own record like every other call
 * made about it (`takeaway_prompt`, `takeaway_answer`), and the person's note is never touched.
 */
export function generateTakeaway(store: Store, runId: number): Promise<TakeawayRow> {
  const already = running.get(runId);
  if (already) return already;
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  if (run.status !== "completed") throw new EngineError(`run ${runId} is ${run.status}: a takeaway is written from a run that completed`);
  const wf = store.getWorkflow(run.workflow_id);
  const name = wf?.name ?? String((run.definition as any)?.name ?? run.workflow_id);
  store.beginTakeaway({ run_id: runId, workflow_id: wf?.id ?? null, workflow_name: name });

  const job = (async () => {
    const adapterName = assistantAdapterFor(store, { run });
    const model = store.getSetting<string>("assistant-model", "") || undefined;
    try {
      const adapter = getAdapter(store, adapterName);
      const prompt = takeawayPrompt(store, run, store.previousTakeaway(name, runId));
      store.addMessage(runId, { direction: "system", kind: "takeaway_prompt", content: prompt, meta: { adapter: adapterName, model: model ?? null } });
      const cwd = defaultWorkspace();
      mkdirSync(cwd, { recursive: true });
      const r = await adapter.run({ prompt, model, cwd, timeoutMs: 5 * 60_000, builtinTools: "none", servers: [], allServers: [], unrestricted: false });
      store.addMessage(runId, { direction: "system", kind: "takeaway_answer", content: r.text ?? "", meta: { adapter: adapterName, model: r.usage?.model ?? model ?? null, usage: r.usage, error: r.error } });
      if (r.error) throw new Error(r.error);
      const parsed = extractJson(r.text);
      const body = parsed.ok ? shapeTakeaway(parsed.value, stepIds(run)) : null;
      if (!body) throw new Error("the reply was not a takeaway in the expected shape");
      store.finishTakeaway(runId, { body, adapter: adapterName, model: r.usage?.model ?? model ?? null, usage: r.usage });
      log(`takeaway: run ${runId} — ${body.outcome}`);
    } catch (e: any) {
      store.finishTakeaway(runId, { error: String(e?.message ?? e).slice(0, 500), adapter: adapterName, model: model ?? null });
      log(`takeaway: run ${runId} could not be written: ${String(e?.message ?? e).slice(0, 200)}`);
    } finally {
      running.delete(runId);
    }
    return store.getTakeaway(runId)!;
  })();
  running.set(runId, job);
  return job;
}

/** The step's prompt with a lesson added, for "add this to the step" (16.12). Returns null when the step has no prompt. */
export function withLesson(definition: any, stepId: string, lesson: string): any | null {
  const def = JSON.parse(JSON.stringify(definition));
  const all: any[] = (def.nodes ?? []).flatMap((n: any) => [n, ...(n?.node ? [n.node] : []), ...(Array.isArray(n?.nodes) ? n.nodes : [])]);
  const step = all.find((n) => n?.id === stepId && typeof n.prompt === "string");
  if (!step) return null;
  if (step.prompt.includes(lesson)) return def;
  const HEAD = "Standing feedback (from earlier runs):";
  const body = step.prompt.trimEnd();
  step.prompt = body.includes(HEAD) ? `${body}\n- ${lesson}` : `${body}\n\n${HEAD}\n- ${lesson}`;
  return def;
}
