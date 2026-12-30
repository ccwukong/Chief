import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, get, usd } from "./api";
import { SHOW_COST } from "./features";
import { AsyncButton, ErrorBox, go, Modal, Spinner, TrashButton, useDraft } from "./ui";
import { FormattedMarkdown } from "./text-view";
import { StepList } from "./pages/workflow";
import { stepsInWords } from "./plain-words";
import { describeInputsOf } from "./run-inputs";
import { startNow, startRun } from "./start-run";

interface Action { tool: string; input: unknown; result: string | null; isError: boolean }
import { designerBridge } from "./designer/bridge";
import { takeChiefQuestion } from "./explain-run";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";

interface Change { workflow: string; before: any; after: any; summary: string[] }
/** A workflow built outside the designer; `definition` is ready for `PUT /api/workflows/:name`. */
interface Proposal { name: string; definition: any; steps: number }
/** A schedule the assistant wrote (15.33). */
interface Schedule { action: "create" | "update" | "delete"; workflow: string; id: number | null; cron?: string; inputs?: Record<string, unknown>; enabled?: boolean; description: string }
/** A step the bot corrected on the open run. `changes` is what Undo puts back. */
interface StepFix { run_id: number; step: string; summary: string; changes: { field: "prompt" | "model"; from: string | null; to: string | null }[] }
/** A run the bot offers (25.3). Only the person's click starts it, once. */
interface RunOffer { workflow: string; inputs: Record<string, unknown>; values: { label: string; value: unknown }[]; missing: string[]; asks: number }
const REACH_TOOLS: Record<string, string> = { none: "no tools", "read-only": "read-only tools in its folder and in Chief's directory", default: "all the CLI's tools" };

interface Turn { id: number; ts: string; role: "user" | "assistant"; text: string; meta?: { adapter: string; model: string | null; cost_usd: number; resumed: boolean; run_id: number | null; error?: string | null; workflow?: string | null; change?: Change | null; change_error?: string | null; schedule?: Schedule | null; schedule_error?: string | null; fix?: StepFix | null; fix_error?: string | null; options?: { question: string; options: string[] } | null; compacted_from?: number | null; proposal?: Proposal | null; proposal_error?: string | null; run_offer?: RunOffer | null; run_offer_error?: string | null; started_run?: number | null; files?: { path: string; size: number }[] | null } }

const sameCanvas = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The assistant panel (9.64). Context is the run on show, else chief as a whole. In the designer (9.65; `designing` is
 * the open workflow's name, "" for a new one) the canvas is sent with the question and a returned change is applied to it.
 */
export function Assistant({ runId, designing = null, open, setOpen }: { runId: number | null; designing?: string | null; open: boolean; setOpen: (v: boolean) => void }) {
  const [info, setInfo] = useState<{ adapter: string; model?: string; conversation: Turn[]; tools?: string; mcp?: string; reach?: string; folder?: string; actions?: Action[] } | null>(null);
  const [question, setQuestion, clearQuestion] = useDraft<string>("assistant:question", "");
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 20.7: paths of files to link to the next question; the server checks them and the bot reads them itself.
  const [links, setLinks] = useState<string[]>([]);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const addLink = () => {
    const p = (linkDraft ?? "").trim();
    if (p && !links.includes(p)) setLinks((l) => [...l, p]);
    setLinkDraft(null);
  };
  /** Turns whose change was held back because the canvas was edited meanwhile. */
  const [held, setHeld] = useState<number[]>([]);
  /** Step corrections the person put back. */
  const [undone, setUndone] = useState<number[]>([]);
  const inDesigner = designing != null;
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // `workflow` and `run_id` are sent so the reported CLI is the one that will answer here, not the default.
  const load = () => {
    const q = new URLSearchParams();
    if (designing != null) q.set("workflow", designing);
    if (runId != null) q.set("run_id", String(runId));
    const qs = q.toString();
    return get(`/api/assistant${qs ? `?${qs}` : ""}`).then(setInfo).catch((e) => setError(e.message));
  };
  useEffect(() => {
    const follow = () => { void load(); };
    window.addEventListener("chief:settings", follow);
    window.addEventListener("chief:assistant-changed", follow);
    return () => { window.removeEventListener("chief:settings", follow); window.removeEventListener("chief:assistant-changed", follow); };
  }, []);
  useEffect(() => { if (!open) return; void load(); input.current?.focus(); }, [open]);
  // Auto-grow; min/max height are set on the element.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [question, open]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [info?.conversation.length, pending, open]);

  const stop = async () => {
    try { await api("DELETE", "/api/assistant/pending"); } catch (e: any) { setError(e.message); }
  };
  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || pending) return;
    setPending(q); setError(null);
    // Restored on failure so nothing typed is lost.
    clearQuestion();
    try {
      const sent = inDesigner ? designerBridge.get()?.snapshot() ?? null : null;
      const r = await api("POST", "/api/assistant", { question: q, ...(links.length ? { files: links } : {}), ...(info?.model ? { model: info.model } : {}), ...(sent ? { workflow: { definition: sent.definition, base_dir: sent.baseDir.trim() || undefined } } : runId != null ? { run_id: runId } : {}) });
      setInfo((i) => ({ adapter: i?.adapter ?? r.adapter, conversation: r.conversation }));
      setLinks([]);
      if (r.conversation?.at(-1)?.meta?.fix) window.dispatchEvent(new CustomEvent("chief:run-updated"));
      if (r.change) {
        // Never overwrite a canvas edited by hand while the agent worked.
        const canvas = designerBridge.get();
        if (canvas && sent && sameCanvas(canvas.snapshot().definition, sent.definition)) canvas.apply(r.change.after, `The assistant changed the canvas: ${r.change.summary.join("; ")}.`);
        else setHeld((h) => [...h, r.conversation.at(-1)?.id]);
      }
    } catch (e: any) {
      setError(e.message);
      setQuestion((cur) => cur || q);
      void load();
    } finally { setPending(null); }
  };
  // A failed step's button queues a question, then opens the panel. Send it once the panel is up.
  const askRef = useRef(ask);
  askRef.current = ask;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    if (!open) return;
    const take = () => {
      const q = takeChiefQuestion();
      if (!q) return;
      if (pendingRef.current) setQuestion(q);
      else void askRef.current(q);
    };
    take();
    window.addEventListener("chief:explain", take);
    return () => window.removeEventListener("chief:explain", take);
  }, [open]);
  /** Starts a new thread; the old one stays in the history. */
  const reset = async () => {
    setError(null);
    try { await api("POST", "/api/assistant/threads"); setHistoryOpen(false); await load(); await loadThreads(); } catch (e: any) { setError(e.message); }
  };
  const [threads, setThreads] = useState<{ id: number; title: string; updated_at: string; current: number; turns: number }[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // "No conversations yet" is said only once the list has arrived, not while it is on its way.
  const [threadsLoaded, setThreadsLoaded] = useState(false);
  const loadThreads = () => get("/api/assistant/threads").then((t) => { setThreads(t); setThreadsLoaded(true); }).catch(() => {});
  useEffect(() => { void loadThreads(); }, [open]);
  // Document listener, not a full-page overlay: an overlay covered the toggle button so it could not be pressed again.
  useEffect(() => {
    if (!historyOpen) return;
    const onDocKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setHistoryOpen(false); };
    const onPress = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest("#assistant-history-list") || t?.closest('[data-testid="assistant-history"]')) return;
      setHistoryOpen(false);
    };
    window.addEventListener("keydown", onDocKey);
    document.addEventListener("pointerdown", onPress);
    return () => { window.removeEventListener("keydown", onDocKey); document.removeEventListener("pointerdown", onPress); };
  }, [historyOpen]);
  const openThread = async (id: number) => {
    setError(null);
    try { await api("POST", `/api/assistant/threads/${id}/use`); setHistoryOpen(false); await load(); await loadThreads(); }
    catch (e: any) { setError(e.message); }
  };
  const [removingThread, setRemovingThread] = useState<{ id: number; title: string } | null>(null);
  const deleteThread = async (id: number) => {
    setError(null);
    try { await api("DELETE", `/api/assistant/threads/${id}`); await load(); await loadThreads(); }
    catch (e: any) { setError(e.message); }
  };
  /** Refine (`kind: "question"`); the original is kept as a draft so "Back to my text" survives a refresh. */
  const [refined, setRefined, clearRefined] = useDraft<{ mine: string; refined: string; cost: number } | null>("refine:assistant:question", null);
  const [creating, setCreating] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offerProblem, setOfferProblem] = useState<{ turn: number; text: string } | null>(null);
  /** `now`: as the card says. Otherwise the start panel, with the card's values filled in. */
  const offerStart = async (t: Turn, now: boolean) => {
    const o = t.meta?.run_offer;
    if (!o) return;
    setOfferProblem(null);
    try { await (now ? startNow : startRun)({ workflow: o.workflow, inputs: o.inputs, turn: t.id }); }
    catch (e: any) { setOfferProblem({ turn: t.id, text: e.message }); }
  };
  const [refining, setRefining] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const refine = async () => {
    setRefining(true);
    setRefineError(null);
    try {
      const r = await api("POST", "/api/prompts/refine", { text: question, kind: "question", ...(info?.adapter ? { adapter: info.adapter } : {}), ...(info?.model ? { model: info.model } : {}) });
      setRefined((cur) => ({ mine: cur && cur.refined === question ? cur.mine : question, refined: r.text, cost: r.cost_usd }));
      setQuestion(r.text);
    } catch (e: any) { setRefineError(e.message); } finally { setRefining(false); }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(question); }
    if (e.key === "Escape") { if (historyOpen) setHistoryOpen(false); else setOpen(false); }
  };

  const put = (t: Turn, side: "before" | "after") => {
    const c = t.meta?.change;
    const canvas = designerBridge.get();
    if (!c || !canvas) return;
    canvas.apply(c[side], side === "before" ? "The assistant's change was undone." : `The assistant's change is on the canvas: ${c.summary.join("; ")}.`);
    setHeld((h) => h.filter((id) => id !== t.id));
  };
  /** Undo/apply only while the workflow it was made on is open. */
  const fits = (c: Change) => inDesigner && [c.before?.name ?? "", c.after?.name ?? ""].includes(designing ?? "");

  const turns = info?.conversation ?? [];
  const suggestions = inDesigner
    ? designing ? ["Explain this workflow step by step", "Design the data format between the steps: what each step returns and what the next ones read", "What could go wrong in this workflow, and how would you fix it?", "Run this workflow every weekday at 9am", "Add a step where I approve the result before the last step"] : ["What can a workflow do? Show me a small example on the canvas"]    : runId != null
    ? ["What went wrong, and what should I do next?", `Summarise run #${runId} in plain words`, "What did each step produce?"]
    : ["Which runs failed, and why?", "What is waiting for me?", "What do my workflows do?"];
  const offered = !pending && turns.at(-1)?.role === "assistant" ? turns.at(-1)!.meta?.options ?? null : null;
  const context = inDesigner ? (designing ? `designing ${designing}` : "designing a new workflow") : runId != null ? `about run #${runId}` : "about Chief";

  if (!open) return null;
  return (
    <>
      <aside id="assistant-panel" data-testid="assistant-panel" data-run={runId ?? ""} data-designing={designing ?? undefined}
        role="complementary" aria-label="Chief bot"
        className="fixed inset-0 z-40 flex min-h-0 w-full shrink-0 flex-col border-r border-slate-200 bg-surface md:static md:z-auto md:w-[380px]">
          {/* `relative` anchors the history dropdown. */}
          <div className="relative flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <span className="text-sm font-semibold">Chief bot</span>
            <span data-testid="assistant-context" className={`truncate rounded-full px-2 py-0.5 text-2xs ${inDesigner ? "bg-purple-100 text-purple-900" : runId != null ? "bg-accent text-primary" : "bg-slate-100 text-slate-600"}`} title={inDesigner ? "The assistant is given the workflow on the canvas and can build and change it" : runId != null ? "The assistant is given this run's full record" : "The assistant is given your workflows, recent runs and waiting gates"}>
              {context}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button variant="ghost" type="button" data-testid="assistant-history" aria-expanded={historyOpen} aria-controls="assistant-history-list" title={threads.length> 1 ? `Past conversations (${threads.length})` : "Past conversations"}
                aria-label="Past conversations"
                onClick={() => { setHistoryOpen(!historyOpen); void loadThreads(); }}
                className={`relative h-8 w-8 rounded p-0 ${historyOpen ? "bg-slate-200 text-slate-900" : "text-slate-600 hover:bg-slate-100"}`}>
                <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="8" cy="8" r="6.2" />
                  <path d="M8 4.6V8l2.3 1.6" />
                </svg>
                {threads.length > 1 && (
                  <span data-testid="assistant-history-count" className="absolute -right-0.5 -top-0.5 min-w-3 rounded-full bg-primary px-0.5 text-center text-[9px] font-semibold leading-3 text-primary-foreground">{threads.length}</span>
                )}
              </Button>
              <AsyncButton data-testid="assistant-new" variant="ghost" className="h-8 w-8 px-0 text-slate-600" disabled={!!pending}
                aria-label="New conversation" title="New conversation: this one stays in the history" onClick={reset}>
                <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
              </AsyncButton>
              <Button variant="ghost" className="h-8 w-8 px-0 text-slate-600 hover:bg-slate-100 hover:text-slate-900" type="button" data-testid="assistant-close" aria-label="Close Chief bot" onClick={() => setOpen(false)}>
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </Button>
            </div>
            {historyOpen && (
            <>
              <div id="assistant-history-list" data-testid="assistant-history-list" role="menu" aria-label="Past conversations"
                className="absolute right-2 top-full z-20 mt-1 max-h-80 w-72 overflow-auto rounded-md border border-border bg-surface p-1 shadow-lg">
                {!threadsLoaded && <div className="px-2 py-2 text-xs text-slate-500" data-testid="assistant-history-loading">Loading…</div>}
                {threadsLoaded && threads.length === 0 && <div className="px-2 py-2 text-xs text-slate-500" data-testid="assistant-history-empty">No conversations yet.</div>}
                {threads.map((t) => (
                  <div key={t.id} data-testid={`assistant-thread-${t.id}`} data-current={t.current ? "true" : undefined}
                    className={`flex items-center gap-1 rounded px-1 ${t.current ? "bg-primary/10" : "hover:bg-accent"}`}>
                    <Button variant="ghost" type="button" role="menuitem" data-testid={`assistant-thread-open-${t.id}`} onClick={() => void openThread(t.id)}
                      title={t.title || "untitled conversation"} className="h-auto min-w-0 flex-1 items-start justify-start gap-1 px-1 py-1.5 text-left">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs">{t.title || "untitled conversation"}</span>
                        <span className="text-2xs text-slate-400">{t.turns === 0 ? "nothing asked yet" : `${t.turns} ${t.turns === 1 ? "exchange" : "exchanges"}`}</span>
                      </span>
                      {t.current ? <span data-testid={`assistant-thread-current-${t.id}`} className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="in view" /> : null}
                    </Button>
                    <TrashButton testid={`assistant-thread-delete-${t.id}`} size="sm" label={`Delete ${t.title || "this conversation"}`}
                      title="Delete this conversation and everything in it. It cannot be undone."
                      onClick={() => setRemovingThread({ id: t.id, title: t.title })} />
                  </div>
                ))}
              </div>
            </>
          )}
          </div>

          <div ref={list} data-testid="assistant-conversation" className="flex-1 space-y-2 overflow-auto bg-slate-50 p-3">
            {turns.length === 0 && !pending && (
              <div className="text-sm text-slate-600" data-testid="assistant-empty">
                {inDesigner
                  ? <p>Tell me what the workflow should do, or what to change, and I'll build it on the canvas — and ask me anything else while you work: a question about Chief, a run, or something you want to look up. I can also add or change a schedule for it ("every weekday at 9am"). Every change I make can be undone here. I start nothing without you and choose no models.</p>
                  : <p>Ask about {runId != null ? `run #${runId}` : "your workflows, runs and gates"}, or tell me what you want done: I show what would run, and you press Start. I explain a failure in plain language, and on a stopped run I can correct a step — you press Resume to run it again.</p>}
              </div>
            )}
            {turns.map((t, i) => t.role === "user" ? (
              <div key={t.id} data-testid="assistant-turn-user" data-index={i}
                className="ml-8 whitespace-pre-wrap rounded-lg bg-slate-200 px-3 py-1.5 text-sm text-slate-900 dark:bg-slate-700 dark:text-slate-100">{t.text}
                {!!t.meta?.files?.length && <div className="mono mt-1 text-2xs text-slate-600 dark:text-slate-300" data-testid="assistant-turn-files">linked: {t.meta.files.map((f) => f.path).join(", ")}</div>}</div>
            ) : (
              <div key={t.id} data-testid="assistant-turn-assistant" data-index={i} data-error={t.meta?.error ? "true" : undefined}
                className="mr-8 border-l-2 border-slate-200 px-2 py-1 text-sm">
                {/* A Stop is not a failure: grey, not red. */}
                {t.meta?.error === "stopped"
                  ? <div className="text-sm text-slate-500" data-testid="assistant-stopped">Stopped. Ask something else — this conversation goes on.</div>
                  : t.meta?.error ? <div className="text-red-700">I could not answer: {t.meta.error}</div> : <div className="md text-sm"><FormattedMarkdown text={t.text} /></div>}
                {t.meta?.change && (
                  <div data-testid="assistant-change" data-held={held.includes(t.id) ? "true" : undefined} className="mt-2 rounded border border-purple-200 bg-purple-50 px-2 py-1.5 text-xs text-purple-950">
                    <div className="font-semibold">{held.includes(t.id) ? "Not put on the canvas: you edited it while I worked. Apply replaces what is there with my version; or ask me again." : `Changed ${t.meta.change.workflow}`}</div>
                    <ul className="mt-0.5 list-disc pl-4">{t.meta.change.summary.map((line) => <li key={line}>{line}</li>)}</ul>
                    {fits(t.meta.change) ? (
                      <div className="mt-1.5 flex gap-1.5">
                        {held.includes(t.id)
                          ? <Button variant="outline" className="px-2 py-0.5 text-xs" type="button" data-testid="assistant-apply"  onClick={() => put(t, "after")}>Apply</Button>
                          : <>
                            {(t.meta.change.before?.nodes ?? []).length > 0 && <Button variant="outline" className="px-2 py-0.5 text-xs" type="button" data-testid="assistant-undo"  onClick={() => put(t, "before")}>Undo</Button>}
                            <Button variant="outline" className="px-2 py-0.5 text-xs" type="button" data-testid="assistant-apply"  onClick={() => put(t, "after")}>Apply again</Button>
                          </>}
                      </div>
                    ) : <div className="mt-1 text-purple-800">Open {t.meta.change.workflow} in the designer to undo or apply this.</div>}
                  </div>
                )}
                {t.meta?.proposal && !inDesigner && (
                  // Never created unseen: only on the person's click.
                  <div data-testid="assistant-proposal" className="mt-2 rounded border border-purple-200 bg-purple-50 px-2 py-1.5 text-xs text-purple-950">
                    <div className="font-semibold">New workflow “{t.meta.proposal.name}”</div>
                    <div className="mt-1" data-testid="assistant-proposal-steps"><StepList compact steps={stepsInWords(t.meta.proposal.definition)} /></div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {t.meta.started_run
                        ? <a className="font-medium underline" data-testid="assistant-started" href={`#/runs/${t.meta.started_run}/full`}>Started: run #{t.meta.started_run}</a>
                        : (
                          <AsyncButton data-testid="assistant-proposal-once" variant="default" className="px-2 py-0.5 text-xs"
                            title="Run it now. It is not added to your workflows; keep it afterwards if it was good"
                            onClick={async () => {
                              const p = t.meta?.proposal;
                              if (!p) return;
                              setProblem(null);
                              try { await startRun({ workflow: p.name, turn: t.id, fields: describeInputsOf(p.definition) }); } catch (e: any) { setProblem(e.message); }
                            }}>Run it once</AsyncButton>
                        )}
                      {!t.meta.started_run && <>
                      <AsyncButton data-testid="assistant-proposal-create" variant="outline" className="px-2 py-0.5 text-xs"
                        busy={creating === t.id}
                        onClick={async () => {
                          if (!t.meta?.proposal) return;
                          setCreating(t.id); setProblem(null);
                          try {
                            await api("PUT", `/api/workflows/${encodeURIComponent(t.meta.proposal.name)}`, { definition: t.meta.proposal.definition });
                            go(`/designer/${encodeURIComponent(t.meta.proposal.name)}`);
                          } catch (e: any) { setProblem(e.message); } finally { setCreating(null); }
                        }}>
                        Create it and open the designer
                      </AsyncButton>
                      <span className="text-purple-800">Nothing runs or is created until you press one.</span>
                      </>}
                    </div>
                    {problem && <div data-testid="assistant-proposal-error" className="mt-1 text-destructive">{problem}</div>}
                  </div>
                )}
                {t.meta?.run_offer && (
                  <div data-testid="assistant-run" className="mt-2 rounded border border-teal-200 bg-teal-50 px-2 py-1.5 text-xs text-teal-950">
                    <div className="font-semibold">Run {t.meta.run_offer.workflow}</div>
                    {t.meta.run_offer.values.length > 0 && (
                      <ul className="mt-0.5">
                        {t.meta.run_offer.values.map((v) => <li key={v.label} className="[overflow-wrap:anywhere]"><span className="font-medium">{v.label}:</span> {typeof v.value === "string" ? v.value : JSON.stringify(v.value)}</li>)}
                      </ul>
                    )}
                    {t.meta.started_run
                      ? <a className="mt-1 inline-block font-medium underline" data-testid="assistant-started" href={`#/runs/${t.meta.started_run}/full`}>Started: run #{t.meta.started_run}</a>
                      : (
                        <>
                          {t.meta.run_offer.missing.length > 0 && <div className="mt-0.5" data-testid="assistant-run-missing">Still needed: {t.meta.run_offer.missing.join(", ")}</div>}
                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                            {t.meta.run_offer.missing.length === 0 && (
                              <AsyncButton data-testid="assistant-run-start" variant="default" className="px-2 py-0.5 text-xs" onClick={() => offerStart(t, true)}>Start</AsyncButton>
                            )}
                            {t.meta.run_offer.asks > 0 && (
                              <AsyncButton data-testid="assistant-run-form" variant={t.meta.run_offer.missing.length ? "default" : "outline"} className="px-2 py-0.5 text-xs" onClick={() => offerStart(t, false)}>
                                {t.meta.run_offer.missing.length ? "Fill it in and start" : "Change the values"}
                              </AsyncButton>
                            )}
                          </div>
                        </>
                      )}
                    {offerProblem?.turn === t.id && <div data-testid="assistant-run-problem" className="mt-1 whitespace-pre-wrap text-destructive">{offerProblem.text}</div>}
                  </div>
                )}
                {t.meta?.run_offer_error && (
                  <div data-testid="assistant-run-error" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>Nothing was offered to run.</b> Chief did not accept what I wrote:{"\n"}{t.meta.run_offer_error}</div>
                )}
                {t.meta?.proposal_error && (
                  <div data-testid="assistant-proposal-error-box" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>That workflow was not accepted.</b> Chief did not take what I wrote:{"\n"}{t.meta.proposal_error}</div>
                )}
                {t.meta?.change_error && (
                  <div data-testid="assistant-change-error" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>The canvas was not changed.</b> Chief did not accept the workflow I wrote:{"\n"}{t.meta.change_error}</div>
                )}
                {t.meta?.schedule && (
                  <div data-testid="assistant-schedule" data-action={t.meta.schedule.action}
                    className={`mt-2 rounded border px-2 py-1.5 text-xs ${t.meta.schedule.action === "delete" ? "border-amber-300 bg-amber-50 text-amber-950" : "border-teal-200 bg-teal-50 text-teal-950"}`}>
                    <div className="font-semibold">{t.meta.schedule.action === "create"
                      ? `Scheduled ${t.meta.schedule.workflow}${t.meta.schedule.id != null ? ` as #${t.meta.schedule.id}` : ""}`
                      : t.meta.schedule.action === "delete"
                        ? `Removed schedule #${t.meta.schedule.id} of ${t.meta.schedule.workflow}`
                        : `Changed schedule #${t.meta.schedule.id} of ${t.meta.schedule.workflow}`}</div>
                    <div className="mt-0.5">{t.meta.schedule.description}</div>
                    {t.meta.schedule.action === "delete"
                      ? <div className="mt-0.5">Runs it already started are kept. To bring it back: <span className="mono">{t.meta.schedule.cron} {JSON.stringify(t.meta.schedule.inputs ?? {})}</span></div>
                      : <div className="mt-0.5 text-teal-800">It is on the <a href="#/schedules" className="underline">Schedules</a> page.</div>}
                  </div>
                )}
                {t.meta?.schedule_error && (
                  <div data-testid="assistant-schedule-error" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>No schedule was written.</b> Chief did not accept what I asked for:{"\n"}{t.meta.schedule_error}</div>
                )}
                {t.meta?.fix && (
                  <div data-testid="assistant-fix" className="mt-2 rounded border border-teal-200 bg-teal-50 px-2 py-1.5 text-xs text-teal-950">
                    <div className="font-semibold">Corrected step {t.meta.fix.step} on run #{t.meta.fix.run_id}</div>
                    <div className="mt-0.5">{undone.includes(t.id) ? "Put back. The step is as it was before this answer." : t.meta.fix.summary}</div>
                    {!undone.includes(t.id) && (
                      <AsyncButton data-testid="assistant-fix-undo" variant="outline" className="mt-1.5 px-2 py-0.5 text-xs"
                        onClick={async () => {
                          const f = t.meta?.fix;
                          if (!f) return;
                          const body: { prompt?: string; model?: string | null } = {};
                          for (const c of f.changes) {
                            if (c.field === "prompt") body.prompt = c.from ?? "";
                            if (c.field === "model") body.model = c.from;
                          }
                          await api("POST", `/api/runs/${f.run_id}/steps/${encodeURIComponent(f.step)}`, body);
                          setUndone((ids) => [...ids, t.id]);
                          window.dispatchEvent(new CustomEvent("chief:run-updated"));
                        }}>Undo</AsyncButton>
                    )}
                  </div>
                )}
                {t.meta?.fix_error && (
                  <div data-testid="assistant-fix-error" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>No step was changed.</b> Chief did not accept the correction:{"\n"}{t.meta.fix_error}</div>
                )}
                {/* Context compaction notice (15.98). */}
                {t.meta?.compacted_from ? (
                  <div data-testid="assistant-compacted" className="mb-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-2xs text-slate-600" title="The conversation outgrew the CLI's session, so Chief had it summarised and started a fresh session with those notes. Nothing was thrown away.">
                    Context compacted · started from notes ({Math.round(t.meta.compacted_from / 1000)}k tokens)
                  </div>
                ) : null}
                <div className="mt-1 text-2xs text-slate-500" data-testid="assistant-turn-meta">{t.meta?.adapter}{t.meta?.model ? ` · ${t.meta.model}` : ""}{SHOW_COST ? ` · ${usd(t.meta?.cost_usd)}` : ""}{t.meta?.run_id != null ? ` · run #${t.meta.run_id}` : ""}{t.meta?.resumed ? " · continued" : ""}</div>
              </div>
            ))}
            {pending && (
              <>
                <div data-testid="assistant-turn-pending" className="ml-8 whitespace-pre-wrap rounded-lg bg-slate-200 px-3 py-1.5 text-sm text-slate-900 dark:bg-slate-700 dark:text-slate-100">{pending}</div>
                <div data-testid="assistant-thinking" className="mr-8 flex items-center gap-2 border-l-2 border-slate-200 px-2 py-1 text-sm text-slate-500"><Spinner /> {inDesigner ? "Working on the workflow…" : "Reading what Chief has recorded…"}</div>
              </>
            )}
          </div>

          <div className="border-t border-slate-200 p-2">
            <ErrorBox error={error} testid="assistant-error" />
            {turns.length === 0 && !pending && (
              // `whitespace-normal` overrides Button's `whitespace-nowrap`: suggestions are whole sentences.
              <div className="mb-2 flex flex-col gap-1">
                {suggestions.map((s, i) => (
                  <Button variant="outline" className="h-auto w-full justify-start whitespace-normal rounded-lg border border-slate-300 px-2.5 py-1.5 text-left text-sm leading-snug" key={s} type="button" data-testid={`assistant-suggestion-${i}`} onClick={() => ask(s)}>{s}</Button>
                ))}
              </div>
            )}
            {offered && (
              <div data-testid="assistant-options" className="mb-2">
                {offered.question && <div className="mb-1 text-xs font-medium text-slate-700">{offered.question}</div>}
                <div className="flex flex-col items-start gap-1">
                  {offered.options.map((o, i) => (
                    <Button variant="outline" className="h-auto w-full justify-start whitespace-normal rounded-lg border border-slate-300 px-2.5 py-1.5 text-left text-sm leading-snug" key={o} type="button" data-testid={`assistant-option-${i}`} onClick={() => ask(o)}>{o}</Button>
                  ))}
                  <Button variant="outline" className="h-auto w-full justify-start whitespace-normal rounded-lg border border-dashed border-slate-400 px-2.5 py-1.5 text-left text-sm leading-snug" type="button" data-testid="assistant-option-own" onClick={() => input.current?.focus()}>Something else: type your own below</Button>
                </div>
              </div>
            )}
            <Textarea ref={input} data-testid="assistant-question" rows={4} className="block w-full resize-none text-sm leading-5" style={{ minHeight: "6rem", maxHeight: "33vh" }}
              placeholder={inDesigner ? (offered ? "Your own answer…" : "Describe the workflow, or a change…") : runId != null ? `Ask about run #${runId}…` : "Ask, or say what you want done…"}
              value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={onKey} disabled={!!pending} />
            {/* Read-only: the CLI, model and reach are chosen in Settings › chief bot. */}
            {info && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-slate-500">
                <span data-testid="assistant-reach" title={`changing this is in Settings`}>
                  {info.adapter}{info.model ? ` · ${info.model}` : ""} · {REACH_TOOLS[info.tools ?? "read-only"] ?? info.tools} · {info.mcp === "all" ? "every MCP server" : "no MCP"}
                </span>
                <span className="text-slate-400" data-testid="assistant-folder">in {info.folder}</span>
                <a href="#/settings/bot" className="ml-auto shrink-0 text-primary hover:underline" data-testid="assistant-settings-link">Settings</a>
              </div>
            )}
            {!!info?.actions?.length && (
              <details data-testid="assistant-actions" className="mt-1.5 rounded border border-slate-200 bg-slate-50 px-2 py-1">
                <summary className="cursor-pointer text-2xs font-medium text-slate-600" data-testid="assistant-actions-summary">
                  What it did ({info.actions.length} {info.actions.length === 1 ? "call" : "calls"})
                </summary>
                <ol className="mt-1 space-y-0.5">
                  {info.actions.slice(-12).map((a, i) => (
                    <li key={i} data-testid={`assistant-action-${i}`} className="mono truncate text-2xs text-slate-600" title={`${a.tool} ${JSON.stringify(a.input)}`}>
                      <span className={a.isError ? "text-red-700" : "text-slate-800"}>{a.tool}</span>
                      {a.input != null && <span className="text-slate-500"> {JSON.stringify(a.input).slice(0, 80)}</span>}
                      {a.result != null && <span className="text-slate-400"> → {a.result.replace(/\s+/g, " ").slice(0, 60)}</span>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {refineError && <div data-testid="assistant-refine-error" className="mt-1 text-2xs text-destructive">{refineError}</div>}
            {refined && (
              <div data-testid="assistant-refined" className="mt-1.5 flex flex-wrap items-center gap-2 text-2xs text-slate-600">
                <span>Rewritten by {info?.adapter ?? "the agent CLI"}{SHOW_COST && refined.cost ? ` (${usd(refined.cost)})` : ""}. Check it says what you meant.</span>
                <Button variant="link" size="sm" className="h-auto px-0" type="button" data-testid="assistant-refine-undo"
                  onClick={() => { setQuestion(refined.mine); clearRefined(); }}>Back to my text</Button>
                <Button variant="ghost" size="sm" className="h-auto px-1 text-2xs text-slate-500" type="button" data-testid="assistant-refine-keep" onClick={clearRefined}>Keep it</Button>
              </div>
            )}
            {(links.length > 0 || linkDraft !== null) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="assistant-links">
                {links.map((l) => (
                  <span key={l} data-testid="assistant-link-chip" className="mono inline-flex max-w-full items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-2xs text-slate-700 dark:bg-slate-800 dark:text-slate-200" title={l}>
                    <span className="truncate">{l}</span>
                    <Button variant="ghost" size="sm" type="button" aria-label={`Unlink ${l}`} data-testid="assistant-link-remove" className="h-auto px-0.5 py-0 text-2xs text-slate-500" onClick={() => setLinks((x) => x.filter((y) => y !== l))}>×</Button>
                  </span>
                ))}
                {linkDraft !== null && (
                  <Input autoFocus data-testid="assistant-link-path" className="mono h-7 min-w-0 flex-1 text-2xs"
                    placeholder="/path/to/file — Enter to link" value={linkDraft} onChange={(e) => setLinkDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } if (e.key === "Escape") setLinkDraft(null); }} onBlur={addLink} />
                )}
              </div>
            )}
            <div className="mt-1.5 flex items-center gap-2">
              {!pending && (
                <Button variant="ghost" size="sm" className="h-7 shrink-0 px-1.5 text-2xs text-slate-600" type="button" data-testid="assistant-link"
                  title="Link a file by its path: the bot may read it to answer, for the rest of this conversation. Keys, tokens and Chief's own data are refused"
                  onClick={() => setLinkDraft("")}>Link a file</Button>
              )}
              {!pending && (
                <Button variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 px-1.5 text-2xs text-slate-600"
                  type="button" data-testid="assistant-refine" disabled={!question.trim() || refining}
                  title={question.trim() ? `Ask ${info?.adapter ?? "the agent CLI"} to rewrite this so the assistant understands exactly what you want. You can go back to your own words.` : "Type something first"}
                  onClick={() => void refine()}>
                  <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="currentColor">
                    <path d="M8 1.5l1.4 3.9 3.9 1.4-3.9 1.4L8 12.1 6.6 8.2 2.7 6.8l3.9-1.4z" />
                    <path d="M12.6 10.4l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" />
                  </svg>
                  {refining ? "Refining…" : "Refine"}
                </Button>
              )}
              {!pending && <span className="hidden shrink-0 text-2xs text-slate-400 sm:inline">Enter sends · Shift+Enter new line</span>}
              <span className="flex-1" />
              {/* "Stop", not "Cancel": Cancel means a run is finished for good (15.90); here the thread goes on. */}
              {pending
                ? <AsyncButton data-testid="assistant-cancel" variant="outline" className="shrink-0" busy={stopping} onClick={async () => { setStopping(true); await stop(); setStopping(false); }} title="Stop this answer. The conversation stays: ask something else straight after">Stop</AsyncButton>
                : <AsyncButton data-testid="assistant-send" variant="default" className="shrink-0" disabled={!question.trim()} onClick={() => ask(question)}>Ask</AsyncButton>}
            </div>
          </div>
      </aside>

      {removingThread && (
        <Modal title={`Delete \u201c${removingThread.title || "this conversation"}\u201d?`} testid="confirm-thread-delete" onClose={() => setRemovingThread(null)}>
          <p className="mb-3 text-sm">The conversation and everything in it — the questions, the answers, the tool calls — will be deleted. <b>This cannot be undone.</b></p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" data-testid="confirm-thread-delete-keep" onClick={() => setRemovingThread(null)}>Keep</Button>
            <AsyncButton variant="destructive" data-testid="confirm-thread-delete-yes"
              onClick={async () => { const id = removingThread.id; setRemovingThread(null); setHistoryOpen(false); await deleteThread(id); }}>
              Delete conversation
            </AsyncButton>
          </div>
        </Modal>
      )}
    </>
  );
}
