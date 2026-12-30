import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { get } from "../api";
import { go } from "../ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

export interface WorkflowChoice {
  name: string;
  description?: string | null;
  last_run?: { id: number; status: string } | null;
}

/**
 * The workflow control in the top bar (23.1, 23.4). A menu, not a new page: name, what it is for, and a mark
 * when its latest run failed. Archived workflows stay in a fold. Runs and Schedules add an "All workflows" row.
 */
export function WorkflowMenu({ workflows, archived, value, unsavedLabel, onChoose, allowAll = false, allLabel = "Every run and every schedule", loaded = true }: {
  workflows: WorkflowChoice[];
  archived: WorkflowChoice[];
  /** The chosen workflow, or "" for every workflow (Runs and Schedules) or a canvas that is not saved yet. */
  value: string;
  /** Shown on the control when the canvas has a name that is not saved yet. */
  unsavedLabel: string | null;
  onChoose: (name: string) => void;
  /** Runs and Schedules can list every workflow. Design always opens one canvas. */
  allowAll?: boolean;
  allLabel?: string;
  loaded?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ top: number; left: number; width: number } | null>(null);

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    setBox({ top: r.bottom + 4, left: r.left, width: Math.max(r.width, 280) });
  };
  useEffect(() => {
    if (!open) return;
    place();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onPress = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btn.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPress);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPress);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const match = (w: WorkflowChoice) => !q || w.name.toLowerCase().includes(q) || (w.description ?? "").toLowerCase().includes(q);
  const live = workflows.filter(match);
  const gone = archived.filter(match);
  const label = !loaded
    ? "Loading workflows…"
    : unsavedLabel
      ? unsavedLabel
      : allowAll && !value
        ? "All workflows"
        : value || (workflows.length ? "Choose a workflow…" : "No workflows yet");
  const choose = (name: string) => { setOpen(false); setQuery(""); onChoose(name); };
  const showAll = allowAll && (!q || "all workflows".includes(q));

  return (
    <>
      <Button ref={btn} variant="outline" type="button" data-testid="wf-picker" data-value={value} aria-haspopup="listbox" aria-expanded={open} aria-controls="wf-picker-list"
        className="h-9 w-40 max-w-[40vw] justify-between gap-2 px-2.5 font-normal sm:w-52 md:w-64" title={label}
        onClick={() => { setOpen((v) => !v); setQuery(""); }}>
        <span className="truncate">{label}</span>
        <svg viewBox="0 0 10 6" aria-hidden="true" className="h-1.5 w-2.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1 1l4 4 4-4" /></svg>
      </Button>
      {open && box && createPortal(
        <div ref={pop} id="wf-picker-list" role="listbox" aria-label="Workflows" data-testid="wf-picker-list"
          className="fixed z-50 flex max-h-80 flex-col overflow-hidden rounded-md border border-border bg-surface shadow-lg"
          style={{ top: box.top, left: box.left, width: box.width }}>
          <div className="border-b border-slate-200 p-2">
            <Input autoFocus data-testid="wf-picker-filter" placeholder="Filter workflows" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {live.length === 0 && gone.length === 0 && !showAll && <p className="px-2 py-2 text-xs text-slate-500" data-testid="wf-picker-empty">No workflow matches.</p>}
            {showAll && (
              <Button variant="ghost" type="button" role="option" aria-selected={!value && !unsavedLabel} data-testid="wf-picker-all"
                className={`h-auto w-full items-start justify-start px-2 py-1.5 text-left ${!value && !unsavedLabel ? "bg-accent" : ""}`}
                onClick={() => choose("")}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">All workflows</span>
                  <span className="truncate text-xs font-normal text-slate-500">{allLabel}</span>
                </span>
              </Button>
            )}
            {live.map((w) => <Row key={w.name} w={w} selected={w.name === value && !unsavedLabel} onChoose={choose} />)}
            {archived.length > 0 && (
              <div className="mt-1 border-t border-slate-200 pt-1">
                <Button variant="ghost" type="button" data-testid="wf-picker-archived" aria-expanded={showArchived}
                  className="h-8 w-full justify-between px-2 text-xs text-slate-600" onClick={() => setShowArchived((v) => !v)}>
                  <span>Archived</span>
                  <span className="text-slate-400">{showArchived ? "Hide" : archived.length}</span>
                </Button>
                {showArchived && gone.map((w) => <Row key={w.name} w={w} selected={w.name === value} onChoose={choose} />)}
                {showArchived && gone.length === 0 && <p className="px-2 py-1 text-xs text-slate-500">No archived workflow matches.</p>}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The menu and New workflow, beside the tabs (23.4). One control for all of them: Overview and Advanced
 * open that workflow, Runs and Schedules list it, and All workflows lists every one.
 */
export function WorkflowSwitcher({ page, value, unsavedLabel, onChoose }: {
  page: string;
  value: string;
  unsavedLabel: string | null;
  onChoose: (name: string) => void;
}) {
  const [workflows, setWorkflows] = useState<WorkflowChoice[]>([]);
  const [archived, setArchived] = useState<WorkflowChoice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(() => {
    Promise.all([get("/api/workflows"), get("/api/workflows?archived=1").catch(() => [])])
      .then(([live, gone]) => { setWorkflows(live); setArchived(gone); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, []);
  useEffect(() => {
    load();
    const on = () => load();
    window.addEventListener("chief:workflows", on);
    return () => window.removeEventListener("chief:workflows", on);
  }, [load]);
  const startNew = () => {
    if (page === "designer") {
      window.dispatchEvent(new CustomEvent("chief:new-workflow"));
      return;
    }
    go(value ? `/designer/${encodeURIComponent(value)}?new=1` : "/designer?new=1");
  };
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2" data-testid="workflow-switcher">
      <WorkflowMenu workflows={workflows} archived={archived} value={value} unsavedLabel={unsavedLabel}
        allowAll={page !== "designer"} allLabel={page === "workflows" ? "The whole list" : undefined} loaded={loaded} onChoose={onChoose} />
      <Button variant="outline" type="button" data-testid="btn-new" onClick={startNew} aria-haspopup="dialog"
        title="Start a new workflow on an empty canvas"
        className="h-9 shrink-0 gap-1.5 border-border px-2.5 font-medium text-primary hover:border-ring hover:bg-accent">
        <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        New workflow
      </Button>
    </div>
  );
}

function Row({ w, selected, onChoose }: { w: WorkflowChoice; selected: boolean; onChoose: (name: string) => void }) {
  const failed = w.last_run?.status === "failed";
  return (
    <Button variant="ghost" type="button" role="option" aria-selected={selected} data-testid={`wf-picker-option-${w.name}`}
      className={`h-auto w-full items-start justify-start px-2 py-1.5 text-left ${selected ? "bg-accent" : ""}`}
      onClick={() => onChoose(w.name)}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm">{w.name}</span>
          {failed && <span data-testid={`wf-picker-failed-${w.name}`} className="shrink-0 rounded bg-red-100 px-1 text-2xs font-semibold text-red-800">failed</span>}
        </span>
        {w.description && <span className="truncate text-xs font-normal text-slate-500" title={w.description}>{w.description}</span>}
      </span>
    </Button>
  );
}
