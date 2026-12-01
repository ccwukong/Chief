import { useCallback, useEffect, useState } from "react";
import { get, getPage } from "../api";
import { usePolling } from "../polling";
import { TakeawayCard, type Takeaway } from "../takeaway";
import { PatternsCard } from "../patterns";
import { ErrorBox, Pager, useDraft } from "../ui";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";

/**
 * The Library (task 16.11): what was kept from every run, newest first.
 *
 * A run page answers "what did this run do". This page answers the question that comes a week later — "what did I
 * learn about X" — which no single run page can, and which nobody answers by rereading records. It is a list of
 * takeaways and nothing else: each one is short by construction, carries the person's own note, and links back to the
 * run it was read from.
 */
export function Library() {
  const [rows, setRows] = useState<Takeaway[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useDraft("library:per-page", 25);
  const [workflow, setWorkflow] = useDraft("library:workflow", "");
  const [q, setQ] = useDraft("library:q", "");
  const [workflows, setWorkflows] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { get("/api/workflows").then((ws: any[]) => setWorkflows(ws.map((w) => w.name))).catch(() => {}); }, []);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (workflow) params.set("workflow", workflow);
    if (q.trim()) params.set("q", q.trim());
    const qs = params.toString();
    return getPage<Takeaway>(`/api/takeaways${qs ? `?${qs}` : ""}`, page, perPage).then(({ items, total }) => {
      const last = Math.max(1, Math.ceil(total / perPage));
      if (page > last) return setPage(last);
      setRows(items); setTotal(total); setError(null);
    }).catch((e) => setError(e.message));
  }, [page, perPage, workflow, q]);
  // One being written right now is watched closely; otherwise the list only needs to notice a run that just finished.
  usePolling(() => { void load(); }, rows.some((r) => r.status === "pending") ? 1500 : 8000, [load]);

  const filtered = !!workflow || !!q.trim();
  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-6" data-testid="library">
      <h1 className="mb-1 text-xl font-semibold">Library</h1>
      <p className="mb-4 text-sm text-slate-600">What each run taught: the ideas worth knowing, why they hold, and when you will need them, with what happened and your own note. The run's full record stays on its own page.</p>
      {/* What the runs say together comes before the runs one by one (16.14). */}
      <PatternsCard />
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Run by run</h2>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input data-testid="library-search" className="max-w-xs" placeholder="Find in takeaways and notes" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Find in takeaways and notes" />
        <Select data-testid="library-workflow" className="max-w-xs" value={workflow} onChange={(e) => { setWorkflow(e.target.value); setPage(1); }} aria-label="Workflow">
          <option value="">All workflows</option>
          {[...new Set([...workflows, ...(workflow ? [workflow] : [])])].map((w) => <option key={w} value={w}>{w}</option>)}
        </Select>
      </div>
      <ErrorBox error={error} />
      {rows.length === 0 && !error && (
        <p className="rounded border border-dashed border-slate-300 p-6 text-sm text-slate-600" data-testid="library-empty">
          {filtered ? "Nothing matches." : "Nothing yet. When a run completes, Chief reads its record and writes the few things worth keeping here."}
        </p>
      )}
      <div className="space-y-3">
        {rows.map((t) => <TakeawayCard key={t.id} t={t} showRun onChanged={() => { void load(); }} onRemoved={() => { void load(); }} />)}
      </div>
      {total > 0 && <Pager testid="library-pager" page={page} perPage={perPage} total={total} onPage={setPage} onPerPage={(n) => { setPerPage(n); setPage(1); }} />}
    </div>
  );
}
