import { useCallback, useEffect, useRef, useState } from "react";
import { api, get, getPage } from "../api";
import { Assistant } from "../assistant";
import { designerBridge } from "../designer/bridge";
import { stepsInWords, type StepWords } from "../plain-words";
import { usePolling } from "../polling";
import { type InputField } from "../run-inputs";
import { ModelPicker, modelName, useModels, type ModelRef } from "../model-picker";
import { ReadyLine } from "../ready";
import { RunButton } from "../start-run";
import { WorkflowNotes } from "../workflow-notes";
import { AsyncButton, ErrorBox, go, Status } from "../ui";
import { ScheduleThis } from "../when-picker";
import { Card } from "../components/ui/card";

/** Workflows in words (25.7): the list, or one of them. The canvas is the Advanced tab. */
export function WorkflowPage({ name, onMissing }: { name: string | null; onMissing: () => void }) {
  return name ? <OneWorkflow key={name} name={name} onMissing={onMissing} /> : <WorkflowList />;
}

function WorkflowList() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => get("/api/workflows").then(setRows).catch((e) => setError(e.message)), []);
  usePolling(load, 5000, [load]);
  return (
    <div className="page-width py-6" data-testid="page-column">
      <h1 className="mb-3 text-xl font-semibold">Workflows</h1>
      <ErrorBox error={error} />
      {rows?.length === 0 && (
        <p data-testid="workflows-empty" className="text-sm text-slate-600">No workflows yet. <a className="text-primary underline" href="#/today">Say what you want done</a> and keep the ones worth repeating, or draw one with New workflow.</p>
      )}
      {!!rows?.length && (
        <Card className="p-0" data-testid="workflows-list">
          {rows.map((w) => (
            <div key={w.name} data-testid={`workflow-row-${w.name}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-3 text-sm last:border-b-0">
              <span className="min-w-[12rem] flex-1">
                <a className="font-medium hover:underline" href={`#/workflows/${encodeURIComponent(w.name)}`}>{w.name}</a>
                <span className="line-clamp-2 text-slate-600">{w.description || "No description."}</span>
              </span>
              {w.last_run && <a href={`#/runs/${w.last_run.id}/full`} title={`Its latest run, #${w.last_run.id}`}><Status value={w.last_run.status} /></a>}
              <RunButton workflow={w.name} testid={`workflow-run-${w.name}`} />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

const WHO: Record<StepWords["who"], { text: string; tone: string }> = {
  agent: { text: "Agent", tone: "bg-accent text-primary" },
  you: { text: "You", tone: "bg-amber-100 text-amber-900" },
  chief: { text: "Chief", tone: "bg-slate-100 text-slate-700" },
};

/** Shared with the card for a workflow it proposes. */
export function StepList({ steps, compact = false }: { steps: StepWords[]; compact?: boolean }) {
  return (
    <ol className={compact ? "space-y-1" : "space-y-2.5"}>
      {steps.map((s) => (
        <li key={s.id} data-testid={`step-words-${s.id}`} data-who={s.who} className="flex min-w-0 items-start gap-2">
          <span className={`mt-px w-12 shrink-0 rounded px-1 py-0.5 text-center text-2xs font-semibold ${WHO[s.who].tone}`}>{WHO[s.who].text}</span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {s.text}
            {!compact && s.notes.map((n) => <span key={n} className="block text-xs text-slate-500">{n}</span>)}
            {s.inner.length > 0 && <span className="mt-1.5 block"><StepList steps={s.inner} compact={compact} /></span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function OneWorkflow({ name, onMissing }: { name: string; onMissing: () => void }) {
  const [w, setW] = useState<any | null>(null);
  const [last, setLast] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    get(`/api/workflows/${encodeURIComponent(name)}`).then(setW).catch((e) => { if (/not found/.test(e.message)) onMissing(); setError(e.message); });
  }, [name]);
  // 26.7: a change asked for on this page is stored at once; Undo beside it stores what was there before.
  const shown = useRef(w);
  shown.current = w;
  useEffect(() => {
    designerBridge.set({
      snapshot: () => ({ definition: shown.current?.definition, baseDir: shown.current?.base_dir ?? "" }),
      apply: (definition) => {
        const from = shown.current?.name;
        void api("PUT", `/api/workflows/${encodeURIComponent(definition.name)}`, { definition, ...(from !== definition.name ? { rename_from: from } : {}) })
          .then(async () => { setError(null); if (definition.name !== from) go(`/workflows/${encodeURIComponent(definition.name)}`); else setW(await get(`/api/workflows/${encodeURIComponent(from)}`)); })
          .catch((e) => setError(e.message));
      },
    });
    return () => designerBridge.set(null);
  }, []);
  const { all } = useModels();
  const runWith = async (model: ModelRef | null, everyStep = false) => {
    try { await api("PUT", `/api/workflows/${encodeURIComponent(name)}/model`, { model, every_step: everyStep }); setError(null); setW(await get(`/api/workflows/${encodeURIComponent(name)}`)); }
    catch (e: any) { setError(e.message); }
  };
  const loadLast = useCallback(() => getPage(`/api/runs?workflow=${encodeURIComponent(name)}`, 1, 1).then(({ items }) => setLast(items[0] ?? null)).catch(() => {}), [name]);
  usePolling(loadLast, 5000, [loadLast]);

  if (!w) return <div className="page-width py-6" data-testid="page-column"><ErrorBox error={error} />{error ? <a className="text-sm text-primary underline" href="#/workflows">All workflows</a> : <p className="text-sm text-slate-500">Loading…</p>}</div>;
  const fields: InputField[] = w.input_refs ?? [];
  // It can run by itself when nothing it asks for is missing without the person.
  const alone = fields.every((f) => f.has_default || (f.declared && !f.required));
  const values = last?.status === "completed" && last.inputs ? last.inputs : {};
  return (
    <div className="page-width py-6" data-testid="page-column">
      <div className="mb-1 flex flex-wrap items-start gap-3">
        <h1 className="min-w-0 flex-1 text-xl font-semibold [overflow-wrap:anywhere]" data-testid="workflow-title">{w.name}</h1>
        {w.archived ? <span className="rounded bg-slate-200 px-2 py-1 text-xs text-slate-700" data-testid="workflow-archived">Archived: not on your list</span> : (
          <span className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <span className="shrink-0 text-sm text-slate-600">Runs with</span>
            <ModelPicker testid="workflow-model" label="Model this workflow runs with" className="flex-1 sm:w-64 sm:flex-none" value={w.model.chosen} none={{ label: "Default", uses: w.model.uses }} onChange={(m) => void runWith(m)} />
            <RunButton workflow={w.name} testid="workflow-run" variant="default" />
          </span>
        )}
      </div>
      <p className="mb-3 max-w-3xl text-sm text-slate-700" data-testid="workflow-description">{w.definition.description || "No description yet."}</p>
      {!w.archived && w.model.steps.length > 0 && (
        <p className="mb-3 text-sm text-slate-600 [overflow-wrap:anywhere]" data-testid="workflow-own-models">
          {w.model.steps.length === 1 ? "One step has its own model" : `${w.model.steps.length} steps have their own model`}: {w.model.steps.map((s: ModelRef & { id: string }) => `${s.id} (${modelName(s, all)})`).join(", ")}.{" "}
          <AsyncButton variant="link" className="h-auto px-0" data-testid="workflow-one-model" onClick={() => runWith(w.model.chosen, true)}>Use one model for every step</AsyncButton>
        </p>
      )}
      {!w.archived && <div className="mb-5"><ReadyLine key={JSON.stringify(w.definition)} workflow={w.name} /></div>}
      <ErrorBox error={error} />

      <Card className="mb-5" data-testid="workflow-steps">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">What it does</h2>
        <div className="text-sm"><StepList steps={stepsInWords(w.definition)} /></div>
        {!w.archived && <div className="mt-4" data-testid="workflow-change"><Assistant place={`workflow:${w.name}`} variant="inline" designing={w.name} placeholder="Change this workflow, ask about it, or say what to do next time…" /></div>}
      </Card>

      {!w.archived && <WorkflowNotes workflow={w.name} learns={w.definition.learn === true} />}

      <Card className="mb-5" data-testid="workflow-asks">
        <h2 className="mb-2 text-sm font-semibold text-slate-700">What it asks you for</h2>
        {fields.length === 0 ? <p className="text-sm text-slate-600">Nothing. Press Run and it starts.</p> : (
          <ul className="space-y-1.5 text-sm">
            {fields.map((f) => (
              <li key={f.path} data-testid={`workflow-asks-${f.path}`}>
                <span className="font-medium">{f.label}</span>
                <span className="text-slate-500">{f.has_default && f.default !== "" ? ", already filled in" : f.required || !f.declared ? "" : ", optional"}</span>
                {f.description && <span className="block text-xs text-slate-500">{f.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {last && (
        <Card className="mb-5" data-testid="workflow-last">
          <h2 className="mb-2 text-sm font-semibold text-slate-700">Last time</h2>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Status value={last.status} />
            <span className="text-slate-600">{new Date(last.created_at).toLocaleString()}</span>
            <a className="text-primary underline" href={`#/runs/${last.id}/full`}>{last.status === "completed" ? "Read the result" : last.status === "waiting_gate" ? "Answer it" : "Open it"}</a>
          </div>
        </Card>
      )}

      {!w.archived && (alone || Object.keys(values).length > 0) && (
        <Card className="mb-5"><ScheduleThis workflow={w.name} inputs={values} title="Run it by itself" /></Card>
      )}
    </div>
  );
}
