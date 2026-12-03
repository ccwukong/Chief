/** Input data sets: named input values for one workflow, used to start a run (15.122, 15.124–15.126). */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, get, getPage } from "./api";
import { AsyncButton, ErrorBox, Help, PanelResizeHandle, readDraft, removeDraft, useRightPanelResize, writeDraft } from "./ui";
import { InputFormWithJson, parseInputs, unfilledInputs, type InputField } from "./run-inputs";
import { CostEstimate } from "./cost-estimate";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Select } from "./components/ui/select";

/** As `GET /api/input-sets` returns it. */
export interface InputSet {
  id: number; workflow: string; name: string; values: Record<string, unknown>;
  ready: boolean; missingRequired: { path: string; label: string }[]; missing: string[];
  fields: number; filled: number;
  workflow_archived: boolean; created_at: string; updated_at: string;
}

export const inputSetMissing = (c: InputSet) =>
  [...c.missingRequired.map((m) => m.label), ...c.missing.filter((p) => !c.missingRequired.some((m) => m.path === p))]
    .filter((v, i, all) => all.indexOf(v) === i);

/** Reloaded after each change, not polled (a poll would fight what is being typed). */
export function useInputSets(workflow: string) {
  const [rows, setRows] = useState<InputSet[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback((page = 1, perPage = 25) => {
    const q = workflow ? `?workflow=${encodeURIComponent(workflow)}&` : "?";
    getPage(`/api/input-sets${q}`.replace(/&&/, "&"), page, perPage)
      .then(({ items, total }) => { setRows(items as InputSet[]); setTotal(total); setError(null); setLoading(false); })
      .catch((e) => { setError(e.message); setLoading(false); });
  }, [workflow]);
  useEffect(() => { setLoading(true); load(); }, [load]);
  return { rows, total, loading, error, reload: load };
}

/**
 * The workflow column (15.125), modelled on the designer's Building blocks panel. On narrow windows it is always the
 * collapsed strip, done in CSS, not a measured width: waiting for `resize` overflows for a frame (E15.33-2).
 */
export function WorkflowPanel({ workflows, loaded = true, selected, onSelect, open, setOpen }: {
  workflows: any[]; loaded?: boolean; selected: string; onSelect: (name: string) => void; open: boolean; setOpen: (v: boolean) => void;
}) {
  const strip = (
    <div data-testid="workflows-panel-collapsed" className={`${open ? "flex lg:hidden" : "flex"} min-h-0 w-9 shrink-0 flex-col items-center border-r border-slate-200 bg-surface pt-7`}>
      <Button variant="ghost" size="sm" className="h-7 w-7 px-0 text-slate-500 hover:text-slate-800" type="button" data-testid="workflows-panel-open"
        aria-label="Show the workflows" title="Show the workflows" onClick={() => setOpen(true)}>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3l5 5-5 5" /></svg>
      </Button>
      <span className="mt-4 select-none text-2xs font-semibold uppercase tracking-wide text-slate-400" style={{ writingMode: "vertical-rl" }}>Workflows</span>
    </div>
  );
  if (!open) return strip;
  /** The name wraps rather than truncates: the column is narrow and names must be readable in full. */
  const card = (name: string, label: string, detail: string, testid: string, isOn: boolean) => (
    <Button variant="ghost" type="button" data-testid={testid} data-selected={isOn} aria-current={isOn ? "true" : undefined}
      onClick={() => onSelect(name)} title={detail ? `${label} · ${detail}` : label}
      className={`h-auto w-full items-start justify-start whitespace-normal rounded-md border px-2 py-1.5 text-left font-normal ${isOn
        ? "border-slate-800 bg-slate-50 text-slate-900 shadow-xs ring-1 ring-slate-800"
        : "border-slate-200 bg-surface text-slate-700 hover:border-slate-300 hover:bg-slate-50"}`}>
      <span className="min-w-0 flex-1">
        <span data-workflow-name className={`block whitespace-normal break-words text-sm leading-5 ${isOn ? "font-semibold" : ""}`}>{label}</span>
        {detail && <span className="mt-0.5 block text-2xs leading-4 text-slate-500">{detail}</span>}
      </span>
    </Button>
  );
  const count = (n: number) => `${n} ${n === 1 ? "input data set" : "input data sets"}`;
  return (
    <>
      {strip}
      <aside data-testid="workflows-panel" aria-label="Workflows"
        className="hidden h-full w-56 shrink-0 flex-col border-r border-slate-200 bg-surface lg:flex">
        <div className="flex h-7 shrink-0 items-center gap-1 px-3 pt-6">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Workflows</span>
          <Button variant="ghost" className="ml-auto h-7 w-7 px-0 text-slate-500 hover:text-slate-800" type="button" data-testid="workflows-panel-close"
            aria-label="Hide the workflows" title="Hide the workflows" onClick={() => setOpen(false)}>
            <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3L5 8l5 5" /></svg>
          </Button>
        </div>
        <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {card("", "All workflows", "", "workflow-panel-all", !selected)}
          <div className="mb-1.5 mt-4 px-1 text-2xs font-semibold uppercase tracking-wide text-slate-400">Choose one</div>
          <div className="space-y-1.5">
            {workflows.map((w) => card(w.name, w.name, count(w.input_sets ?? 0), `workflow-panel-${w.name}`, selected === w.name))}
            {loaded && workflows.length === 0 && <p className="px-1 py-2 text-xs text-slate-500">No workflows yet. Make one with the button below.</p>}
          </div>
        </div>
        <div className="shrink-0 space-y-1 border-t border-slate-200 p-2">
          {selected && (
            <Button asChild variant="ghost" size="sm" className="h-auto w-full justify-start rounded-md px-2 py-1.5 text-xs font-normal text-slate-600 hover:bg-surface">
              <a data-testid="workflow-panel-manage" href={`#/designer/${encodeURIComponent(selected)}`} title={`Open “${selected}” in the designer`}>
                <span className="truncate">Open in the designer</span>
              </a>
            </Button>
          )}
          <Button asChild variant="outline" size="sm" className="w-full justify-start rounded-md px-2 text-xs">
            <a data-testid="workflow-panel-new" href="#/designer">+ New workflow</a>
          </Button>
        </div>
      </aside>
    </>
  );
}

/**
 * One input data set in a right side panel (15.125). New: nothing is stored until **Save data set**. Existing: every
 * change autosaves (debounced) and the action is **Start run**. No placeholder ever shows a value.
 */
export function InputSetPanel({ id, existing, workflows, defaultWorkflow, blocked, onClose, onSaved, onStarted }: {
  id: number | null;
  existing: InputSet | null;
  workflows: any[];
  defaultWorkflow: string;
  /** Why a run cannot start at all (no agent CLI). */
  blocked?: { why: string };
  onClose: () => void;
  onSaved: (c: InputSet) => void;
  onStarted: (runId: number) => void;
}) {
  const [saved, setSaved] = useState<InputSet | null>(existing);
  const creating = saved === null;
  const resize = useRightPanelResize({ draftKey: "ui:input-set-panel-width", defaultWidth: 448, minWidth: 360 });
  // `||`, not `??`: no workflow chosen is "".
  const initialWorkflow = existing?.workflow || defaultWorkflow || workflows[0]?.name || "";
  const [workflow, setWorkflow] = useState(initialWorkflow);
  // Drafts are per set, and per workflow for a new one; once saved, the key moves to the set's id (15.129).
  const draftBase = `input-set:${saved?.id ?? id ?? `new:${workflow}`}`;
  const [name, setName] = useState(() => readDraft<string>(`${draftBase}:name`) ?? existing?.name ?? "");
  const [text, setText] = useState<string>(() => readDraft<string>(`${draftBase}:values`) ?? (existing ? JSON.stringify(existing.values, null, 2) : "{}"));
  const [fields, setFields] = useState<InputField[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const stored = useRef({ name: existing?.name ?? "", values: existing ? JSON.stringify(existing.values) : "{}" });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // Existing set: flush the pending edit and drop its draft. New form: keep the draft until saved or cleared (15.129).
  const began = useRef(false);
  const close = async () => {
    if (saved) {
      if (!began.current && changed && parsed) {
        began.current = true;
        try {
          const out = await write(parsed);
          onSaved(out);
        } catch { /* the panel still closes */ }
      }
      removeDraft(`${draftBase}:name`); removeDraft(`${draftBase}:values`);
    }
    onClose();
  };
  // The same flush on unmount without close (e.g. navigating away).
  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    if (!saved || began.current || !changed || !parsed) return;
    began.current = true;
    void write(parsed).then(() => { removeDraft(`${draftBase}:name`); removeDraft(`${draftBase}:values`); }).catch(() => { /* a draft is better than nothing */ });
  };
  useEffect(() => () => flush.current(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); void close(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!workflow) return setFields([]);
    let live = true;
    get(`/api/workflows/${encodeURIComponent(workflow)}`)
      .then((w: any) => live && setFields(w.input_refs ?? []))
      .catch(() => live && setFields([]));
    return () => { live = false; };
  }, [workflow]);
  // The workflow list can arrive after the panel opens.
  useEffect(() => {
    if (!saved && !workflow && workflows.length) {
      const next = workflows[0].name;
      setWorkflow(next);
      const nextBase = `input-set:new:${next}`;
      if (!name) setName(readDraft<string>(`${nextBase}:name`) ?? "");
      if (text.trim() === "" || text.trim() === "{}") setText(readDraft<string>(`${nextBase}:values`) ?? "{}");
    }
  }, [saved, workflow, workflows, name, text]);
  useEffect(() => {
    if (creating && !workflow) return;
    if (creating) {
      if (name) writeDraft(`${draftBase}:name`, name); else removeDraft(`${draftBase}:name`);
    } else if (name.trim() !== stored.current.name) {
      writeDraft(`${draftBase}:name`, name);
    } else {
      removeDraft(`${draftBase}:name`);
    }
  }, [draftBase, name, creating, workflow]);
  useEffect(() => {
    if (creating && !workflow) return;
    if (creating) {
      if (text.trim() === "" || text.trim() === "{}") removeDraft(`${draftBase}:values`);
      else writeDraft(`${draftBase}:values`, text);
    } else {
      const p = parseInputs(text);
      if (p !== null && JSON.stringify(p) === stored.current.values) removeDraft(`${draftBase}:values`);
      else writeDraft(`${draftBase}:values`, text);
    }
  }, [draftBase, text, creating, workflow]);

  const parsed = parseInputs(text);
  // A workflow default does not count as filled.
  const gaps = unfilledInputs(fields, parsed ?? {});
  const cannotStart = gaps.length > 0;
  /** Empty is allowed: the server names it uniquely. */
  const finalName = () => name.trim();
  const changed = parsed !== null && (name.trim() !== stored.current.name || JSON.stringify(parsed) !== stored.current.values);

  const write = useCallback(async (values: Record<string, unknown>): Promise<InputSet> => {
    const body = { name: finalName(), values };
    const out = saved
      ? await api("PATCH", `/api/input-sets/${saved.id}`, body)
      : await api("POST", "/api/input-sets", { workflow, ...body });
    return out as InputSet;
  }, [saved, workflow, name]);

  useEffect(() => {
    // Autosave applies to existing sets only.
    if (!saved) return;
    if (!parsed) return;
    if (!changed) return;
    setState("saving");
    // A debounce with a real delay is the timer the UI rules allow (AGENTS.md).
    const t = setTimeout(() => {
      void write(parsed).then((out) => {
        if (!alive.current) return;
        stored.current = { name: out.name, values: JSON.stringify(out.values) };
        setSaved(out);
        removeDraft(`${draftBase}:name`); removeDraft(`${draftBase}:values`);
        setState("saved");
        setError(null);
        onSaved(out);
      }).catch((e) => { if (!alive.current) return; setState("error"); setError(e.message); });
    }, 500);
    return () => clearTimeout(t);
  }, [text, name, workflow, changed, parsed, write, draftBase, onSaved]);

  const create = async () => {
    setError(null);
    if (!parsed) return setError("The values are not a JSON object. Fix them in the JSON view.");
    setState("saving");
    try {
      const out = await api("POST", "/api/input-sets", { workflow, name: finalName(), values: parsed }) as InputSet;
      stored.current = { name: out.name, values: JSON.stringify(out.values) };
      removeDraft(`${draftBase}:name`); removeDraft(`${draftBase}:values`);
      setSaved(out);
      if (!name.trim()) setName(out.name);
      setState("saved");
      onSaved(out);
    } catch (e: any) { setState("error"); setError(e.message); }
  };

  const start = async () => {
    setError(null);
    if (!parsed) return setError("The values are not a JSON object. Fix them in the JSON view.");
    setState("saving");
    try {
      // Write first so the run starts from what the panel shows.
      const out = await write(parsed);
      const run = await api("POST", "/api/runs", { workflow, input_set: out.id });
      onStarted(run.run.id);
    } catch (e: any) { setState("error"); setError(e.message); }
  };

  const hasContent = name.length > 0 || (parsed === null ? text.trim().length > 0 : Object.keys(parsed).length > 0);
  const clearForm = () => {
    setName("");
    setText("{}");
    setError(null);
    removeDraft(`${draftBase}:name`);
    removeDraft(`${draftBase}:values`);
  };

  return (
    <>
      <div data-testid="input-set-backdrop" className="fixed inset-0 z-40 bg-black/20" onClick={() => void close()} />
      <aside data-testid="input-set-panel" role="dialog" aria-modal="true" aria-label={creating ? "New input data set" : "Input data set"}
        className="slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl" style={{ width: resize.width }}>
        <PanelResizeHandle testid="input-set-panel-resize" label="Resize the input data set panel" resize={resize} />
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-base font-semibold">{creating ? "New input data set" : "Input data set"}</h2>
          {saved && <span className="mono text-2xs text-slate-400" data-testid="input-set-id">#{saved.id}</span>}
          <span className="ml-auto text-xs" data-testid="input-set-state" data-state={state} title={blocked?.why}>
            {state === "error" ? "Not saved"
              : creating ? "Not saved yet"
              : state === "saving" ? "Saving…"
              : gaps.length ? `Saved · still needed: ${gaps.map((f) => f.label).join(", ")}`
              : "Saved"}
          </span>
          <Button variant="ghost" className="h-7 w-7 px-0 text-slate-500" type="button" data-testid="input-set-close" aria-label="Close" title="Close (Escape)" onClick={() => void close()}>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ErrorBox error={error} testid="input-set-error" />
          <label className="mb-3 block min-w-0">
            <span className="label">Name</span>
            <Input data-testid="input-set-name" autoFocus placeholder="Ana · 2026 review" value={name} onChange={(e) => { setName(e.target.value); }} />
            <span className="mt-1 block text-xs text-slate-500">What this set is for. Left empty, it is named after the workflow and today.</span>
          </label>
          <label className="mb-3 block min-w-0">
            <span className="label">Workflow</span>
            <Select className="w-full" data-testid="input-set-workflow" value={workflow} disabled={!creating}
              onChange={(e) => {
                const next = e.target.value;
                setWorkflow(next);
                if (creating) {
                  const nextBase = `input-set:new:${next}`;
                  setName(readDraft<string>(`${nextBase}:name`) ?? "");
                  setText(readDraft<string>(`${nextBase}:values`) ?? "{}");
                  setError(null);
                }
              }}>
              {workflows.map((w) => <option key={w.name} value={w.name}>{w.name}</option>)}
            </Select>
            {!creating && <span className="mt-1 block text-xs text-slate-500">It belongs to the workflow it was prepared for.</span>}
          </label>
          {saved?.workflow_archived && (
            <p className="mb-2 text-xs text-amber-800" data-testid="input-set-archived">Its workflow is archived, so this set cannot run. Unarchive the workflow in the designer.</p>
          )}
          <div className="mb-1 flex flex-wrap items-baseline gap-2">
            <span className="label mb-0">Inputs<Help id="new-run-inputs" /></span>
            {fields.length > 0 && (
              <span className="text-xs text-slate-500" data-testid="input-set-inputs-count">
                {fields.length} {fields.length === 1 ? "field" : "fields"}, empty until you fill them in
              </span>
            )}
            <Button variant="link" size="sm" className="h-auto px-0 text-2xs" type="button" data-testid="input-set-inputs-shape"
              title="Empty every value. The set is not ready to run until each field has its own value" onClick={() => setText("{}")}>Clear the values</Button>
          </div>
          <InputFormWithJson fields={fields} text={text} setText={setText} stem="new-run-inputs" />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 px-4 py-2.5">
          {creating ? (
            <>
              <AsyncButton data-testid="input-set-save" variant="default" busy={state === "saving"} disabled={!parsed}
                title={parsed ? undefined : "The values are not a JSON object; fix them in the JSON view"}
                onClick={create}>Save data set</AsyncButton>
              <Button data-testid="input-set-clear" variant="outline" type="button" disabled={!hasContent}
                title="Clear the name and all form/JSON values"
                onClick={clearForm}>Clear</Button>
            </>
          ) : (
            <>
              <CostEstimate workflow={workflow} testid="input-set-estimate" />
              <AsyncButton data-testid="input-set-start" variant="default" busy={state === "saving"} disabled={!parsed || cannotStart || !!blocked}
                title={blocked?.why ?? (gaps.length ? `Still needed: ${gaps.map((f) => f.label).join(", ")}` : undefined)}
                onClick={start}>Start run</AsyncButton>
            </>
          )}
          <span className="min-w-0 text-xs text-slate-500" data-testid="input-set-hint">
            {creating ? "Not saved yet — nothing is stored until you save it" : blocked ? blocked.why : "Every change is saved as you make it"}
          </span>
        </div>
      </aside>
    </>
  );
}
