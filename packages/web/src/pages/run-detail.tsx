import { useCallback, useEffect, useRef, useState } from "react";
import { agentName, api, get, pretty, tokenCount, usd } from "../api";
import { Assistant } from "../assistant";
import { askHere, explainRunQuestion, explainStepQuestion, whatWentWrong } from "../explain-run";
import { AsyncButton, ConfirmDeleteRuns, ErrorBox, go, readDraft, removeDraft, Status, TrashButton, writeDraft } from "../ui";
import { SHOW_BUDGETS, SHOW_COST } from "../features";
import { GateCard } from "./gates";
import { Preview, rawPromptBoundary, TextSection } from "../text-view";
import { JsonCode } from "../json-editor";
import { Replay } from "./replay";
import { ModelSelect } from "../designer/panel";
import { RunDiagram } from "../run-diagram";
import { previewText } from "../reading";
import { describeInputsOf, getPath, mergeInputs } from "../run-inputs";
import { usePolling, useReveal } from "../polling";
import { ScheduleThis } from "../when-picker";
import { askFirst, startRun } from "../start-run";
import { hashQuery } from "../ui";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { Card } from "../components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";


// `STATUS_COLOR`'s 100-step fill is invisible at 6 px, so the tab dot uses a solid step of the same family.
const STEP_DOT: Record<string, string> = {
  pending: "bg-slate-300", running: "bg-blue-500", waiting_gate: "bg-amber-500",
  paused: "bg-purple-500", interrupted: "bg-purple-500", completed: "bg-green-600",
  failed: "bg-red-600", cancelled: "bg-slate-400", reverting: "bg-orange-500", reverted: "bg-orange-500",
};

// Tab for steps with no attempt yet; not an attempt id.
const PENDING_TAB = "pending";

const FINISHED = ["completed", "failed", "reverted", "cancelled"];
// Only applicable actions are drawn; mirrors the engine (`resumeRun` accepts paused/interrupted/failed, never cancelled;
// `requestCancel` refuses a terminal run).
const ACTIONS = {
  pause: ["pending", "running", "waiting_gate"],
  resume: ["paused", "interrupted", "failed"],
  cancel: ["pending", "running", "waiting_gate", "paused", "interrupted"],
  rerun: FINISHED,
  delete: FINISHED,
} as const;
const CONTEXT_ERROR = /context (window|length|limit)|prompt is too long|too many tokens|maximum context|input (is )?too long|exceeds? (the )?(model'?s? )?(maximum )?context/i;
// The model or its account was refused (typically a step on "CLI default", which passes no `-m`), not the task.
const MODEL_AUTH_ERROR = /personal access token|third-party user token|invalid[_ ]?api[_ ]?key|no api key|api key|unauthorized|not authorized|authentication|not authenticated|please (sign|log) in|sign[- ]?in required|\b(401|403)\b/i;
// Run statuses in which an unfinished step may be changed before resuming (STOPPED_RUN in ops.ts).
const STOPPED = ["failed", "paused", "interrupted", "waiting_gate"];

const IN_LABEL: Record<string, string> = { prompt: "Input: prompt sent to the agent", stdin: "Input: sent to the script", gate_question: "Input: what you were asked" };
const preview = (t: string | null | undefined, max = 420) => (!t ? "" : t.length > max ? t.slice(0, max) + " …" : t);
// The author's prompt without the part chief appends for every agent.
const ownPrompt = (t: string | null | undefined, at?: number | null) => {
  const text = t ?? "";
  const cut = at != null && at > 0 && at < text.length ? at : rawPromptBoundary(text) ?? 0;
  return cut > 0 ? text.slice(0, cut) : text;
};

/**
 * 25.5: a person sees a finished or waiting run with this closed. Playwright leaves it open, so the cases that read the
 * steps find them; `sessionStorage['chief-run-fold']='closed'` shows the person's view (as the block panel does, 23.2).
 */
function foldStartsOpen(): boolean {
  try { if (sessionStorage.getItem("chief-run-fold") === "closed") return false; } catch { /* storage off */ }
  return typeof navigator !== "undefined" && navigator.webdriver;
}

async function streamEvents(runId: number, after: number, onEvent: (e: any) => void, signal: AbortSignal) {
  const res = await fetch(`/api/runs/${runId}/events?after=${after}`, { signal, headers: { Accept: "text/event-stream" } });
  if (!res.ok || !res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const name = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (name === "end") return;
      if (data) { try { onEvent(JSON.parse(data)); } catch { /* ignore malformed */ } }
    }
  }
}

/**
 * A completed run's result: the latest output of each top-level step with no outgoing edge. A run that ends on a question
 * has the work before it as its result, not the answer that was given. The same rule as `runResults` on the server.
 */
function resultSteps(def: any, roots: any[]): any[] {
  const nodes: any[] = def?.nodes ?? [], edges: any[] = def?.edges ?? [], seen = new Set<string>();
  const latest = (id: string) => roots.findLast((n) => n.node_id === id && n.phase === "forward" && n.status === "completed" && n.output != null);
  const work = (id: string): any[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    if (nodes.find((n) => n.id === id)?.type !== "gate") return [latest(id)].filter(Boolean);
    return edges.filter((e) => e?.to === id).flatMap((e) => work(e.from));
  };
  return nodes.filter((n) => !edges.some((e) => e?.from === n.id)).flatMap((n) => {
    const found = work(n.id);
    return found.length ? found : [latest(n.id)].filter(Boolean);
  });
}

export function RunDetail({ id, panel = false }: { id: number; panel?: boolean }) {
  const [d, setD] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // `undefined` until the person chooses; the page decides until then (`openId`, 16.2).
  const [open, setOpen] = useState<number | null | undefined>(undefined);
  const [defaultAdapter, setDefaultAdapter] = useState("claude-code");
  const [openPending, setOpenPending] = useState<string | null>(null);
  const reveal = useReveal();
  useEffect(() => { get("/api/meta").then((m) => m?.default_adapter && setDefaultAdapter(m.default_adapter)).catch(() => {}); }, []);

  const [confirmDelete, setConfirmDelete] = useState(false);
  // Resume normally adopts the designer's newer prompt/model for unfinished steps; this keeps the run's own.
  const [keepOwn, setKeepOwn] = useState(false);
  const [streamKey, setStreamKey] = useState(0);
  // `undefined` until the person opens or closes "How it ran"; the run's state decides until then (25.5).
  const [how, setHow] = useState<boolean | undefined>(() => (foldStartsOpen() ? true : undefined));
  // Step tab in view, by attempt id (a rerun makes a second attempt of a step). Declared with the other hooks, above
  // the `if (!d) return`: a hook after an early return is React error #310.
  const [stepTab, setStepTab] = useState<string>("");
  const lastEvent = useRef(0);

  const load = useCallback(() => get(`/api/runs/${id}`).then(setD).catch((e) => setError(e.message)), [id]);

  // `#/runs/7/full?step=draft` opens that step once the run has loaded.
  const wantStep = useRef<string | null>(hashQuery().get("step"));
  const openStepRef = useRef<((nodeId: string) => void) | null>(null);
  const loaded = !!d;
  useEffect(() => {
    if (!loaded || !wantStep.current) return;
    const step = wantStep.current;
    wantStep.current = null;
    openStepRef.current?.(step);
  }, [loaded]);
  // The same link followed from this page itself changes only the address.
  useEffect(() => {
    const on = () => { const step = hashQuery().get("step"); if (step) openStepRef.current?.(step); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    let pending: ReturnType<typeof setTimeout> | undefined;
    load();
    streamEvents(id, lastEvent.current, (e) => {
      lastEvent.current = Math.max(lastEvent.current, e.id);
      clearTimeout(pending);
      pending = setTimeout(load, 60);
    }, ctl.signal).then(load).catch(() => {});
    return () => { ctl.abort(); clearTimeout(pending); };
  }, [id, load, streamKey]);

  // Also poll, and refetch on focus: a stopped run emits no events, and a live stream can silently end (15.23).
  const stopped = !!d && STOPPED.includes(d.run.status);
  const look = useCallback(() => { if (document.visibilityState === "visible") void load(); }, [load]);
  useEffect(() => {
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("chief:run-updated", look);
    return () => { window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); window.removeEventListener("chief:run-updated", look); };
  }, [look]);
  usePolling(look, stopped ? 3000 : 10_000);

  // The reload is not awaited: a big run's record can take seconds and the button would look stuck (15.23).
  const act = async (action: string, body?: unknown) => {
    setError(null);
    try {
      await api("POST", `/api/runs/${id}/${action}`, body);
    } catch (e: any) {
      setError(e.message);
      return;
    }
    void load();
    setStreamKey((k) => k + 1);
  };

  // A new run with this run's inputs; `from` starts at that step and reuses this run's earlier results.
  const rerun = async (from?: string) => {
    setError(null);
    const reused = from ? rerunFrom.slice(0, rerunFrom.indexOf(from)) : [];
    try { await askFirst(run.workflow_name, async () => { const r = await api("POST", `/api/runs/${id}/rerun`, from ? { from } : {}); go(`/runs/${r.run.id}`); }, reused); }
    catch (e: any) { setError(e.message); }
  };
  const [rerunMenu, setRerunMenu] = useState(false);

  if (!d) return <div className="p-6"><ErrorBox error={error} />Loading…</div>;
  const { run } = d;
  const s: string = run.status;
  const waiting = d.gates.filter((g: any) => g.status === "waiting");
  // Gates render inside their step's row; only stepless ones (a budget stop) go above the steps.
  const stepIds = new Set(d.node_runs.map((n: any) => n.id));
  const gatesOf = (nodeRunId: number) => waiting.filter((g: any) => g.node_run_id === nodeRunId);
  const loose = waiting.filter((g: any) => g.node_run_id == null || !stepIds.has(g.node_run_id));
  const inSteps = waiting.filter((g: any) => !loose.includes(g));
  // Waiting that needs no answer (Phase 17): a wait step, or a sub-workflow step waiting in its own run.
  const forYou = inSteps.filter((g: any) => g.reason !== "wait");
  const onClock = inSteps.filter((g: any) => g.reason === "wait");
  const onRuns = d.node_runs.filter((n: any) => n.node_type === "workflow" && n.status === "waiting_gate" && n.state?.run_id != null);
  const answered = () => { load(); setStreamKey((k) => k + 1); };
  const children = (parentId: number) => d.node_runs.filter((n: any) => n.parent_node_run_id === parentId);
  const roots = d.node_runs.filter((n: any) => n.parent_node_run_id == null);
  // The top-level attempt a nested one (for-each item, loop round) belongs to: its gates show in that tab (16.8).
  const byId = new Map<number, any>(d.node_runs.map((n: any) => [n.id, n]));
  const rootOf = (nodeRunId: number | null | undefined): any => {
    let n = nodeRunId == null ? undefined : byId.get(nodeRunId);
    while (n?.parent_node_run_id != null && byId.has(n.parent_node_run_id)) n = byId.get(n.parent_node_run_id);
    return n;
  };
  const asks = (root: any) => waiting.some((g: any) => rootOf(g.node_run_id)?.id === root.id);
  const inLoop = (n: any) => n.parent_node_run_id != null && byId.get(n.parent_node_run_id)?.node_type === "loop";
  const inWait = (n: any) => n.parent_node_run_id != null && byId.get(n.parent_node_run_id)?.node_type === "wait";
  const place = (n: any) => (n.item_index == null ? "" : inLoop(n) ? ` · round ${n.item_index + 1}` : inWait(n) ? ` · check ${n.item_index + 1}` : `[${n.item_index}]`);

  const notStarted = (run.definition?.nodes ?? []).filter((d: any) => !roots.some((n: any) => n.node_id === d.id));
  // The step in the current workflow, when it changed after the run started.
  const currentStep = (nodeId: string) => {
    if (!d.current) return null;
    const step = defOf(d.current.nodes, nodeId);
    return step?.type === "agent" ? { version: d.current.version, prompt: step.prompt ?? "", model: step.model ?? null } : null;
  };
  // For a for-each, its inner step.
  const stepDef = (n: any) => defOf(run.definition?.nodes, n.node_id);
  const stepAdapter = (n: any) => stepDef(n)?.agent ?? run.definition?.agent ?? defaultAdapter;
  // Unfinished agent steps whose prompt/model differ in the current workflow: a run keeps the version it started with.
  const outdated: { id: string; patch: { prompt?: string; model?: string | null } }[] = !STOPPED.includes(s) || !d.current ? [] : stepsWithin(run.definition?.nodes).flatMap(({ def, top }) => {
    const mine = def.type === "for-each" ? def.node : def;
    const cur = currentStep(def.id);
    const latest = roots.filter((n: any) => n.node_id === top && n.phase === "forward").sort((a: any, b: any) => b.id - a.id)[0];
    if (!cur || mine?.type !== "agent" || latest?.status === "completed") return [];
    const patch: { prompt?: string; model?: string | null } = {};
    if (cur.prompt && cur.prompt !== (mine.prompt ?? "")) patch.prompt = cur.prompt;
    if ((cur.model ?? null) !== (mine.model ?? null)) patch.model = cur.model;
    return Object.keys(patch).length ? [{ id: def.id, patch }] : [];
  });
  // Unless `keepOwn`, unfinished steps are first brought up to the workflow's current version.
  const resume = async () => {
    setError(null);
    if (!keepOwn) {
      try { for (const o of outdated) await api("POST", `/api/runs/${id}/steps/${encodeURIComponent(o.id)}`, o.patch); }
      catch (e: any) { setError(`The steps could not be brought up to version ${d.current?.version}, so the run was not resumed: ${e.message}`); await load(); return; }
    }
    await act("resume");
  };
  // 20.6: the run's copy of the repository in the person's editor; what they change is told to the step on Resume.
  const openFolder = async () => {
    setError(null);
    try { setOpened((await api("POST", `/api/runs/${id}/open-folder`)).with); }
    catch (e: any) { setError(e.message); }
  };
  const shows = (name: keyof typeof ACTIONS) => (ACTIONS[name] as readonly string[]).includes(s);
  // Default tab (16.2): asking, then running, then latest failed (not superseded), then the LAST completed.
  const superseded = (n: any) => roots.some((m: any) => m.node_id === n.node_id && m.phase === n.phase && m.id > n.id);
  const needsYou = roots.find((n: any) => asks(n))
    ?? roots.find((n: any) => n.status === "running")
    ?? roots.findLast((n: any) => n.status === "failed" && !superseded(n))
    ?? roots.findLast((n: any) => n.status === "completed")
    ?? roots[roots.length - 1];
  // Falls back only when the chosen tab no longer names an attempt; PENDING_TAB is always valid (E15.93-1).
  const shownTab = stepTab === PENDING_TAB ? PENDING_TAB : roots.some((n: any) => String(n.id) === stepTab) ? stepTab : needsYou ? String(needsYou.id) : "";
  const waitingElsewhere = roots.filter((n: any) => String(n.id) !== shownTab && asks(n));
  const selectStep = (nodeRunId: number | string) => setStepTab(String(nodeRunId));
  // Until the person chooses, the step in view opens when it has output to read (16.2).
  const inView = roots.find((n: any) => String(n.id) === shownTab);
  const openId: number | null = open !== undefined ? open : inView && inView.output != null ? inView.id : null;
  const results: any[] = s === "completed" ? resultSteps(run.definition, roots) : [];

  const usedInputs = mergeInputs(run.definition?.inputs, run.inputs);
  const usedFields = describeInputsOf(run.definition);
  const openStep = (nodeId: string) => {
    setHow(true);
    const latest = roots.filter((n: any) => n.node_id === nodeId && n.phase === "forward").sort((a: any, b: any) => b.id - a.id)[0];
    // A nested step (loop/for-each): its newest attempt, in its top-level step's tab.
    const inner = latest ? null : (d.node_runs as any[]).filter((n: any) => n.node_id === nodeId && n.parent_node_run_id != null && n.phase === "forward").sort((a: any, b: any) => b.id - a.id)[0];
    if (inner) { const top = rootOf(inner.id); if (top) selectStep(top.id); setOpen(inner.id); reveal(`node-run-${inner.id}`); return; }
    const target = latest ? `node-run-${latest.id}` : `pending-step-${nodeId}`;
    // Select the tab first: the row exists only inside it.
    if (latest) { selectStep(latest.id); setOpen(latest.id); } else { setStepTab(PENDING_TAB); setOpenPending(nodeId); }
    reveal(target);
  };
  openStepRef.current = openStep;
  // Steps with results, in workflow order: where a partial rerun can start (the first one is a full rerun).
  const rerunFrom = ((): string[] => {
    const done = new Set((d.node_runs as any[]).filter((n: any) => n.status === "completed").map((n: any) => n.node_id));
    return (run.definition?.nodes ?? []).map((n: any) => String(n.id)).filter((id: string) => done.has(id));
  })();
  const changeable = (n: any) => (n.parent_node_run_id == null || inLoop(n) || inWait(n)) && n.phase === "forward" && n.status !== "completed" && STOPPED.includes(s) && stepDef(n)?.type === "agent";
  // Other unfinished agent steps with no model of their own: a model chosen for a refused step can go to them too.
  const unsetModelSteps = (n: any) => (run.definition?.nodes ?? [])
    .filter((def: any) => {
      const inner = def.type === "for-each" ? def.node : def;
      return inner?.type === "agent" && def.id !== n.node_id && !inner.model;
    })
    .map((def: any) => def.id as string)
    .filter((nodeId: string) => !(d.node_runs as any[]).some((r: any) => r.node_id === nodeId && r.status === "completed"));

  const asked = [...loose, ...forYou];
  // 26.1: steps that ran on the backup model, one line per pair of models.
  const onBackup = new Map<string, { from: any; to: any; steps: Set<string> }>();
  for (const n of d.node_runs as any[]) {
    const sw = n.state?.switched;
    if (!sw) continue;
    const key = JSON.stringify([sw.from, sw.to]);
    const line = onBackup.get(key) ?? { from: sw.from, to: sw.to, steps: new Set<string>() };
    line.steps.add(n.node_id);
    onBackup.set(key, line);
  }
  const modelWords = (m: any) => `${agentName(m.agent)}${m.model ? ` with ${m.model}` : "'s default model"}`;
  const captured = [
    ...(run.error && s === "failed" ? [{ label: "The run", text: String(run.error) }] : []),
    ...d.node_runs.filter((n: any) => n.status === "failed" && n.error).map((n: any) => ({ label: `Step ${n.node_id}`, text: String(n.error) })),
  ];
  // Explained by itself only when Chief has no answer of its own, and not for a failure from long ago.
  const explain = s === "failed" && !d.fix && captured.length > 0 && Date.now() - Date.parse(run.finished_at ?? run.created_at) < 24 * 60 * 60_000 ? whatWentWrong(id, captured) : null;
  // One box a run: beside the error when there is one, else at the foot of the page.
  const talk = <Assistant place={`run:${id}`} variant="inline" runId={id} explain={explain} stopped={shows("resume") ? { resume: () => act("resume"), moved: () => { void load(); setStreamKey((k) => k + 1); } } : null} placeholder="Ask about this run, or say what to do next time…" />;
  const howOpen = how ?? !(s === "completed" || asked.length > 0);
  const total = (run.definition?.nodes ?? []).length;
  const running = roots.findLast((n: any) => n.status === "running");
  const at = running ? (run.definition?.nodes ?? []).findIndex((x: any) => x.id === running.node_id) + 1 : 0;

  const row = (n: any, depth: number) => {
    const u = n.usage;
    return (
      <div key={n.id}>
        <Button variant="ghost" data-testid={`node-run-${n.id}`} data-node-id={n.node_id} data-status={n.status} data-phase={n.phase} data-item={n.item_index ?? ""} aria-expanded={openId === n.id} data-open={openId === n.id} title={openId === n.id ? "Hide the details" : "Show the full input and output"} className={`flex w-full items-center gap-3 border-l-4 border-t border-t-slate-100 px-3 py-2 text-left text-sm ${openId === n.id ? "border-l-primary bg-accent" : "border-l-transparent hover:bg-slate-50"}`} style={{ paddingLeft: 8 + depth * 24 }} onClick={() => setOpen(openId === n.id ? null : n.id)}>
          <span data-testid={`node-arrow-${n.id}`} aria-hidden="true" className={`w-3 shrink-0 text-xs ${openId === n.id ? "text-primary" : "text-slate-400"}`}>{openId === n.id ? "▾" : "▸"}</span>
          {/* On narrow screens the name shrinks and secondary columns hide, so the row cannot widen the window. */}
          <span className="w-24 shrink-0 truncate font-medium sm:w-40 md:w-64">
            {n.node_id}{place(n)}
            {n.state?.skipped && <span className="ml-2 rounded bg-slate-200 px-1.5 text-xs text-slate-700" data-testid={`node-skipped-${n.id}`} title="Its `when` was not true, so it did not run">skipped</span>}
            {n.node_type === "workflow" && n.state?.run_id != null && <span className="ml-2 text-xs text-primary underline" data-testid={`node-called-run-${n.id}`}>run #{n.state.run_id}</span>}
            {n.phase === "compensate" && <span className="ml-2 rounded bg-orange-100 px-1.5 text-xs text-orange-800">compensate</span>}
            {n.attempt > 1 && <span className="ml-2 text-xs text-slate-500">try {n.attempt}</span>}
          </span>
          <span className="hidden w-14 shrink-0 text-xs text-slate-500 sm:block">{n.node_type}</span>
          <Status value={n.status} />
          <span className="mono ml-auto min-w-0 truncate text-xs text-slate-600" data-testid={`node-usage-${n.id}`}>
            {[u ? `${u.input_tokens + u.cache_read_tokens + u.cache_write_tokens} in · ${u.output_tokens} out${SHOW_COST ? ` · ${usd(u.cost_usd)}` : ""}` : "", n.input?.est_tokens ? `prompt ~${n.input.est_tokens} tok` : ""].filter(Boolean).join(" · ")}
          </span>
          <span className="hidden w-16 shrink-0 text-right text-xs text-primary sm:block">{openId === n.id ? "Hide" : "Details"}</span>
        </Button>
        {openId !== n.id && (n.io?.input != null || n.output != null || n.error) && (
          <div data-testid={`node-io-${n.id}`} className="grid cursor-pointer grid-cols-1 gap-2 px-3 pb-2 text-xs sm:grid-cols-2" style={{ paddingLeft: 12 + depth * 24 }} onClick={() => setOpen(n.id)} title="Click for the full input and output">
            <div className="min-w-0">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-400">{IN_LABEL[n.io?.input_kind] ?? "Input"}</div>
              <Preview testid={`node-in-${n.id}`}>{preview(n.io?.input_kind === "prompt" ? ownPrompt(n.io?.input, n.io.appended_at) : n.io?.input) || "(nothing recorded)"}</Preview>
            </div>
            <div className="min-w-0">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-400">{n.error ? "Error" : n.node_type === "gate" ? "Answer → output" : "Output"}</div>
              {n.io?.reply && n.io.reply.length > 200 && <div data-testid={`node-reply-note-${n.id}`} className="mb-0.5 text-2xs text-amber-800">This step also wrote {n.io.reply.length} characters of text besides its result (click to read; later steps are given it too).</div>}
              <Preview testid={`node-out-${n.id}`} error={!!n.error} plain>{n.error ? preview(n.error) : n.output == null ? (n.status === "waiting_gate" ? (n.node_type === "wait" || n.node_type === "workflow" ? "(waiting)" : "(waiting for your answer)") : "(none yet)") : previewText(n.output)}</Preview>
            </div>
          </div>
        )}
        {openId !== n.id && changeable(n) && n.status === "failed" && (
          <div data-testid={`node-failed-help-${n.id}`} className="px-3 pb-2 text-xs text-red-800" style={{ paddingLeft: 12 + depth * 24 }}>
            {CONTEXT_ERROR.test(n.error ?? "")
              ? "This step ran out of room in the model's context window. "
              : MODEL_AUTH_ERROR.test(n.error ?? "")
                ? "This step's model or account was refused — a step left on the CLI's default model uses whatever that CLI is configured with, and that can need an account this machine is not signed in to. "
                : "This step failed. "}
            <Button variant="link" className="h-auto px-0" type="button" data-testid={`fix-step-${n.id}`} onClick={() => askHere(explainStepQuestion(id, n.node_id, n.error ?? ""))}>Fix this step</Button>
            {". "}
            <Button variant="link" className="h-auto px-0" type="button" onClick={() => setOpen(n.id)}>Change its model</Button>
            , then press Resume: only this step and the ones after it run again.
          </div>
        )}
        {/* A question for the person is at the top of the page (25.5); a wait shows its next check here. */}
        {gatesOf(n.id).map((g: any) => (
          <div key={g.id} data-testid={`node-gate-${n.id}`} className="px-3 pb-3 text-xs text-amber-800" style={{ paddingLeft: 12 + depth * 24 }}>
            {g.reason === "wait" ? <GateCard gate={g} onAnswered={answered} /> : "Waiting for your answer, at the top of this page."}
          </div>
        ))}
        {openId === n.id && (
          <div data-testid="node-details" data-for={n.node_id} className="border-l-4 border-l-primary bg-accent/40 px-4 py-3 text-xs" style={{ paddingLeft: 16 + depth * 24 }}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-primary" data-testid="node-details-title">Details of {n.node_id}{place(n)} <span className="font-normal text-slate-600">({n.node_type}, {String(n.status).replace("_", " ")})</span></span>
              <Button variant="outline" data-testid="node-details-hide"  onClick={() => setOpen(null)}>Hide details</Button>
            </div>
            {n.error && (
              <div className="mb-2">
                <div className="whitespace-pre-wrap text-red-700" data-testid="node-error">{n.error}</div>
                {n.status === "failed" && <Button variant="link" className="mt-1 h-auto px-0" type="button" data-testid={`fix-step-${n.id}`} onClick={() => askHere(explainStepQuestion(id, n.node_id, n.error))}>Fix this step</Button>}
              </div>
            )}
            {n.node_type === "workflow" && n.state?.run_id != null && (
              <p className="mb-2 text-sm" data-testid="node-called-run">This step is a run of its own: <a className="text-primary underline" href={`#/runs/${n.state.run_id}`}>open run #{n.state.run_id}</a>. Its gates, steps and record are there.</p>
            )}
            {changeable(n) && (
              <StepEditor runId={id} nodeId={n.node_id} def={stepDef(n)} adapter={stepAdapter(n)} status={n.status} error={n.error} onSaved={load} current={currentStep(n.node_id)}
                unsetModelSteps={unsetModelSteps(n)} />
            )}
            <TextSection label="Output (the result that is passed on)" text={n.output == null ? null : pretty(n.output)} testid="node-output" markdown={typeof n.output === "string"}
              download={`run-${id}-${n.node_id}${n.item_index != null ? `-${n.item_index}` : ""}.md`} />
            {Array.isArray(n.state?.files) && n.state.files.length > 0 && (
              <div className="mb-3" data-testid="node-files">
                <div className="label">Files this step made <span className="font-normal normal-case text-slate-500">— kept by Chief, also after the run's folder is gone</span></div>
                <ul className="text-sm">
                  {n.state.files.map((f: any) => (
                    <li key={f.path} className="flex items-baseline gap-2">
                      <a className="mono text-primary underline" data-testid={`node-file-${f.path}`} href={`/api/runs/${id}/files/${n.id}?path=${encodeURIComponent(f.path)}`} download>{f.path}</a>
                      <span className="text-xs text-slate-500">{f.size < 1024 ? `${f.size} B` : `${Math.round(f.size / 1024)} KB`}</span>
                    </li>
                  ))}
                </ul>
                {Array.isArray(n.state.files_skipped) && n.state.files_skipped.length > 0 && <p className="text-xs text-slate-500" data-testid="node-files-skipped">Not kept (too large, or past 50 files): {n.state.files_skipped.join(", ")}</p>}
              </div>
            )}
            {n.io?.reply && <TextSection label="Text the step wrote besides its result" text={n.io.reply} testid="node-reply" markdown />}
            {n.io?.answer && <TextSection label="Your answer" text={n.io.answer} testid="node-answer" />}
            {/* Input is folded while there is output to read (16.2). */}
            <details data-testid="node-input-fold" open={n.output == null ? true : undefined} className="mb-3">
              <summary data-testid="node-input-toggle" className="cursor-pointer select-none text-xs font-semibold text-slate-600">Input <span className="font-normal text-slate-500">— what this step was given</span></summary>
              <div className="mt-2">
                <TextSection label={IN_LABEL[n.io?.input_kind] ?? "Input"} text={n.io?.input} testid="node-input" markdown={n.io?.input_kind === "prompt"} empty="(nothing recorded)"
                  appendedAt={n.io?.input_kind === "prompt" ? n.io.appended_at ?? rawPromptBoundary(n.io.input ?? "") : null} />
              </div>
            </details>
            {n.session_id && <div className="text-slate-500">session {n.session_id}{u?.model ? ` · ${u.model}` : ""}{u ? ` · ${u.invocations} invocation${u.invocations === 1 ? "" : "s"}` : ""}</div>}
          </div>
        )}
        {n.phase === "forward" && n.node_type !== "loop" && children(n.id).map((c: any) => row(c, depth + 1))}
        {/* A loop's attempts grouped by round (16.8). */}
        {n.phase === "forward" && n.node_type === "loop" && [...new Set<number>(children(n.id).map((c: any) => c.item_index ?? 0))].sort((a, b) => a - b).map((round) => (
          <div key={round} data-testid={`loop-round-${n.id}-${round + 1}`} className="border-t border-slate-200">
            <div className="px-3 pt-2 text-2xs font-semibold uppercase tracking-wide text-slate-500" style={{ paddingLeft: 12 + (depth + 1) * 24 }}>Round {round + 1}</div>
            {children(n.id).filter((c: any) => (c.item_index ?? 0) === round).map((c: any) => row(c, depth + 1))}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className={panel ? "px-5 py-4" : "page-width py-6"} data-testid={panel ? "run-panel-body" : "page-column"}>
      {!panel && <a href="#/runs?tab=runs" className="text-sm text-primary underline">← All runs</a>}
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold" data-testid="run-title">Run #{run.id} · {run.workflow_name} v{run.workflow_version}</h1>
        <Status value={s} testid="run-status" />
        {run.queued === 1 && s === "pending" && (d.queued_for?.kind === "max-concurrent"
          ? <span className="text-xs text-slate-600" data-testid="run-queued" data-for="max-concurrent"
              title={`This workflow allows ${d.queued_for.limit} run${d.queued_for.limit === 1 ? "" : "s"} at a time (Runs of this workflow at once), and a run waiting at a gate keeps its slot. This one starts when one of them ends.`}>
              queued: waits for a slot of this workflow ({d.queued_for.open.map((i: number) => `#${i}`).join(", ")} open)
            </span>
          : <span className="text-xs text-slate-600" data-testid="run-queued" data-for="max-runs" title="Other runs are being driven; this one starts when one of them ends (Settings › Runs at once)">queued</span>)}
        {run.caller_run_id != null && <a className="text-xs text-primary underline" data-testid="run-caller" href={`#/runs/${run.caller_run_id}`}>started by run #{run.caller_run_id}</a>}
        {run.worktree?.branch && <span className="mono text-xs text-slate-600" data-testid="run-branch" title={`This run works in its own copy of ${run.worktree.repo}: ${run.worktree.dir}`}>branch {run.worktree.branch}</span>}
        <span className="mono whitespace-nowrap text-sm text-slate-600" data-testid="run-totals">
          {tokenCount(run.tokens_in)} tokens in · {tokenCount(run.tokens_out)} tokens out{SHOW_COST ? ` · ${usd(run.cost_usd)}` : ""}{SHOW_BUDGETS && d.budget?.["max-usd"] ? ` of ${usd(d.budget["max-usd"])}` : ""}
        </span>
        <div className="flex flex-wrap gap-2 sm:ml-auto" data-testid="run-actions" data-state={s}>
          {shows("pause") && <AsyncButton data-testid="btn-pause" variant="outline" disabled={run.requested_action === "pause"} onClick={() => act("pause")}>{run.requested_action === "pause" ? "Pausing…" : "Pause"}</AsyncButton>}
          {shows("resume") && <AsyncButton data-testid="btn-resume" variant="outline" onClick={() => askFirst(run.workflow_name, resume, rerunFrom)}>Resume</AsyncButton>}
          {s === "failed" && run.worktree?.dir && <AsyncButton data-testid="btn-open-folder" variant="outline" title={`Open this run's copy of the repository (${run.worktree.dir}) in your editor`} onClick={openFolder}>Open the folder</AsyncButton>}
          {shows("rerun") && (
            <span className="relative">
              <AsyncButton data-testid="btn-rerun" variant="outline" disabled={run.workflow_archived} title={run.workflow_archived ? "Its workflow is not on your list: keep it first, then run it again" : "Start a new run of this workflow with the inputs this run ran with. This run stays as it is"} onClick={() => void rerun()}>Run again — new run</AsyncButton>
              {rerunFrom.length > 1 && !run.workflow_archived && (
                <>
                  <Button variant="outline" type="button" data-testid="btn-rerun-menu" aria-label="Run again from a step" aria-expanded={rerunMenu}
                    className="ml-1 h-9 px-1.5" onClick={() => setRerunMenu((v) => !v)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 6.5l4 4 4-4" /></svg>
                  </Button>
                  {rerunMenu && (
                    <div data-testid="rerun-menu" className="absolute right-0 top-full z-30 mt-1 w-80 rounded-md border border-border bg-surface p-1 shadow-lg">
                      <div className="px-2 py-1 text-2xs text-slate-500">Run again from a step: the steps before it keep the results they returned in this run and are not run again.</div>
                      {rerunFrom.slice(1).map((nodeId: string) => (
                        <Button key={nodeId} variant="ghost" type="button" data-testid={`rerun-from-${nodeId}`}
                          className="h-auto w-full justify-start px-2 py-1.5 text-left text-xs"
                          onClick={() => { setRerunMenu(false); void rerun(nodeId); }}>
                          <span className="min-w-0 flex-1 truncate">from <b>{nodeId}</b></span>
                          <span className="shrink-0 text-2xs text-slate-500">after {rerunFrom.slice(0, rerunFrom.indexOf(nodeId)).join(", ")}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </span>
          )}
          {shows("cancel") && <AsyncButton data-testid="btn-cancel" variant="destructive" disabled={run.requested_action === "cancel"} onClick={() => act("cancel")}>{run.requested_action === "cancel" ? "Cancelling…" : "Cancel"}</AsyncButton>}
          {shows("delete") && <TrashButton testid="btn-delete-run" label="Delete this run" onClick={() => setConfirmDelete(true)} />}
          {/* No actions while a revert is in flight. */}
          {s === "reverting" && <span className="self-center text-sm text-slate-500" data-testid="run-reverting">Undoing this run's side effects…</span>}
        </div>
        {confirmDelete && <ConfirmDeleteRuns ids={[run.id]} onClose={() => setConfirmDelete(false)} onDone={() => go("/runs?tab=runs")} />}
      </div>
      {d.fix && (
        <div data-testid="run-fix" className="mb-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <p className="[overflow-wrap:anywhere]">{d.fix.text}{d.fix.command && <> <code className="mono" data-testid="run-fix-command">{d.fix.command}</code></>}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {d.fix.other && <AsyncButton data-testid="run-fix-switch" variant="default" className="h-auto whitespace-normal py-2" onClick={async () => { setError(null); try { await api("POST", `/api/runs/${id}/switch`); } catch (e: any) { setError(e.message); return; } await act("resume"); }}>{d.fix.other.label}</AsyncButton>}
            {d.fix.href
              ? <Button asChild variant="default"><a data-testid="run-fix-go" href={d.fix.href}>{d.fix.label}</a></Button>
              : d.fix.action === "other-values" && !run.workflow_archived
                ? <AsyncButton data-testid="run-fix-go" variant="default" onClick={async () => { setError(null); try { await startRun({ workflow: run.workflow_name, inputs: usedInputs }); } catch (e: any) { setError(e.message); } }}>{d.fix.label}</AsyncButton>
                : d.fix.action === "allow"
                  ? <AsyncButton data-testid="run-fix-go" variant={d.fix.other ? "outline" : "default"} className="h-auto whitespace-normal py-2" onClick={async () => { setError(null); try { await api("POST", `/api/workflows/${encodeURIComponent(run.workflow_name)}/access`, { allow: d.fix.allow }); } catch (e: any) { setError(e.message); return; } await resume(); }}>{d.fix.label}</AsyncButton>
                  : <AsyncButton data-testid="run-fix-go" variant="default" onClick={() => askFirst(run.workflow_name, resume, rerunFrom)}>Try again</AsyncButton>}
          </div>
        </div>
      )}
      {[...onBackup.values()].map((l) => (
        <p key={[...l.steps].join()} data-testid="run-on-backup" className="mb-3 text-sm text-slate-700">{modelWords(l.from)} was refused, so {l.steps.size === 1 ? "step" : "steps"} <b>{[...l.steps].join(", ")}</b> ran on your backup: {modelWords(l.to)}.</p>
      ))}
      <ErrorBox error={error ?? (run.error && s === "failed" ? run.error : null)} testid="run-error" />
      {captured.length > 0 && (
        <div className="mb-5">
          <Button variant="link" className="mb-2 h-auto px-0" type="button" data-testid="run-explain" onClick={() => askHere(explainRunQuestion(id, captured))}>Fix it for me</Button>
          {talk}
        </div>
      )}
      {opened && s === "failed" && <p className="mb-3 text-sm text-slate-700" data-testid="folder-opened">Opened with <span className="mono">{opened}</span>. Change what the step needs there, then press Resume: the step that runs again is told what you changed.</p>}

      {outdated.length > 0 && (
        <div data-testid="run-outdated" className="mb-4 flex flex-wrap items-center gap-2 rounded border border-border bg-accent px-3 py-2 text-sm text-primary">
          {keepOwn
            ? <span>Resume will run {outdated.length === 1 ? "step" : "steps"} <b>{outdated.map((o) => o.id).join(", ")}</b> as {outdated.length === 1 ? "it was" : "they were"} when this run started (version {run.workflow_version}), not as changed in the designer since (version {d.current.version}).</span>
            : <span>{outdated.length === 1 ? "Step" : "Steps"} <b>{outdated.map((o) => o.id).join(", ")}</b> {outdated.length === 1 ? "was" : "were"} changed in the designer since this run started. <b>Resume will use the new version</b> (version {d.current.version}) for {outdated.length === 1 ? "it" : "them"}. Completed steps keep their results.</span>}
          <Button variant="outline" type="button" data-testid="run-keep-own"  onClick={() => setKeepOwn(!keepOwn)}>{keepOwn ? `Use version ${d.current.version} instead` : "Keep this run's version"}</Button>
        </div>
      )}
      {/* The question first: it is what a waiting run is opened for (25.5). */}
      {asked.length > 0 && (
        <div data-testid="gate-notice" className="mb-5">
          <p className="mb-2 text-sm text-slate-700">This run is waiting for your answer{forYou.length > 0 && <> at {forYou.length === 1 ? "step" : "steps"} <b>{forYou.map((g: any) => g.node_id ?? "?").join(", ")}</b></>}.</p>
          {asked.map((g: any) => {
            const n = g.node_run_id == null ? undefined : byId.get(g.node_run_id);
            return <GateCard key={g.id} gate={g} onAnswered={answered} onChangeStep={g.reason === "needs_input" && n && changeable(n) ? () => openStep(n.node_id) : undefined} />;
          })}
        </div>
      )}
      {(s === "running" || s === "pending") && run.queued !== 1 && (
        <p data-testid="run-progress" role="status" className="mb-4 text-sm text-slate-700">{running ? <>Working on <b>{running.node_id}</b>{at > 0 && total > 1 ? `, step ${at} of ${total}` : ""}. The result appears here.</> : "Starting…"}</p>
      )}
      {forYou.length === 0 && (onClock.length > 0 || onRuns.length > 0) && (
        <div data-testid="wait-notice" className="mb-4 flex flex-wrap items-center gap-2 rounded border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-700">
          {onClock.length > 0 && <span>Waiting at <b>{onClock.map((g: any) => g.node_id ?? "?").join(", ")}</b>: Chief checks again by itself. Nothing is needed from you.</span>}
          {onRuns.length > 0 && <span>Waiting for {onRuns.map((n: any, i: number) => <span key={n.id}>{i ? ", " : ""}<a className="text-primary underline" data-testid={`wait-notice-run-${n.state.run_id}`} href={`#/runs/${n.state.run_id}`}>run #{n.state.run_id}</a></span>)}, which this run started. Open it to see what it is waiting for.</span>}
          {onClock.length > 0 && <Button variant="outline" size="sm" data-testid="wait-notice-go" onClick={() => { setHow(true); const g = onClock[0]; if (g?.node_run_id != null) selectStep(rootOf(g.node_run_id)?.id ?? g.node_run_id); reveal(`gate-${g.id}`); }}>Go to it</Button>}
        </div>
      )}
      {/* The run's result, one block per final step (16.2). */}
      {results.length > 0 && (
        <Card className="mb-5 [&>div:last-child]:mb-0" data-testid="run-result">
          {results.map((n: any) => (
            <TextSection key={n.id} label={results.length > 1 ? `Result · ${n.node_id}` : "Result"} text={pretty(n.output)} testid={`run-result-${n.node_id}`} markdown={typeof n.output === "string"}
              download={results.length > 1 ? `run-${id}-result-${n.node_id}.md` : `run-${id}-result.md`} />
          ))}
        </Card>
      )}
      {captured.length === 0 && <div className="mb-5">{talk}</div>}

      {d.side_effects.length > 0 && (
        <Card className="mb-5" data-testid="side-effects">
          <div className="label">Side effects</div>
          <ul className="text-sm">
            {d.side_effects.map((e: any) => (
              <li key={e.id} data-testid={`effect-${e.id}`}>
                <span className="font-medium">{e.kind}</span> {e.ref} {e.url && <a className="text-primary underline" href={e.url} target="_blank" rel="noreferrer">link</a>}
                {e.irreversible ? <span className="ml-2 rounded bg-red-100 px-1.5 text-xs text-red-800">irreversible</span> : null}
                {e.reverted_at ? <span className="ml-2 rounded bg-orange-100 px-1.5 text-xs text-orange-800">reverted</span> : null}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {s === "completed" && run.caller_run_id == null && (
        <Card className="mb-5" data-testid="run-next">
          {run.workflow_archived ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="min-w-0 flex-1"><b>{run.workflow_name}</b> is not on your list of workflows. Keep it to run it again, or on a schedule.</span>
              <AsyncButton data-testid="run-keep" variant="default" onClick={async () => {
                setError(null);
                try { await api("POST", `/api/workflows/${encodeURIComponent(run.workflow_name)}/unarchive`); window.dispatchEvent(new CustomEvent("chief:workflows")); await load(); }
                catch (e: any) { setError(e.message); }
              }}>Keep this workflow</AsyncButton>
            </div>
          ) : <ScheduleThis workflow={run.workflow_name} inputs={run.inputs ?? {}} title="Run this again by itself" />}
        </Card>
      )}

      <section data-testid="run-how" data-open={howOpen}>
        <Button variant="ghost" type="button" data-testid="run-how-toggle" aria-expanded={howOpen} className="mb-2 h-9 gap-2 px-1 text-sm font-semibold text-slate-700" onClick={() => setHow(!howOpen)}>
          <svg viewBox="0 0 12 12" aria-hidden="true" className={`h-3 w-3 shrink-0 ${howOpen ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 2l4 4-4 4" /></svg>
          How it ran
          <span className="font-normal text-slate-500">{total} {total === 1 ? "step" : "steps"}</span>
        </Button>
        {howOpen && <>
      {Object.keys(usedInputs).length > 0 && (
        <Card asChild className="mb-5 py-2"><details data-testid="run-inputs" open={run.input_set_name ? true : undefined}>
          <summary className="cursor-pointer text-xs font-semibold uppercase text-slate-500">
            Inputs this run ran with
            {/* The set name recorded at start; the set may since be renamed or deleted (15.122). */}
            {run.input_set_name && <span data-testid="run-input-set" className="ml-2 font-normal normal-case text-slate-500">— prepared as “{run.input_set_name}”</span>}
          </summary>
          <ul data-testid="run-inputs-form" className="mt-2 space-y-1.5">
            {usedFields.map((f) => {
              const r = getPath(usedInputs, f.path);
              return (
                <li key={f.path} data-testid={`run-input-${f.path}`} data-type={f.type} className="flex flex-wrap items-baseline gap-x-2 border-b border-slate-100 pb-1 text-sm last:border-0">
                  <span className="font-medium">{f.label}</span>
                  <code className="mono text-2xs text-slate-400">{`{{inputs.${f.path}}}`}</code>
                  <span className={`ml-auto min-w-0 [overflow-wrap:anywhere] ${r.found && r.value !== "" ? "text-slate-700" : "text-slate-400"}`}>
                    {f.type === "yes-no" ? (r.value === true ? "yes" : "no") : !r.found ? "not given" : r.value === "" ? "empty" : typeof r.value === "string" ? r.value : JSON.stringify(r.value)}
                  </span>
                </li>
              );
            })}
          </ul>
          <details data-testid="run-inputs-json-view" className="mt-2">
            <summary className="cursor-pointer text-xs text-slate-500">The JSON</summary>
            <div className="mt-1"><JsonCode testid="run-inputs-json" maxRows={12} value={JSON.stringify(usedInputs, null, 2)} /></div>
          </details>
        </details></Card>
      )}
      <RunDiagram definition={run.definition} nodeRuns={d.node_runs} workflow={run.workflow_name} onOpen={openStep} />

      <Card className="mb-5" data-testid="timeline">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2">
          <span className="text-xs font-semibold uppercase text-slate-500">Nodes</span>
          <span className="text-2xs text-slate-400" data-testid="nodes-count">
            {roots.length} step{roots.length === 1 ? "" : "s"}{notStarted.length ? ` · ${notStarted.length} not started` : ""}
          </span>
        </div>
        {waitingElsewhere.length > 0 && (
          <div data-testid="waiting-elsewhere" role="status" className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-sm text-amber-900">
            {/* The trailing space is in the text, not `gap`, so `textContent` reads "in: ask". */}
            <span>Waiting for your answer in: </span>
            {waitingElsewhere.map((n: any) => (
              <Button key={n.id} variant="link" size="sm" className="px-0 font-semibold" data-testid={`waiting-go-${n.node_id}`} onClick={() => { selectStep(n.id); setOpen(n.id); }}>{n.node_id}</Button>
            ))}
          </div>
        )}
        {roots.length === 0 ? (
          <div data-testid="not-started" className="border-t border-slate-200 px-3 py-3">
            <div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-slate-400">Not started yet</div>
            <div className="text-sm text-slate-500">Nothing has run yet.</div>
          </div>
        ) : (
          <Tabs value={shownTab} onValueChange={(v) => { setStepTab(v); setOpen(null); }}>
            {/* Wraps rather than scrolling sideways (AGENTS.md). */}
            <TabsList aria-label="Steps" data-testid="node-tabs" className="mx-3 mb-2 flex h-auto flex-wrap justify-start">
              {roots.map((n: any) => {
                const asking = asks(n);
                return (
                  <TabsTrigger key={n.id} value={String(n.id)} data-testid={`node-tab-${n.node_id}`} data-node-id={n.node_id} data-status={n.status} data-asking={asking ? "true" : undefined}
                    className="gap-1.5" title={`${n.node_id} · ${n.node_type} · ${String(n.status).replace("_", " ")}`}>
                    <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${STEP_DOT[n.status] ?? "bg-slate-300"}`} />
                    <span className="max-w-40 truncate">{n.node_id}</span>
                    {n.item_index != null && <span className="text-2xs text-slate-500">[{n.item_index}]</span>}
                    {asking && <span className="rounded bg-amber-200 px-1 text-2xs font-semibold text-amber-900" data-testid={`node-asking-${n.node_id}`}>?</span>}
                  </TabsTrigger>
                );
              })}
              {notStarted.length > 0 && <TabsTrigger value={PENDING_TAB} data-testid="node-tab-pending" className="gap-1.5" title="Steps of this workflow that have not started"><span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />Not started<span className="text-2xs text-slate-500">{notStarted.length}</span></TabsTrigger>}
            </TabsList>
            {roots.map((n: any) => <TabsContent key={n.id} value={String(n.id)} className="mt-0">{row(n, 0)}</TabsContent>)}
            {notStarted.length > 0 && (
              <TabsContent value={PENDING_TAB} className="mt-0">
                <div data-testid="not-started" className="border-t border-slate-200 px-3 py-2">
                  {notStarted.map((d: any) => {
              const agent = (d.type === "for-each" ? d.node : d)?.type === "agent";
              const editable = agent && STOPPED.includes(s);
              return (
                <div key={d.id} data-testid={`pending-step-${d.id}`} className="border-b border-slate-100 py-1.5 last:border-b-0">
                  <Button variant="ghost" type="button" className={`flex w-full items-center gap-3 text-left text-sm ${editable ? "" : "cursor-default"}`} aria-expanded={openPending === d.id} disabled={!editable} onClick={() => setOpenPending(openPending === d.id ? null : d.id)}>
                    <span aria-hidden="true" className="w-3 text-xs text-slate-400">{editable ? (openPending === d.id ? "▾" : "▸") : ""}</span>
                    <span className="w-64 truncate font-medium text-slate-600">{d.id}</span>
                    <span className="w-14 text-xs text-slate-500">{d.type}</span>
                    {editable && <span className="ml-auto text-xs text-primary">{openPending === d.id ? "Hide" : "Change"}</span>}
                  </Button>
                  {editable && openPending === d.id && (
                    <div className="mt-2 pl-6">
                      <StepEditor runId={id} nodeId={d.id} def={d.type === "for-each" ? d.node : d} adapter={(d.type === "for-each" ? d.node : d)?.agent ?? run.definition?.agent ?? defaultAdapter} status="pending" onSaved={load} current={currentStep(d.id)} />
                    </div>
                  )}
                </div>
              );
                  })}
                </div>
              </TabsContent>
            )}
          </Tabs>
        )}
      </Card>

      <Replay runId={id} count={d.messages ?? 0} />
        </>}
      </section>
    </div>
  );
}


/** Every step a run may still change, those inside a loop or a wait included; `top` is the step of the graph it belongs to. */
function stepsWithin(nodes: any[] | undefined): { def: any; top: string }[] {
  const inside = (n: any): any[] => n.type === "loop" ? (n.nodes ?? []).flatMap(inside) : n.type === "wait" ? inside(n.check) : [n];
  return (nodes ?? []).flatMap((top) => inside(top).map((def) => ({ def, top: top.id })));
}
/** A step by id; for a for-each, its inner step. */
const defOf = (nodes: any[] | undefined, id: string) => {
  const def = stepsWithin(nodes).find((x) => x.def.id === id)?.def;
  return def?.type === "for-each" ? def.node : def;
};

/** Changes an agent step's model and prompt for this stopped run only (changeStep in ops.ts). */
function StepEditor({ runId, nodeId, def, adapter, status, error, onSaved, current, unsetModelSteps = [] }: {
  runId: number; nodeId: string; def: any; adapter: string; status: string; error?: string | null; onSaved: () => void;
  current?: { version: number; prompt: string; model: string | null } | null;
  /** Other unfinished agent steps with no model of their own; a model chosen here can be applied to them too. */
  unsetModelSteps?: string[];
}) {
  const saved = String(def?.prompt ?? "");
  const key = `run-step:${runId}:${nodeId}:prompt`;
  const [prompt, setPromptState] = useState<string>(() => readDraft<string>(key) ?? saved);
  const setPrompt = (v: string) => { setPromptState(v); writeDraft(key, v); };
  const [state, setState] = useState<"saved" | "saving" | "error">("saved");
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (patch: { model?: string | null; prompt?: string }) => {
    setState("saving"); setProblem(null);
    try { await api("POST", `/api/runs/${runId}/steps/${encodeURIComponent(nodeId)}`, patch); setState("saved"); if ("prompt" in patch) removeDraft(key); onSaved(); }
    catch (e: any) { setState("error"); setProblem(e.message); }
  };
  useEffect(() => {
    if (prompt === saved) { removeDraft(key); return; }
    if (!prompt.trim()) return;
    const t = setTimeout(() => void send({ prompt }), 900);
    return () => clearTimeout(t);
  }, [prompt, saved]);
  const waitingForAnswer = status === "waiting_gate";
  const newer = current && (current.prompt !== saved || (current.model ?? null) !== (def?.model ?? null)) ? current : null;
  const useNewer = async () => {
    if (!newer) return;
    if (newer.prompt !== saved) setPrompt(newer.prompt);
    await send({ ...(newer.prompt !== saved ? { prompt: newer.prompt } : {}), ...((newer.model ?? null) !== (def?.model ?? null) ? { model: newer.model } : {}) });
  };
  return (
    <div data-testid="step-model" className="mb-3 rounded border border-slate-200 bg-surface p-3">
      {status === "failed" && CONTEXT_ERROR.test(error ?? "") && (
        <p data-testid="step-context-hint" className="mb-2 text-sm text-amber-900">This step ran out of room in the model's context window. Pick a model with a larger context window, then press Resume. Completed steps keep their results; only this step and the ones after it run again.</p>
      )}
      {status === "failed" && MODEL_AUTH_ERROR.test(error ?? "") && (
        <p data-testid="step-model-hint" className="mb-2 text-sm text-amber-900">
          This step was refused by its model or account, not by the work. It ran on <b>{def?.model ?? "the CLI's default model"}</b>
          {!def?.model && <> — and a CLI's default can need an account this machine is not signed in to</>}. Pick a model
          here, then press Resume: only this step and the ones after it run again.
        </p>
      )}
      <ErrorBox error={problem} testid="step-model-error" />
      {newer && (
        <div data-testid="step-newer" className="mb-2 flex flex-wrap items-center gap-2 rounded border border-border bg-accent px-2 py-1.5 text-xs text-primary">
          <span>The workflow has changed since this run started: version {newer.version} has a different {newer.prompt !== saved && (newer.model ?? null) !== (def?.model ?? null) ? "prompt and model" : newer.prompt !== saved ? "prompt" : "model"} for this step.</span>
          <AsyncButton data-testid="step-use-newer" variant="outline" className="px-2 py-1 text-xs" onClick={useNewer}>Use version {newer.version}'s</AsyncButton>
        </div>
      )}
      <ModelSelect adapter={adapter} value={def?.model} testid="step-model-select" onChange={(v) => void send({ model: v || null })} />
      {status === "failed" && MODEL_AUTH_ERROR.test(error ?? "") && unsetModelSteps.length > 0 && def?.model && (
        <div data-testid="step-model-others" className="mb-2 flex flex-wrap items-center gap-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950">
          <span>
            {unsetModelSteps.length === 1 ? "One more step of this run has" : `${unsetModelSteps.length} more steps of this run have`} no model
            of their own ({unsetModelSteps.join(", ")}), so they would run on the CLI's default and be refused the same way.
          </span>
          <AsyncButton data-testid="step-model-others-apply" variant="outline" className="border-amber-400 px-2 py-1 text-xs"
            onClick={async () => {
              setProblem(null);
              try {
                // One call, so the steps cannot end up half changed.
                await api("POST", `/api/runs/${runId}/steps/model`, { model: def.model, nodes: unsetModelSteps });
                onSaved();
              } catch (e: any) { setProblem(e.message); }
            }}>
            Use {def.model} for {unsetModelSteps.length === 1 ? "it" : "them"} too
          </AsyncButton>
        </div>
      )}
      <label className="mb-1 block">
        <span className="label">Prompt for this run</span>
        <Textarea data-testid="step-prompt" rows={6} className="mono text-xs" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <div data-testid="step-edit-status" data-state={state} className="text-xs text-slate-500">
        {state === "saving" ? "Saving…" : prompt !== saved && state !== "error" ? "Changes are saved a moment after you stop typing." : "Saved for this run."}
        {" "}For this run only: the workflow is not changed.{" "}
        {status === "interrupted" ? "A new model continues the step's session; a new prompt starts the step again from the beginning." : waitingForAnswer ? "A new prompt withdraws the step's question and starts it again (then press Resume); a new model is used when it continues after your answer." : status === "pending" ? "The step uses this when the run gets to it." : "Press Resume to run the step with this."}
      </div>
    </div>
  );
}
