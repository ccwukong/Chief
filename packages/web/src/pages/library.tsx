import { useCallback, useEffect, useRef, useState } from "react";
import { api, get, getPage } from "../api";
import { usePolling } from "../polling";
import { sendToChiefBot } from "../explain-run";
import { AsyncButton, ErrorBox, Pager, PanelResizeHandle, TrashButton, useDraft, useRightPanelResize } from "../ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";

/** One idea distilled from runs (24.1). */
interface Source { takeaway_id: number; run_id: number; step: string | null; here: string; deleted: boolean }
interface Idea {
  id: number; workflow_name: string; kind: "idea" | "change" | "workflow";
  status: "standing" | "folded" | "retired" | "dismissed";
  statement: string; why: string; next: string; step: string | null; proposal: string;
  pinned: number; note: string; sources: Source[]; updated_at: string;
}
interface Patterns {
  patterns: { id: number; created_at: string; covers: number[] | null } | null;
  pending: boolean; error: string | null; fresh: number; takeaways: number;
}

/** Knowledge (24.1): the short list of ideas that outlive a run. The run's full takeaway stays on the run. */
export function Library() {
  const [rows, setRows] = useState<Idea[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useDraft("library:per-page", 25);
  const [workflow, setWorkflow] = useDraft("library:workflow", "");
  const [q, setQ] = useDraft("library:q", "");
  const [workflows, setWorkflows] = useState<string[]>([]);
  const [patterns, setPatterns] = useState<Patterns | null>(null);
  const [open, setOpen] = useState<Idea | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { get("/api/workflows").then((ws: any[]) => setWorkflows(ws.map((w) => w.name))).catch(() => {}); }, []);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (workflow) params.set("workflow", workflow);
    if (q.trim()) params.set("q", q.trim());
    const qs = params.toString();
    return get("/api/patterns").then((p: Patterns) => {
      setPatterns(p);
      return getPage<Idea>(`/api/knowledge${qs ? `?${qs}` : ""}`, page, perPage);
    }).then(({ items, total }) => {
      const last = Math.max(1, Math.ceil(total / perPage));
      if (page > last) return setPage(last);
      setRows(items); setTotal(total); setError(null);
      setOpen((cur) => (cur ? items.find((i) => i.id === cur.id) ?? null : null));
    }).catch((e) => setError(e.message));
  }, [page, perPage, workflow, q]);
  usePolling(() => { void load(); }, patterns?.pending ? 1500 : 2000, [load]);

  const readTogether = () => api("POST", "/api/patterns").then(() => load()).catch((e) => setError(e.message));
  const close = useCallback(() => setOpen(null), []);
  const filtered = !!workflow || !!q.trim();
  const standing = rows.filter((r) => r.status === "standing" || r.pinned);
  const folded = rows.filter((r) => r.status === "folded" && !r.pinned);
  const groups = new Map<string, Idea[]>();
  for (const r of standing) {
    const list = groups.get(r.workflow_name) ?? [];
    list.push(r);
    groups.set(r.workflow_name, list);
  }
  const enough = (patterns?.takeaways ?? 0) >= 2;
  const fresh = patterns?.fresh ?? 0;
  const read = patterns?.patterns;

  return (
    <div className="page-width py-6" data-testid="library">
      <h1 className="mb-1 text-xl font-semibold">Knowledge</h1>
      <p className="mb-4 text-sm text-slate-600">Ideas that outlive a run. Each workflow keeps a short list: an idea seen again stays on it, and the rest waits until a later run repeats it.</p>
      {patterns && (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-slate-600" data-testid="patterns" data-state={patterns.pending ? "pending" : read ? "ready" : "none"}>
          <p className="min-w-0 flex-1" data-testid="patterns-lead">
            {read
              ? `Read from ${read.covers?.length ?? 0} runs on ${new Date(read.created_at).toLocaleDateString()}.${fresh ? ` ${fresh} newer ${fresh === 1 ? "run has" : "runs have"} not been read yet.` : ""}`
              : enough
                ? "Chief can read the takeaways side by side and add what they say together to this list."
                : "When two or more runs have a takeaway, Chief can read them side by side and add what they say together to this list."}
          </p>
          {patterns.pending
            ? <span data-testid="patterns-pending">Reading the runs together…</span>
            : enough && <AsyncButton variant={read && !fresh ? "outline" : "default"} size="sm" data-testid="patterns-read" onClick={readTogether}>{read ? "Read again" : "Find the patterns"}</AsyncButton>}
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <Input data-testid="library-search" className="max-w-xs" placeholder="Find an idea" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Find an idea" />
        <Select data-testid="library-workflow" className="max-w-xs" value={workflow} onChange={(e) => { setWorkflow(e.target.value); setPage(1); }} aria-label="Workflow">
          <option value="">All workflows</option>
          {[...new Set([...workflows, ...(workflow ? [workflow] : [])])].map((w) => <option key={w} value={w}>{w}</option>)}
        </Select>
      </div>
      <ErrorBox error={error ?? (patterns?.error ? `The last reading failed: ${patterns.error}` : null)} />
      {rows.length === 0 && !error && (
        <p className="rounded border border-dashed border-slate-300 p-6 text-sm text-slate-600" data-testid="library-empty">
          {filtered ? "Nothing matches." : "Completed runs leave their ideas here. A run that did only what was expected leaves nothing."}
        </p>
      )}
      {!workflow && [...groups.entries()].map(([name, items]) => (
        <section key={name} className="mb-5" data-testid={`knowledge-group-${name}`}>
          <h2 className="mb-2 text-sm font-semibold text-slate-800">{name}</h2>
          <div className="space-y-2">{items.map((idea) => <Row key={idea.id} idea={idea} onOpen={setOpen} />)}</div>
        </section>
      ))}
      {!!workflow && <div className="space-y-2">{standing.map((idea) => <Row key={idea.id} idea={idea} onOpen={setOpen} />)}</div>}
      {!!workflow && folded.length > 0 && (
        <section className="mt-6" data-testid="knowledge-folded">
          <h2 className="mb-2 text-sm font-semibold text-slate-500">Seen once</h2>
          <p className="mb-2 text-xs text-slate-500">These did not fit the short list. A later run that repeats one, or a pin, puts it back.</p>
          <div className="space-y-2">{folded.map((idea) => <Row key={idea.id} idea={idea} onOpen={setOpen} />)}</div>
        </section>
      )}
      {total > perPage && <Pager testid="library-pager" page={page} perPage={perPage} total={total} onPage={setPage} onPerPage={(n) => { setPerPage(n); setPage(1); }} />}
      {open && <IdeaPanel idea={open} onClose={close} onChanged={() => { void load(); }} />}
    </div>
  );
}

function runsLabel(n: number) {
  return n === 1 ? "seen in 1 run" : `seen in ${n} runs`;
}

function Row({ idea, onOpen }: { idea: Idea; onOpen: (idea: Idea) => void }) {
  const n = new Set(idea.sources.map((s) => s.run_id)).size;
  return (
    <div className="rounded border border-slate-200 bg-surface px-3 py-2.5" data-testid={`knowledge-${idea.id}`}>
      <button type="button" className="block w-full text-left" data-testid={`knowledge-row-${idea.id}`} onClick={() => onOpen(idea)}>
        <span className="text-sm font-semibold text-slate-900">{idea.statement}</span>
      </button>
      <p className="mt-1 text-xs text-slate-500">
        {idea.workflow_name}
        {idea.kind === "change" && idea.step ? ` · step ${idea.step}` : ""}
        {idea.kind === "workflow" && idea.proposal ? ` · ${idea.proposal}` : ""}
        {" · "}{runsLabel(n)}
        {" · "}{new Date(idea.updated_at).toLocaleDateString()}
        {idea.kind === "change" && <a className="text-primary underline" data-testid={`knowledge-design-${idea.id}`} href={`#/designer/${encodeURIComponent(idea.workflow_name)}`}>Open in Design</a>}
        {idea.sources.map((s) => (
          <span key={`${s.takeaway_id}-${s.run_id}`}>
            {" · "}
            {s.deleted
              ? <span data-testid={`knowledge-source-gone-${idea.id}`}>run #{s.run_id} (deleted)</span>
              : <a className="text-primary underline" data-testid={`knowledge-source-${idea.id}-${s.run_id}`} href={`#/runs/${s.run_id}/full${s.step ? `?step=${encodeURIComponent(s.step)}` : ""}`}>run #{s.run_id}</a>}
          </span>
        ))}
      </p>
    </div>
  );
}

function IdeaPanel({ idea, onClose, onChanged }: { idea: Idea; onClose: () => void; onChanged: () => void }) {
  const resize = useRightPanelResize({ draftKey: "ui:knowledge-panel-width", defaultWidth: 448, minWidth: 360 });
  const [note, setNote] = useState(idea.note);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typed = useRef(false);
  useEffect(() => { if (!typed.current) setNote(idea.note); }, [idea.note]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const onNote = (v: string) => {
    typed.current = true;
    setNote(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      api("PATCH", `/api/knowledge/${idea.id}`, { note: v }).then(() => { typed.current = false; setError(null); }).catch((e) => setError(e.message));
    }, 500);
  };
  const live = idea.sources.find((s) => !s.deleted);
  return (
    <>
      <div data-testid="knowledge-backdrop" className="fixed inset-0 z-40 bg-black/20" onClick={onClose} />
      <aside data-testid="knowledge-panel" role="dialog" aria-modal="true" aria-label="Idea"
        className="slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl" style={{ width: resize.width }}>
        <PanelResizeHandle testid="knowledge-panel-resize" label="Resize the idea panel" resize={resize} />
        <div className="flex shrink-0 items-start gap-2 border-b border-slate-200 px-4 py-3">
          <h2 className="min-w-0 flex-1 text-base font-semibold leading-snug">{idea.statement}</h2>
          <Button variant="ghost" className="h-7 w-7 shrink-0 px-0 text-slate-500" type="button" data-testid="knowledge-close" aria-label="Close" title="Close (Escape)" onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ErrorBox error={error} testid="knowledge-error" />
          {idea.why && <p className="text-sm text-slate-700"><span className="font-medium text-slate-500">Why: </span>{idea.why}</p>}
          {idea.next && <p className="mt-2 text-sm text-slate-900"><span className="font-medium text-slate-500">Next time: </span>{idea.next}</p>}
          <div className="mt-3 text-sm" data-testid={`knowledge-sources-${idea.id}`}>
            <p className="text-2xs font-semibold uppercase tracking-wide text-slate-500">Where this showed up</p>
            <ul className="mt-1 space-y-1">
              {idea.sources.map((s) => (
                <li key={`${s.takeaway_id}-${s.run_id}`}>
                  {s.deleted
                    ? <span>run #{s.run_id} (deleted)</span>
                    : <a className="text-primary underline" href={`#/runs/${s.run_id}/full${s.step ? `?step=${encodeURIComponent(s.step)}` : ""}`}>run #{s.run_id}{s.step ? ` · ${s.step}` : ""}</a>}
                  {s.here ? <span className="text-slate-600"> — {s.here}</span> : null}
                </li>
              ))}
            </ul>
          </div>
          <label className="mt-4 block">
            <span className="label">Your correction</span>
            <Textarea data-testid="knowledge-note" rows={3} className="text-sm" value={note} onChange={(e) => onNote(e.target.value)}
              placeholder="Correct the sentence, or say when it does not hold. Kept when the takeaway is rewritten." />
          </label>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 px-4 py-3">
          {idea.kind === "change" && idea.step && (applied
            ? <span className="text-xs text-slate-600">Added to “{idea.step}”</span>
            : <AsyncButton variant="outline" size="sm" data-testid="knowledge-apply" onClick={() => api("POST", `/api/knowledge/${idea.id}/apply`).then((r) => { setApplied(r.workflow); onChanged(); }).catch((e) => setError(e.message))}>Add to “{idea.step}”</AsyncButton>)}
          {idea.kind === "workflow" && idea.proposal && (
            <Button variant="outline" size="sm" type="button" data-testid="knowledge-ask" onClick={() => sendToChiefBot(`Write a workflow named ${idea.proposal}. ${idea.statement}${idea.why ? ` Because: ${idea.why}` : ""}`)}>Ask Chief bot to write it</Button>
          )}
          {idea.status === "folded" && !idea.pinned && (
            <AsyncButton variant="outline" size="sm" data-testid="knowledge-pin" onClick={() => api("POST", `/api/knowledge/${idea.id}/pin`).then(onChanged).catch((e) => setError(e.message))}>Pin to the list</AsyncButton>
          )}
          {live && (
            <AsyncButton variant="outline" size="sm" data-testid="knowledge-rewrite" title="Read that run again. Your correction is kept" onClick={() => api("POST", `/api/runs/${live.run_id}/takeaway`).then(onChanged).catch((e) => setError(e.message))}>Rewrite</AsyncButton>
          )}
          <TrashButton testid="knowledge-dismiss" size="sm" label="Dismiss this idea" title="Take it off the list. The run is not touched"
            onClick={() => { void api("POST", `/api/knowledge/${idea.id}/dismiss`).then(() => { onChanged(); onClose(); }).catch((e) => setError(e.message)); }} />
        </div>
      </aside>
    </>
  );
}
