import { useCallback, useEffect, useState } from "react";
import { api, get, getPage } from "../api";
import { usePolling } from "../polling";
import { AsyncButton, ErrorBox, Pager, TrashButton, useDraft } from "../ui";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import type { Takeaway } from "../takeaway";

interface Gist {
  id: number; workflow_name: string; statement: string; why: string; next: string;
  run_id: number | null; note: string; updated_at: string;
  sources: { run_id: number; step: string | null; deleted: boolean }[];
}

/** Gists (24.2): what a person chose to keep from finished runs. */
export function Library() {
  const [rows, setRows] = useState<Gist[]>([]);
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
    return getPage<Gist>(`/api/gists${qs ? `?${qs}` : ""}`, page, perPage).then(({ items, total }) => {
      const last = Math.max(1, Math.ceil(total / perPage));
      if (page > last) return setPage(last);
      setRows(items); setTotal(total); setError(null);
    }).catch((e) => setError(e.message));
  }, [page, perPage, workflow, q]);
  usePolling(() => { void load(); }, 2000, [load]);

  const filtered = !!workflow || !!q.trim();
  const groups = new Map<string, Gist[]>();
  for (const r of rows) {
    const list = groups.get(r.workflow_name) ?? [];
    list.push(r);
    groups.set(r.workflow_name, list);
  }
  const remove = (id: number) => api("DELETE", `/api/gists/${id}`).then(() => load()).catch((e) => setError(e.message));

  return (
    <div className="page-width py-6" data-testid="gists">
      <h1 className="mb-1 text-xl font-semibold">Gists</h1>
      <p className="mb-4 text-sm text-slate-600">What you chose to keep from finished runs. A run suggests some; nothing is saved until you say so.</p>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input data-testid="library-search" className="max-w-xs" placeholder="Find a gist" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Find a gist" />
        <Select data-testid="gist-workflow" className="max-w-xs" value={workflow} onChange={(e) => { setWorkflow(e.target.value); setPage(1); }} aria-label="Workflow">
          <option value="">All workflows</option>
          {[...new Set([...workflows, ...(workflow ? [workflow] : [])])].map((w) => <option key={w} value={w}>{w}</option>)}
        </Select>
      </div>
      <ErrorBox error={error} />
      {rows.length === 0 && !error && (
        <p className="rounded border border-dashed border-slate-300 p-6 text-sm text-slate-600" data-testid="library-empty">
          {filtered ? "Nothing matches." : "Nothing saved yet. When a run finishes, pick the gists you want to keep."}
        </p>
      )}
      {(workflow ? [["", rows] as const] : [...groups.entries()]).map(([name, items]) => (
        <section key={name || "one"} className="mb-5" data-testid={name ? `gist-group-${name}` : undefined}>
          {!workflow && name && <h2 className="mb-2 text-sm font-semibold text-slate-800">{name}</h2>}
          <div className="space-y-2">{items.map((g) => <GistRow key={g.id} gist={g} onRemove={() => remove(g.id)} />)}</div>
        </section>
      ))}
      {total > perPage && <Pager testid="library-pager" page={page} perPage={perPage} total={total} onPage={setPage} onPerPage={(n) => { setPerPage(n); setPage(1); }} />}
    </div>
  );
}

function GistRow({ gist, onRemove }: { gist: Gist; onRemove: () => void }) {
  const source = gist.sources[0];
  const runId = gist.run_id ?? source?.run_id;
  return (
    <article className="flex items-start gap-3 rounded border border-slate-200 bg-surface px-3 py-2.5" data-testid={`gist-${gist.id}`}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-slate-900">{gist.statement}</p>
        {gist.why && <p className="mt-1 text-sm text-slate-600">{gist.why}</p>}
        <p className="mt-1 text-xs text-slate-500">
          {gist.workflow_name}
          {runId ? " · " : ""}
          {runId && (source?.deleted
            ? <span data-testid={`gist-gone-${gist.id}`}>run #{runId} (deleted)</span>
            : <a className="text-primary underline" data-testid={`gist-run-${gist.id}`} href={`#/runs/${runId}/full${source?.step ? `?step=${encodeURIComponent(source.step)}` : ""}`}>run #{runId}</a>)}
          {" · "}{new Date(gist.updated_at).toLocaleDateString()}
        </p>
      </div>
      <TrashButton testid={`gist-remove-${gist.id}`} size="sm" label={`Remove this gist`} title="Remove this gist. The run is not touched" onClick={onRemove} />
    </article>
  );
}

/** On a finished run: suggested gists, a place to write your own, and one button that saves the ones you chose. */
export function GistSaver({ runId, takeaway, pending, onSuggest }: { runId: number; takeaway: Takeaway | null; pending: boolean; onSuggest: () => Promise<unknown> }) {
  const learn = takeaway?.body?.learn ?? [];
  const [saved, setSaved] = useState<Gist[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [note, setNote] = useDraft(`gist:${runId}:own`, "");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = useCallback(() => getPage<Gist>(`/api/gists?run=${runId}`, 1, 50).then(({ items }) => setSaved(items)).catch(() => {}), [runId]);
  useEffect(() => { void load(); }, [load]);
  const kept = new Set(saved.map((g) => g.statement));
  const toggle = (i: number) => {
    setConfirm(null);
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });
  };
  const save = async () => {
    setError(null);
    try {
      const rows = await api("POST", `/api/runs/${runId}/gists`, { picked: [...picked], note }) as Gist[];
      setSaved((cur) => [...rows, ...cur]);
      setPicked(new Set());
      setNote("");
      setConfirm(rows.length === 0 ? "Already saved." : rows.length === 1 ? "Saved 1 gist." : `Saved ${rows.length} gists.`);
    } catch (e: any) { setError(e.message); }
  };
  return (
    <section className="mb-5 rounded border border-primary/40 bg-surface p-4" data-testid="gist-suggest">
      <h2 className="text-base font-semibold text-slate-900">Gists from this run</h2>
      <p className="mt-1 text-sm text-slate-600">Pick the ones worth keeping, write your own, and save them with this run. They are listed on <a className="text-primary underline" href="#/gists">Gists</a>.</p>
      <ErrorBox error={error} testid="gist-error" />
      {pending && <p className="mt-3 text-sm text-slate-600" data-testid="gist-pending">Reading this run for gists you might keep…</p>}
      {learn.length > 0 && (
        <ul className="mt-3 space-y-2">
          {learn.map((l, i) => {
            const on = kept.has(l.idea) || picked.has(i);
            return (
              <li key={i} className="flex items-start gap-2 text-sm" data-testid={`gist-idea-${i}`}>
                <Checkbox data-testid={`gist-pick-${i}`} className="mt-0.5" checked={on} disabled={kept.has(l.idea)}
                  onCheckedChange={() => toggle(i)} aria-label={l.idea} />
                <span>
                  <span className="font-medium text-slate-900">{l.idea}</span>
                  {l.why && <span className="mt-0.5 block text-slate-600">{l.why}</span>}
                  {l.next && <span className="mt-0.5 block text-slate-900">Next time: {l.next}</span>}
                  {l.step && <a className="mt-0.5 block text-xs text-primary underline" href={`#/runs/${runId}/full?step=${encodeURIComponent(l.step)}`}>from {l.step}</a>}
                  {kept.has(l.idea) && <span className="mt-0.5 block text-xs text-slate-500">Saved</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {takeaway && learn.length === 0 && <p className="mt-3 text-sm text-slate-600" data-testid="gist-none">Nothing from this run stood out. Write your own below if you want to keep something.</p>}
      {!takeaway && !pending && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-slate-600" data-testid="gist-why">Chief can read this run and suggest a few gists. You can also write your own below and save that now.</p>
          <AsyncButton variant="default" data-testid="gist-suggest-write" onClick={() => onSuggest().catch((e) => setError(e.message))}>Suggest gists</AsyncButton>
        </div>
      )}
      <label className="mt-3 block">
        <span className="label">Your own</span>
        <Textarea data-testid="gist-own" rows={2} className="text-sm" value={note} onChange={(e) => { setConfirm(null); setNote(e.target.value); }} placeholder="A gist in your own words" />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <AsyncButton data-testid="gist-save" variant="default" disabled={picked.size === 0 && !note.trim()} onClick={save}>Save gists</AsyncButton>
        {confirm && <p role="status" data-testid="gist-saved" className="text-sm font-medium text-slate-900">{confirm} <a className="font-normal text-primary underline" href="#/gists">See them on Gists.</a></p>}
      </div>
      {saved.length > 0 && (
        <div className="mt-3" data-testid="gist-kept">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Saved from this run</p>
          <ul className="mt-1 space-y-1 text-sm text-slate-800">
            {saved.map((g) => <li key={g.id}>{g.statement}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
