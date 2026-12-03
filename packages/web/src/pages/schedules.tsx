import { useCallback, useEffect, useRef, useState } from "react";
import { api, get, getPage } from "../api";
import { AsyncButton, ErrorBox, Field, Help, Modal, Pager, readDraft, TrashButton, useDraft, writeDraft } from "../ui";
import { InputFormWithJson, missingRequired, parseInputs, templateText, type InputField } from "../run-inputs";
import { usePolling } from "../polling";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Card } from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../components/ui/table";

/**
 * Schedules (15.1). The cron description and next firing come from the server: the engine keeps the only cron parser.
 */
export function Schedules() {
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [workflowsLoaded, setWorkflowsLoaded] = useState(false);
  const [rows, setRows] = useState<any[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useDraft("schedules:per-page", 25);
  const [workflow, setWorkflow] = useDraft("schedule:new:workflow", "");
  const [cron, setCron] = useDraft("schedule:new:cron", "");
  // 21.1: run once when Chief is back, for an occurrence missed while the Mac slept or Chief was closed. Ticked for a
  // new schedule since 21.7; a new draft key, so a stored `false` from before does not keep it unticked.
  const [catchUp, setCatchUp] = useDraft("schedule:new:catch-up", true);
  // Typed inputs per workflow, so switching workflows keeps each one's (15.121).
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<InputField[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<any | null>(null);

  useEffect(() => {
    get("/api/workflows").then((w) => {
      setWorkflows(w);
      setWorkflowsLoaded(true);
      setWorkflow((cur) => (cur && w.some((x: any) => x.name === cur) ? cur : w[0]?.name || ""));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!workflow) return setFields([]);
    let live = true;
    get(`/api/workflows/${encodeURIComponent(workflow)}`).then((w) => live && setFields(w.input_refs ?? [])).catch(() => live && setFields([]));
    return () => { live = false; };
  }, [workflow]);

  const load = useCallback(() => getPage("/api/schedules", page, perPage).then(({ items, total }) => {
    const last = Math.max(1, Math.ceil(total / perPage));
    if (page > last) return setPage(last);
    setRows(items); setTotal(total);
  }).catch((e) => setError(e.message)), [page, perPage]);
  usePolling(load, 5000, [load]);

  const draftKey = (name: string) => `schedule:new:inputs:${name}`;
  const inputsText = typed[workflow] ?? readDraft<string>(draftKey(workflow)) ?? templateText(fields);
  const setInputsText = (t: string) => { writeDraft(draftKey(workflow), t); setTyped((m) => ({ ...m, [workflow]: t })); };

  const add = async () => {
    setFormError(null);
    const parsed = parseInputs(inputsText) ?? {};
    if (inputsText.trim() && !parseInputs(inputsText)) return setFormError("The inputs are not valid JSON. Fix them in the JSON view.");
    const missing = missingRequired(fields, parsed);
    // A missing required input would fail at every tick, so refuse it now.
    if (missing.length) return setFormError(`Still needed: ${missing.map((f) => `${f.label} (inputs.${f.path})`).join(", ")}`);
    try {
      await api("POST", "/api/schedules", { workflow, cron, inputs: parsed, missed: catchUp ? "catch-up" : "skip" });
      setCron("");
      setCatchUp(true);
      writeDraft(draftKey(workflow), "");
      setTyped((m) => { const next = { ...m }; delete next[workflow]; return next; });
      setPage(1);
      void load();
    } catch (e: any) {
      setFormError(e.message);
    }
  };

  const toggle = async (row: any) => {
    setError(null);
    try {
      const next = await api("PATCH", `/api/schedules/${row.id}`, { enabled: !row.enabled });
      setRows((cur) => cur?.map((r) => (r.id === row.id ? next : r)) ?? cur);
    } catch (e: any) { setError(e.message); }
  };

  const remove = async () => {
    const row = removing!;
    await api("DELETE", `/api/schedules/${row.id}`);
    setRemoving(null);
    setRows((cur) => cur?.filter((r) => r.id !== row.id) ?? cur);
    setTotal((t) => Math.max(0, t - 1));
    void load();
  };

  return (
    <div className="page-width py-6" data-testid="page-column">
      <h1 className="mb-1 text-xl font-semibold">Schedules</h1>
      <p className="mb-2 text-sm text-slate-600">
        A schedule starts a workflow at the times a cron expression names. Schedules fire while Chief is running: the
        desktop app keeps running after you close its window, until you quit it.
      </p>
      <div data-testid="schedules-bot-hint" className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
        <span>You can also just ask:</span>
        <span className="italic">{"“run em-daily-operation every weekday at 10:00”"}</span>
        <span>— Chief bot adds, changes, pauses and removes schedules, and each row's number ({<span className="mono">#3</span>}) is how you name the one you mean.</span>
        <Button variant="link" size="sm" className="h-auto px-0" data-testid="schedules-ask-bot" type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("chief:open-assistant"))}>Ask Chief bot</Button>
      </div>

      <Card className="mb-4">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">Add a schedule</h2>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-[12rem] flex-1">
            <Field label="Workflow">
              <Select data-testid="schedule-workflow"  value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
                {!workflowsLoaded && <option value="">Loading workflows…</option>}
                {workflowsLoaded && workflows.length === 0 && <option value="">No workflows yet</option>}
                {workflows.map((w) => <option key={w.name} value={w.name}>{w.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="min-w-[14rem] flex-1">
            <Field label="When" help="schedule-cron" hint="Five fields: minute hour day month weekday, local time.">
              <Input className="mono" data-testid="schedule-cron"  placeholder="0 9 * * 1-5" value={cron}
                onChange={(e) => { setCron(e.target.value); setFormError(null); }} />
            </Field>
            <label className="-mt-1 flex items-center gap-2 text-sm text-slate-700">
              <Checkbox data-testid="schedule-missed" checked={catchUp} onCheckedChange={(v) => setCatchUp(!!v)} />
              Catch up if missed<Help id="schedule-missed" />
            </label>
          </div>
          <AsyncButton data-testid="schedule-add" variant="default" className="mt-6" disabled={!workflow || !cron.trim()} onClick={add}>Add schedule</AsyncButton>
        </div>
        {/* Same input form as the run card (15.121). */}
        {(fields.length > 0 || inputsText.trim() !== "") && (
          <div className="mt-2 min-w-0 md:max-w-3xl" data-testid="schedule-inputs-block">
            <div className="mb-1 flex flex-wrap items-baseline gap-2">
              <span className="label mb-0">Inputs<Help id="new-run-inputs" /></span>
              <Button variant="link" size="sm" className="h-auto px-0 text-2xs" type="button" data-testid="schedule-inputs-shape"
                title="Put the values back to the workflow's own defaults" onClick={() => setInputsText(templateText(fields))}>Reset to the defaults</Button>
            </div>
            <InputFormWithJson fields={fields} text={inputsText} setText={setInputsText} stem="schedule-inputs" />
          </div>
        )}
        <ErrorBox error={formError} testid="schedule-error" />
      </Card>

      <ErrorBox error={error} />
      <div className="overflow-x-auto rounded border border-slate-200 bg-surface">
        <Table className="w-full min-w-[720px] border-collapse text-sm" data-testid="schedules-table">
          <TableHeader className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <TableRow>
              <TableHead className="px-3 py-2">Workflow</TableHead><TableHead className="px-3 py-2">When</TableHead><TableHead className="px-3 py-2">Status</TableHead>
              <TableHead className="px-3 py-2">Last run</TableHead><TableHead className="px-3 py-2">Next run</TableHead><TableHead className="px-3 py-2">Inputs</TableHead><TableHead className="px-3 py-2" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows === null && <TableRow><TableCell colSpan={7} className="px-3 py-6 text-center text-slate-500">Loading…</TableCell></TableRow>}
            {rows?.length === 0 && (
              <TableRow><TableCell colSpan={7} className="px-3 py-6 text-center text-slate-500" data-testid="schedules-empty">
                No schedules yet. Add one above: a workflow and when it should run.
              </TableCell></TableRow>
            )}
            {rows?.map((r) => (
              <ScheduleRow key={r.id} r={r} onSaved={(next) => setRows((cur) => cur?.map((x) => (x.id === next.id ? next : x)) ?? cur)}
                onToggle={() => void toggle(r)} onRemove={() => setRemoving(r)} />
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager testid="schedule-pager" page={page} perPage={perPage} total={total}
        onPage={setPage} onPerPage={(n) => { setPerPage(n); setPage(1); }} />

      {removing && (
        <Modal title={`Remove the schedule for “${removing.workflow_name}”?`} onClose={() => setRemoving(null)} testid="confirm-schedule-remove">
          <p className="mb-2 text-sm">It will stop firing at <code className="mono">{removing.cron}</code> ({removing.description}). Runs it already started are kept, and removing it cannot be undone.</p>
          <p className="mb-3 text-sm text-slate-600">To bring it back, add a schedule with the same expression, or ask Chief bot to: “schedule {removing.workflow_name} at {removing.cron}”.</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" data-testid="confirm-schedule-remove-keep"  onClick={() => setRemoving(null)}>Keep</Button>
            <AsyncButton data-testid="confirm-schedule-remove-yes" variant="destructive" onClick={remove}>Remove schedule</AsyncButton>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** One schedule, editable in place: cron saves on blur or Enter, Escape restores; inputs autosave (debounced). */
function ScheduleRow({ r, onSaved, onToggle, onRemove }: {
  r: any; onSaved: (next: any) => void; onToggle: () => void; onRemove: () => void;
}) {
  const [cron, setCron] = useState(String(r.cron));
  const [problem, setProblem] = useState<{ field: "cron" | "inputs" | "missed"; message: string } | null>(null);
  const [saving, setSaving] = useState<"cron" | "inputs" | "missed" | null>(null);
  // Set by Escape so the blur that follows does not save. A ref: the blur fires before React re-renders.
  const abandoning = useRef(false);

  // ── inputs: the run card's form, opened in the row on request (15.121) ────
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<InputField[]>([]);
  const [text, setText] = useState(() => JSON.stringify(r.inputs ?? {}, null, 2));
  // Once the person edits, a poll must not rewrite the inputs under the caret.
  const dirty = useRef(false);
  useEffect(() => { setCron(String(r.cron)); }, [r.cron]);
  useEffect(() => { if (!dirty.current) setText(JSON.stringify(r.inputs ?? {}, null, 2)); }, [r.inputs]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    get(`/api/workflows/${encodeURIComponent(r.workflow_name)}`).then((w) => live && setFields(w.input_refs ?? [])).catch(() => live && setFields([]));
    return () => { live = false; };
  }, [open, r.workflow_name]);

  const save = async (field: "cron" | "inputs" | "missed", value: unknown) => {
    setSaving(field);
    setProblem(null);
    try {
      const next = await api("PATCH", `/api/schedules/${r.id}`, { [field]: value });
      onSaved(next);
    } catch (e: any) {
      setProblem({ field, message: e.message });
      setCron(String(r.cron));
      setText(JSON.stringify(r.inputs ?? {}, null, 2));
      dirty.current = false;
    } finally {
      setSaving(null);
    }
  };

  const commitCron = () => {
    if (abandoning.current) { abandoning.current = false; setCron(String(r.cron)); return; }
    const value = cron.trim().split(/\s+/).join(" ");
    if (value === r.cron || !value) { setCron(String(r.cron)); return; }
    if (!/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(value)) { setProblem({ field: "cron", message: "A cron expression has five fields: minute hour day month weekday." }); setCron(String(r.cron)); return; }
    void save("cron", value);
  };

  const editInputs = (next: string) => {
    dirty.current = true;
    setText(next);
    setProblem(null);
  };
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => {
      const parsed = parseInputs(text);
      if (!parsed) return;   // the JSON view says why; nothing is written that the server cannot read
      if (JSON.stringify(parsed) === JSON.stringify(r.inputs ?? {})) { dirty.current = false; return; }
      void save("inputs", parsed).then(() => { dirty.current = false; });
    }, 500);
    return () => clearTimeout(t);
  }, [text]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
    if (e.key === "Escape") { abandoning.current = true; setProblem(null); setCron(String(r.cron)); setText(JSON.stringify(r.inputs ?? {}, null, 2)); dirty.current = false; e.currentTarget.blur(); }
  };

  const summary = Object.keys(r.inputs ?? {}).length
    ? Object.entries(r.inputs ?? {}).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" · ")
    : "no inputs";

  return (
    <TableRow data-testid={`schedule-row-${r.id}`} data-enabled={r.enabled} data-schedule-id={r.id} className="border-t border-slate-100 align-top">
      <TableCell className="px-3 py-2">
        <div className="font-medium">{r.workflow_name}</div>
        <div className="mono text-2xs text-slate-400" data-testid={`schedule-id-${r.id}`}
          title={'This schedule\'s number: quote it to Chief bot ("move #3 to 18:00") and it knows which one you mean.'}>#{r.id}</div>
      </TableCell>
      <TableCell className="px-3 py-2">
        <Input className="mono h-8 w-40 px-2 text-xs" data-testid={`schedule-cron-${r.id}`} value={cron} disabled={saving === "cron"}
          aria-label={`When, for the schedule of ${r.workflow_name}`} aria-invalid={problem?.field === "cron" ? true : undefined}
          title="Editable: it saves when you leave the field. Enter saves, Escape puts back what is stored."
          onChange={(e) => { setCron(e.target.value); setProblem(null); }} onBlur={commitCron} onKeyDown={onKey} />
        <div className="mt-1 text-xs text-slate-500" data-testid={`schedule-description-${r.id}`}>{saving === "cron" ? "Saving…" : r.description}</div>
        {problem?.field === "cron" && <div className="mt-1 text-xs text-destructive" data-testid={`schedule-cron-error-${r.id}`}>{problem.message}</div>}
        <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600" title="If the Mac was asleep or Chief was closed when this was due, it runs once when Chief is back (within seven days). Otherwise that time passes.">
          <Checkbox data-testid={`schedule-missed-${r.id}`} checked={r.missed === "catch-up"} disabled={saving === "missed"}
            aria-label={`Catch up if missed, for the schedule of ${r.workflow_name}`}
            onCheckedChange={(v) => void save("missed", v ? "catch-up" : "skip")} />
          {saving === "missed" ? "Saving…" : "Catch up if missed"}
        </label>
        {problem?.field === "missed" && <div className="mt-1 text-xs text-destructive" data-testid={`schedule-missed-error-${r.id}`}>{problem.message}</div>}
        {/* An archived workflow's schedule keeps its own on/off but does not fire (15.2). */}
        {!!r.workflow_archived && (
          <div data-testid={`schedule-archived-${r.id}`} className="mt-1 inline-block rounded bg-slate-200 px-2 py-0.5 text-xs text-slate-700" title="Its workflow is archived, so it cannot fire. Unarchive the workflow in the designer to let it fire again.">
            workflow archived · not firing
          </div>
        )}
      </TableCell>
      <TableCell className="px-3 py-2">
        <span data-testid={`schedule-state-${r.id}`} data-status={r.enabled ? "enabled" : "disabled"}
          className={`inline-block rounded px-2 py-0.5 text-xs font-semibold ${r.enabled ? "bg-green-100 text-green-800" : "bg-slate-200 text-slate-600"}`}>
          {r.enabled ? "enabled" : "disabled"}
        </span>
      </TableCell>
      <TableCell className="mono px-3 py-2 text-xs text-slate-600" data-testid={`schedule-last-${r.id}`}>{r.last_run_at ?? "never"}</TableCell>
      {/* A dash, not "never", when the workflow is archived (15.2). */}
      <TableCell className="mono px-3 py-2 text-xs text-slate-600" data-testid={`schedule-next-${r.id}`}>{r.next_run_at ?? (r.enabled && !r.workflow_archived ? "never" : "—")}</TableCell>
      <TableCell className="px-3 py-2 text-xs">
        {open ? (
          <div className="min-w-[15rem] max-w-[22rem]" data-testid={`schedule-inputs-editor-${r.id}`}>
            <InputFormWithJson fields={fields} text={text} setText={editInputs} stem={`schedule-inputs-${r.id}`} />
            <div className="mt-1 flex items-center gap-2">
              <Button variant="link" size="sm" className="h-auto px-0 text-2xs" type="button" data-testid={`schedule-inputs-done-${r.id}`} onClick={() => setOpen(false)}>Done</Button>
              <span className="text-2xs text-slate-500" data-testid={`schedule-inputs-state-${r.id}`}>{saving === "inputs" ? "Saving…" : problem?.field === "inputs" ? "Not saved" : "Saved"}</span>
            </div>
          </div>
        ) : (
          <Button variant="link" type="button" data-testid={`schedule-inputs-summary-${r.id}`} title="Edit the inputs this schedule hands to its runs"
            className="block h-auto w-full max-w-[22rem] justify-start truncate px-0 py-0 text-left font-normal text-slate-700 hover:no-underline"
            onClick={() => setOpen(true)}>{summary}</Button>
        )}
        {problem?.field === "inputs" && <div className="mt-1 text-2xs text-destructive" data-testid={`schedule-inputs-error-${r.id}`}>{problem.message}</div>}
      </TableCell>
      <TableCell className="whitespace-nowrap px-3 py-2">
        {/* Icon-only buttons: the meaning is in `aria-label`/`title`, and the toggle's label follows its state. */}
        <div className="flex items-center justify-end gap-1">
          <AsyncButton data-testid={`schedule-toggle-${r.id}`} variant="ghost" size="icon-sm"
            className="text-slate-600" onClick={onToggle}
            aria-label={r.enabled ? `Disable the schedule for ${r.workflow_name}` : `Enable the schedule for ${r.workflow_name}`}
            title={r.enabled ? "Disable: stop it firing. The schedule and its settings stay" : "Enable: let it fire again"}>
            {r.enabled
              ? <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 3.5v9M10 3.5v9" /></svg>
              : <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="currentColor" stroke="none"><path d="M4.5 3.2a.6.6 0 0 1 .92-.5l7.1 4.3a.6.6 0 0 1 0 1l-7.1 4.3a.6.6 0 0 1-.92-.5z" /></svg>}
          </AsyncButton>
          <TrashButton testid={`schedule-remove-${r.id}`} size="sm" label={`Remove the schedule for ${r.workflow_name}`}
            title="Remove: it stops firing for good. Runs it already started are kept" onClick={onRemove} />
        </div>
      </TableCell>
    </TableRow>
  );
}
