import type { Store } from "./store/store.ts";
import type { KnowledgeRow, RunRow, TakeawayRow } from "./store/types.ts";

/**
 * Save the gists a person picked from one finished run, plus a gist they wrote themselves (24.2).
 * Nothing is stored until this is called. The same sentence is not saved twice for the same run.
 */
export function saveGists(store: Store, run: RunRow, takeaway: TakeawayRow | null, picked: number[], note: string): KnowledgeRow[] {
  const wf = store.getWorkflow(run.workflow_id);
  const name = wf?.name ?? String((run.definition as any)?.name ?? run.workflow_id);
  const learn = takeaway?.body?.learn ?? [];
  const already = store.listKnowledge({ run: run.id, limit: 200, offset: 0 });
  const saved: KnowledgeRow[] = [];
  const add = (statement: string, why: string, next: string, step: string | null, here: string) => {
    const text = statement.replace(/\s+/g, " ").trim();
    if (!text || already.some((g) => g.statement === text)) return;
    const row = store.insertKnowledge({
      workflow_name: name, kind: "idea", status: "saved", statement: text, why, next, step,
      run_id: run.id,
      sources: [{ takeaway_id: takeaway?.id ?? 0, run_id: run.id, step, here }],
    });
    already.push(row);
    saved.push(row);
  };
  for (const i of picked) {
    const l = learn[i];
    if (!l) continue;
    add(l.idea, l.why, l.next, l.step ?? null, l.here);
  }
  add(note, "", "", null, "");
  return saved;
}
