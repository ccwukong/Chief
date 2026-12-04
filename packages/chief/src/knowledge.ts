import type { Store } from "./store/store.ts";
import type { KnowledgeRow, KnowledgeSource, PatternsBody, TakeawayRow } from "./store/types.ts";

/** How many ideas a workflow keeps on the short list. A new one past this waits until a later run repeats it. */
export const STANDING_CAP = 7;

const keyOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function standingRoom(rows: KnowledgeRow[]): number {
  return rows.filter((r) => r.status === "standing" || r.pinned).length;
}

/**
 * Fold one ready takeaway into the workflow's knowledge. The same sentence joins the idea it already
 * belongs to. A new sentence joins the short list until the list is full, then waits as folded.
 * A dismissed sentence stays dismissed. The person's note is left as it is.
 */
export function foldTakeaway(store: Store, t: TakeawayRow) {
  if (t.status !== "ready" || !t.body) return;
  store.detachTakeaway(t.id);
  const rows = store.knowledgeFor(t.workflow_name);
  const add = (kind: KnowledgeRow["kind"], statement: string, why: string, next: string, step: string | null, here: string) => {
    const source: KnowledgeSource = { takeaway_id: t.id, run_id: t.run_id, step, here };
    const key = keyOf(statement);
    const existing = rows.find((r) => r.kind === kind && keyOf(r.statement) === key);
    if (existing?.status === "dismissed") return;
    if (existing) {
      const sources = [...existing.sources.filter((s) => s.takeaway_id !== t.id), source];
      // Seen again: it belongs on the short list. A brand-new sentence is what the cap holds back.
      const status = existing.pinned || existing.status === "standing" || sources.length >= 2 ? "standing" : existing.status === "retired" ? "folded" : existing.status;
      store.updateKnowledge(existing.id, { statement, why: why || existing.why, next: next || existing.next, step: step ?? existing.step, sources, status });
      existing.sources = sources;
      existing.status = status;
      return;
    }
    const status = standingRoom(rows) < STANDING_CAP ? "standing" : "folded";
    const created = store.insertKnowledge({ workflow_name: t.workflow_name, kind, status, statement, why, next, step, sources: [source] });
    rows.push(created);
  };
  for (const l of t.body.learn ?? []) add("idea", l.idea, l.why, l.next, l.step ?? null, l.here);
  for (const r of t.body.remember ?? []) add("idea", r, "", "", null, "");
  for (const l of t.body.lessons ?? []) if (l.step) add("change", l.text, "", "", l.step, "");
  for (const row of store.knowledgeFor(t.workflow_name)) {
    if (!row.sources.length && !row.pinned && row.status !== "dismissed") store.deleteKnowledge(row.id);
  }
}

/** A cross-run reading becomes standing rows: the sentence the runs share, a change, a workflow to make. */
export function absorbPatterns(store: Store, body: PatternsBody) {
  const takeawayFor = (runId: number) => store.getTakeaway(runId);
  const sourcesFor = (runs: number[], step: string | null): { workflow: string; sources: KnowledgeSource[] } => {
    const sources: KnowledgeSource[] = [];
    let workflow = "";
    for (const runId of runs) {
      const t = takeawayFor(runId);
      if (!t) continue;
      if (!workflow) workflow = t.workflow_name;
      sources.push({ takeaway_id: t.id, run_id: runId, step, here: "" });
    }
    return { workflow, sources };
  };
  const upsert = (kind: KnowledgeRow["kind"], workflow: string, statement: string, why: string, next: string, step: string | null, proposal: string, sources: KnowledgeSource[]) => {
    if (!workflow || !statement || !sources.length) return;
    const rows = store.knowledgeFor(workflow);
    const key = keyOf(statement);
    const existing = rows.find((r) => r.kind === kind && keyOf(r.statement) === key);
    if (existing?.status === "dismissed") return;
    if (existing) {
      const merged = [...existing.sources];
      for (const s of sources) if (!merged.some((m) => m.takeaway_id === s.takeaway_id)) merged.push(s);
      store.updateKnowledge(existing.id, { why: why || existing.why, next: next || existing.next, step: step ?? existing.step, proposal: proposal || existing.proposal, sources: merged, status: "standing" });
      return;
    }
    store.insertKnowledge({ workflow_name: workflow, kind, status: "standing", statement, why, next, step, proposal, sources });
  };
  for (const idea of body.ideas) {
    const { workflow, sources } = sourcesFor(idea.runs, null);
    upsert("idea", workflow, idea.idea, idea.why, idea.next, null, "", sources);
  }
  for (const change of body.improve) {
    const { workflow, sources } = sourcesFor(change.runs, change.step);
    upsert("change", workflow || change.workflow, change.change, change.because, "", change.step, "", sources);
  }
  for (const made of body.create) {
    const { workflow, sources } = sourcesFor(made.runs, null);
    upsert("workflow", workflow, made.what, made.because, "", null, made.name, sources);
  }
}
