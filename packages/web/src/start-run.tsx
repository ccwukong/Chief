/** Starting a run in one step (25.2): at once when the workflow asks for nothing, else one form with a Start button. */
import { useEffect, useRef, useState } from "react";
import { api, get, getPage } from "./api";
import { AsyncButton, ErrorBox, go, PanelResizeHandle, readDraft, removeDraft, useRightPanelResize, writeDraft } from "./ui";
import { getPath, InputForm, InputFormWithJson, isObject, mergeInputs, parseInputs, templateFromFields, type InputField, type Obj } from "./run-inputs";
import { type InputSet } from "./input-sets";
import { ALLOWED } from "./ready";
import { Button } from "./components/ui/button";
import { Checkbox } from "./components/ui/checkbox";
import { Input } from "./components/ui/input";
import { Select } from "./components/ui/select";

export interface StartRequest {
  workflow: string;
  /** Values already known (Chief bot's); the rest of the form is filled from the workflow's defaults. */
  inputs?: Obj;
  /** The Chief bot answer whose card is being started: its one run is recorded on it. */
  turn?: number;
  /** The fields of a workflow that is not stored yet: a proposal run once (25.4). */
  fields?: InputField[];
  definition?: unknown;
}
interface LinkCheck { path: string; url: string; state: "open" | "closed" | "unknown"; why?: string }
/** `go`: Start was pressed already, on a card. `launch`: what to do instead of starting from the form (`askFirst`). */
interface OpenRequest extends StartRequest { fields: InputField[]; go?: boolean; access?: AccessItem[]; launch?: () => Promise<void> }
interface AccessItem { step: string; text: string; allow: string }

/** A field that keeps a run from starting. One nobody declared and nothing fills has no other way to say it is needed. */
const needed = (fields: InputField[], v: unknown) => fields.filter((f) => {
  if (!f.required && (f.declared || f.has_default)) return false;
  const r = getPath(v, f.path);
  return !r.found || r.value == null || r.value === "";
});

const holdsLink = (inputs: Obj) => /"\s*https?:\/\//i.test(JSON.stringify(inputs));
/** 26.5: the links a server would not open. A check that fails or finds nothing certain never holds a run up. */
async function closedLinks(req: StartRequest, inputs: Obj): Promise<LinkCheck[]> {
  if (!holdsLink(inputs)) return [];
  const subject = req.definition ? { definition: req.definition } : { workflow: req.workflow };
  return api<{ links: LinkCheck[] }>("POST", "/api/workflows/links", { ...subject, inputs }).then((r) => r.links.filter((l) => l.state === "closed")).catch(() => []);
}

/** 26.10: what a step needs that its CLI would refuse. Known at once, so it is asked before anything else. */
const accessOf = (req: StartRequest): Promise<AccessItem[]> => req.definition ? Promise.resolve([]) : get<{ items: AccessItem[] }>(`/api/workflows/${encodeURIComponent(req.workflow)}/access`).then((r) => r.items).catch(() => []);

const openForm = (detail: OpenRequest) => { window.dispatchEvent(new CustomEvent<OpenRequest>("chief:start-run", { detail })); };
const fieldsOf = async (req: StartRequest): Promise<InputField[]> => req.fields ?? (await get(`/api/workflows/${encodeURIComponent(req.workflow)}`)).input_refs ?? [];

async function begin(req: StartRequest, inputs: Obj) {
  const d = req.turn != null
    ? await api("POST", `/api/assistant/turns/${req.turn}/start`, { inputs })
    : await api("POST", "/api/runs", { workflow: req.workflow, inputs });
  if (req.turn != null) window.dispatchEvent(new CustomEvent("chief:assistant-changed"));
  removeDraft(`start:${req.workflow}`);
  // Runs and the canvas open a run beside the list; from anywhere else it has the page to itself.
  go(/^#\/(runs|designer)\b/.test(window.location.hash) ? `/runs/${d.run.id}` : `/runs/${d.run.id}/full`);
}

/** Throws when the run is refused, for the caller to show where the button was. */
export async function startRun(req: StartRequest): Promise<void> {
  const [fields, access] = await Promise.all([fieldsOf(req), accessOf(req)]);
  if (!fields.length && !access.length) return begin(req, req.inputs ?? {});
  openForm({ ...req, fields, access });
}

/** Starts from a card whose values are complete. With a link among them the form opens and starts it, so the check is seen and can be skipped. */
export async function startNow(req: StartRequest): Promise<void> {
  const access = await accessOf(req);
  if (access.length) return openForm({ ...req, fields: await fieldsOf(req), access });
  if (holdsLink(req.inputs ?? {})) return openForm({ ...req, fields: await fieldsOf(req), go: true });
  return begin(req, req.inputs ?? {});
}

/** Every other way a run starts or goes on: again, resumed, from saved values. Steps in `done` will not run, so they are not asked about. */
export async function askFirst(workflow: string, launch: () => Promise<void>, done: string[] = []): Promise<void> {
  const access = (await accessOf({ workflow })).filter((a) => !done.includes(a.step));
  if (access.length) return openForm({ workflow, fields: [], access, launch });
  return launch();
}

/** Mounted once, in the app shell. */
export function StartRunHost() {
  const [req, setReq] = useState<(OpenRequest & { key: number }) | null>(null);
  useEffect(() => {
    const on = (e: Event) => setReq((cur) => ({ ...(e as CustomEvent<OpenRequest>).detail, key: (cur?.key ?? 0) + 1 }));
    window.addEventListener("chief:start-run", on);
    return () => window.removeEventListener("chief:start-run", on);
  }, []);
  return req ? <StartRunPanel key={req.key} req={req} onClose={() => setReq(null)} /> : null;
}

function StartRunPanel({ req, onClose }: { req: OpenRequest; onClose: () => void }) {
  const { workflow, fields } = req;
  const resize = useRightPanelResize({ draftKey: "ui:start-run-panel-width", defaultWidth: 448, minWidth: 360 });
  const draftKey = `start:${workflow}`;
  const defaults = templateFromFields(fields);
  const [text, setText] = useState(() => JSON.stringify(req.inputs ? mergeInputs(defaults, req.inputs) : readDraft<Obj>(draftKey) ?? defaults, null, 2));
  const [asJson, setAsJson] = useState(() => fields.some((f) => f.type === "json"));
  const [sets, setSets] = useState<InputSet[]>([]);
  const [before, setBefore] = useState<Obj | null>(null);
  const [keep, setKeep] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stored = !req.turn || !!req.inputs;
  const [access, setAccess] = useState<AccessItem[]>(req.access ?? []);
  const allows = access.some((a) => a.allow === "everything") ? ["everything"] : [...new Set(access.map((a) => a.allow))];
  const allowAndStart = async () => {
    setError(null);
    try { for (const allow of allows) await api("POST", `/api/workflows/${encodeURIComponent(workflow)}/access`, { allow }); } catch (e: any) { setError(e.message); return; }
    setAccess([]);
    void start(true);
  };
  const [closed, setClosed] = useState<LinkCheck[]>([]);
  const [phase, setPhase] = useState<"checking" | "starting" | null>(null);
  /** The press of Start being answered; a later press, or a change to the form, leaves an earlier check behind. */
  const press = useRef(0);
  useEffect(() => () => { press.current = -1; }, []);

  useEffect(() => {
    if (!stored) return;
    getPage<any>(`/api/runs?workflow=${encodeURIComponent(workflow)}`, 1, 1).then(({ items }) => setBefore(isObject(items[0]?.inputs) && Object.keys(items[0].inputs).length ? items[0].inputs : null)).catch(() => {});
    getPage<InputSet>(`/api/input-sets?workflow=${encodeURIComponent(workflow)}`, 1, 50).then(({ items }) => setSets(items)).catch(() => {});
  }, [workflow, stored]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const edit = (next: string) => {
    setText(next);
    setError(null);
    setClosed([]);
    setPhase(null);
    press.current++;
    const v = parseInputs(next);
    if (!v || req.inputs) return;
    if (JSON.stringify(v) === JSON.stringify(defaults)) removeDraft(draftKey); else writeDraft(draftKey, v);
  };
  const fill = (values: Obj) => edit(JSON.stringify(mergeInputs(defaults, values), null, 2));
  const value = parseInputs(text);
  const missing = value ? needed(fields, value) : [];
  const start = async (check: boolean) => {
    if (!value) return;
    const mine = ++press.current;
    setError(null);
    setPhase(check ? "checking" : "starting");
    try {
      if (check) {
        const found = await closedLinks(req, value);
        if (press.current !== mine) return;
        setClosed(found);
        setPhase(found.length ? null : "starting");
        if (found.length) return;
      }
      if (keep) await api("POST", "/api/input-sets", { workflow, name: name.trim(), values: value });
      await (req.launch ? req.launch() : begin(req, value));
      onClose();
    } catch (e: any) { setError(e.message); setPhase(null); }
  };
  const went = useRef(false);
  useEffect(() => { if (req.go && !went.current && !missing.length) { went.current = true; void start(true); } }, []);

  return (
    <>
      <div data-testid="start-run-backdrop" className="fixed inset-0 z-50 bg-black/20" onClick={onClose} />
      <aside data-testid="start-run-panel" role="dialog" aria-modal="true" aria-label={`Run ${workflow}`}
        className="slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl" style={{ width: resize.width }}>
        <PanelResizeHandle testid="start-run-panel-resize" label="Resize the start panel" resize={resize} />
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="min-w-0 truncate text-base font-semibold">Run {workflow}</h2>
          <Button variant="ghost" className="ml-auto h-7 w-7 px-0 text-slate-500" type="button" data-testid="start-run-close" aria-label="Close" title="Close (Escape)" onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ErrorBox error={error} testid="start-run-error" />
          {asJson && closed.length > 0 && <ErrorBox error={closed.map((l) => `${l.path}: ${l.why}`).join("\n")} testid="start-run-links" />}
          {access.length > 0 && (
            <div data-testid="start-run-access" className="mb-3 space-y-1 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 [overflow-wrap:anywhere]">{access.map((a) => <p key={a.step + a.text}>{a.text}</p>)}</div>
          )}
          {fields.length > 0 && (before || sets.length > 0) && (
            <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
              {before && <Button variant="outline" size="sm" type="button" data-testid="start-run-same" onClick={() => fill(before)}>Same as last time</Button>}
              {sets.length > 0 && (
                <Select data-testid="start-run-set" aria-label="Fill in from saved values" className="w-auto max-w-full" value=""
                  onChange={(e) => { const s = sets.find((x) => String(x.id) === e.target.value); if (s) fill(s.values); }}>
                  <option value="">Fill in from saved values…</option>
                  {sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              )}
            </div>
          )}
          {!fields.length ? null : asJson
            ? <InputFormWithJson fields={fields} text={text} setText={edit} stem="start-run-inputs" />
            : (
              <>
                <InputForm fields={fields} value={value ?? {}} plain stem="start-run-inputs" problem={(f) => closed.filter((l) => l.path === f.path || l.path.startsWith(`${f.path}.`)).map((l) => l.why).join(" ") || undefined} onChange={(next) => edit(JSON.stringify(next, null, 2))} />
                <Button variant="link" type="button" className="h-auto px-0 text-xs text-slate-500" data-testid="start-run-json" onClick={() => setAsJson(true)}>Edit as JSON</Button>
              </>
            )}
          {stored && fields.length > 0 && (
            <div className="mt-4 border-t border-slate-200 pt-3">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <Checkbox data-testid="start-run-keep" checked={keep} onCheckedChange={(v) => setKeep(!!v)} /> Keep these values for next time
              </label>
              {keep && <Input data-testid="start-run-keep-name" className="mt-2" aria-label="A name for these values" placeholder="A name for them (optional)" value={name} onChange={(e) => setName(e.target.value)} />}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 px-4 py-2.5">
          {access.length > 0 && <AsyncButton data-testid="start-run-allow" variant="default" className="h-auto whitespace-normal py-2" disabled={!value || missing.length > 0 || phase !== null} onClick={allowAndStart}>Allow {allows.map((a) => ALLOWED[a]).join(" and ")}, and start</AsyncButton>}
          <AsyncButton data-testid="start-run-start" variant={access.length ? "outline" : "default"} disabled={!value || missing.length > 0} busy={phase !== null} onClick={() => { void start(!closed.length); }}>{closed.length || access.length ? "Start anyway" : "Start"}</AsyncButton>
          {phase === "checking" && <Button variant="outline" type="button" data-testid="start-run-skip" onClick={() => { void start(false); }}>Start without checking</Button>}
          <span className="min-w-0 text-xs text-slate-500" data-testid="start-run-hint">
            {phase === "checking" ? "Checking that it can open what you gave it…" : !value ? "The JSON needs fixing first" : missing.length ? `Still needed: ${missing.map((f) => f.label).join(", ")}` : ""}
          </span>
        </div>
      </aside>
    </>
  );
}

/** Run, wherever a workflow is listed. A refusal is shown under the button. */
export function RunButton({ workflow, testid, variant = "outline", label = "Run" }: { workflow: string; testid: string; variant?: "default" | "outline"; label?: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex min-w-0 flex-col items-end gap-1">
      <AsyncButton data-testid={testid} variant={variant} size={variant === "default" ? "default" : "sm"} aria-label={`${label} ${workflow}`}
        onClick={async () => { setError(null); try { await startRun({ workflow }); } catch (e: any) { setError(e.message); } }}>{label}</AsyncButton>
      {error && <span role="alert" data-testid={`${testid}-error`} className="max-w-xs whitespace-pre-wrap text-xs text-destructive">{error}</span>}
    </span>
  );
}
