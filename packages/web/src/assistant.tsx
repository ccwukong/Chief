import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { agentName, api, get, usd } from "./api";
import { SHOW_COST } from "./features";
import { AsyncButton, ErrorBox, go, Modal, Spinner, TrashButton, useDraft } from "./ui";
import { usePolling } from "./polling";
import { FormattedMarkdown } from "./text-view";
import { StepList } from "./pages/workflow";
import { stepsInWords } from "./plain-words";
import { describeInputsOf } from "./run-inputs";
import { ReadyLine } from "./ready";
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
/** A correction of the stopped run on the page (26.16): the run goes on, or a new one starts at `from`. */
interface Repair { run_id: number; workflow: string; mode: "resume" | "rerun"; from: string | null; saves: boolean; summary: string[] }
/** A schedule the assistant wrote (15.33). */
interface Schedule { action: "create" | "update" | "delete"; workflow: string; id: number | null; cron?: string; inputs?: Record<string, unknown>; enabled?: boolean; description: string }
/** A step the bot corrected on the open run. `changes` is what Undo puts back. */
interface StepFix { run_id: number; step: string; summary: string; changes: { field: "prompt" | "model"; from: string | null; to: string | null }[] }
/** A run the bot offers (25.3). Only the person's click starts it, once. */
interface RunOffer { workflow: string; inputs: Record<string, unknown>; values: { label: string; value: unknown }[]; missing: string[]; asks: number }
/** What a workflow was told to remember (26.8). `before` is what Undo puts back. */
interface Remembered { action: "added" | "changed" | "forgot"; id: number; workflow: string; text: string; before: string | null }
const REACH_TOOLS: Record<string, string> = { none: "no tools", "read-only": "read-only tools in its folder and in Chief's directory", default: "all the CLI's tools" };

interface Turn { id: number; ts: string; role: "user" | "assistant"; text: string; meta?: { adapter: string; model: string | null; cost_usd: number; resumed: boolean; run_id: number | null; error?: string | null; workflow?: string | null; change?: Change | null; change_error?: string | null; schedule?: Schedule | null; schedule_error?: string | null; fix?: StepFix | null; fix_error?: string | null; options?: { question: string; options: string[] } | null; compacted_from?: number | null; proposal?: Proposal | null; repair?: Repair | null; proposal_error?: string | null; run_offer?: RunOffer | null; run_offer_error?: string | null; started_run?: number | null; remember?: Remembered | null; remember_error?: string | null; files?: { path: string; size: number }[] | null; auto?: boolean } }

const sameCanvas = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

interface Thread { id: number; title: string; updated_at: string; current: number; turns: number; place: string }

/** The page a conversation belongs to, or null for one that opens anywhere. */
const pageOf = (place: string) => place.startsWith("run:") ? `/runs/${place.slice(4)}/full`
  : place.startsWith("workflow:") && place.length > 9 ? `/workflows/${encodeURIComponent(place.slice(9))}` : null;

interface Props {
  /** Whose conversation this is: `today`, `chief`, `run:<id>` or `workflow:<name>`. */
  place: string;
  /** `inline` is part of a page, `dock` is the foot of the canvas, `dialog` is ⌘K on a page with no box of its own. */
  variant: "inline" | "dock" | "dialog";
  runId?: number | null;
  /** The workflow a change is applied to through `designerBridge`; "" for a new one. */
  designing?: string | null;
  placeholder: string;
  /** Today's box is the page's own first field. */
  boxTestid?: string;
  sendTestid?: string;
  autoFocus?: boolean;
  /** Drawn under the box while something is typed. */
  matches?: (text: string) => ReactNode;
  /** A question asked once by itself when nothing was said here yet (a failed run). */
  explain?: string | null;
  /** The run on the page while it can be resumed; `moved` follows it once it goes on. */
  stopped?: { resume: () => Promise<void>; moved: () => void } | null;
  onClose?: () => void;
}

/**
 * Chief bot, where it is needed (26.7): one line in a page that becomes a conversation in place. It has no page, panel or
 * rail item. The run or the workflow on the page is its context, and a returned change is applied to that workflow (9.65).
 */
export function Assistant({ place, variant, runId = null, designing = null, placeholder, boxTestid = "assistant-question", sendTestid = "assistant-send", autoFocus = false, matches, explain = null, stopped = null, onClose }: Props) {
  const [info, setInfo] = useState<{ adapter: string; model?: string; conversation: Turn[]; tools?: string; mcp?: string; reach?: string; folder?: string; actions?: Action[]; answering?: boolean; explain?: boolean } | null>(null);
  const [question, setQuestion, clearQuestion] = useDraft<string>(place === "today" ? "today:ask" : `assistant:question:${place}`, "");
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  /** The question in flight is not the person's own, so it is not drawn as theirs. */
  const [silent, setSilent] = useState(false);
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
  const box = useRef<HTMLDivElement>(null);
  /** One quiet line until it is used. */
  const [used, setUsed] = useState(variant === "dialog");
  /** On the canvas and a workflow's page an earlier conversation is offered, not opened. */
  const [folded, setFolded] = useState(variant === "dock" || (variant === "inline" && designing != null));

  // `workflow` and `run_id` are sent so the reported CLI is the one that will answer here, not the default.
  const load = () => {
    const q = new URLSearchParams({ place });
    if (designing != null) q.set("workflow", designing);
    if (runId != null) q.set("run_id", String(runId));
    return get(`/api/assistant?${q}`).then(setInfo).catch((e) => setError(e.message));
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const follow = () => { void loadRef.current(); };
    window.addEventListener("chief:settings", follow);
    window.addEventListener("chief:assistant-changed", follow);
    return () => { window.removeEventListener("chief:settings", follow); window.removeEventListener("chief:assistant-changed", follow); };
  }, []);
  const lastPlace = useRef(place);
  useEffect(() => {
    // Another workflow on the same canvas; a new one that has just been given its name carries on.
    if (lastPlace.current !== place && lastPlace.current !== "workflow:") { setFolded(true); setUsed(false); }
    lastPlace.current = place;
    void load();
  }, [place]);
  useEffect(() => { if (variant === "dialog") input.current?.focus(); }, []);
  // Asked here, left, and come back: the answer is still on its way.
  const away = !!info?.answering && !pending;
  const busy = !!pending || away;
  usePolling(() => void loadRef.current(), away ? 1500 : null);
  const wasAway = useRef(false);
  useEffect(() => {
    if (away) { wasAway.current = true; setFolded(false); return; }
    if (!wasAway.current) return;
    wasAway.current = false;
    const t = info?.conversation.at(-1);
    if (t?.meta?.change) setHeld((h) => [...h, t.id]);
    if (t?.meta?.fix) window.dispatchEvent(new CustomEvent("chief:run-updated"));
    if (t?.meta?.remember) window.dispatchEvent(new CustomEvent("chief:notes"));
  }, [away]);
  // Auto-grow; min/max height are set on the element.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [question, used]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [info?.conversation.length, pending, folded]);

  const stop = async () => {
    try { await api("DELETE", `/api/assistant/pending?place=${encodeURIComponent(place)}`); } catch (e: any) { setError(e.message); }
  };
  const ask = async (text: string, auto = false) => {
    const q = text.trim();
    if (!q || pending || info?.answering) return;
    setPending(q); setError(null); setUsed(true); setFolded(false); setSilent(auto);
    // Restored on failure so nothing typed is lost.
    if (!auto) clearQuestion();
    try {
      const sent = inDesigner ? designerBridge.get()?.snapshot() ?? null : null;
      const r = await api("POST", "/api/assistant", { question: q, place, ...(auto ? { auto: true } : {}), ...(links.length ? { files: links } : {}), ...(sent ? { workflow: { definition: sent.definition, base_dir: sent.baseDir.trim() || undefined } } : runId != null ? { run_id: runId } : {}) });
      setInfo((i) => ({ ...i, adapter: i?.adapter ?? r.adapter, conversation: r.conversation, answering: false }));
      setLinks([]);
      if (r.conversation?.at(-1)?.meta?.fix) window.dispatchEvent(new CustomEvent("chief:run-updated"));
      if (r.conversation?.at(-1)?.meta?.remember) window.dispatchEvent(new CustomEvent("chief:notes"));
      if (r.change) {
        // Never overwrite a canvas edited by hand while the agent worked.
        const canvas = designerBridge.get();
        if (canvas && sent && sameCanvas(canvas.snapshot().definition, sent.definition)) canvas.apply(r.change.after, `The assistant changed the canvas: ${r.change.summary.join("; ")}.`);
        else setHeld((h) => [...h, r.conversation.at(-1)?.id]);
      }
    } catch (e: any) {
      // Nobody asked for it, so its failure is not news.
      if (!auto) setError(e.message);
      if (!auto) setQuestion((cur) => cur || q);
      void load();
    } finally { setPending(null); }
  };
  // A failed step's button asks here, in the run's own conversation.
  const askRef = useRef(ask);
  askRef.current = ask;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    if (variant !== "inline" || runId == null) return;
    const take = () => {
      const q = takeChiefQuestion();
      if (!q) return;
      box.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (pendingRef.current) setQuestion(q);
      else void askRef.current(q);
    };
    take();
    window.addEventListener("chief:explain", take);
    return () => window.removeEventListener("chief:explain", take);
  }, [runId]);
  const explained = useRef(false);
  useEffect(() => {
    if (!explain || !info?.explain || info.answering || info.conversation.length || pending || explained.current) return;
    explained.current = true;
    void askRef.current(explain, true);
  }, [explain, info]);
  /** Starts a new thread; the old one stays in the history. */
  const reset = async () => {
    setError(null);
    try { await api("POST", "/api/assistant/threads", { place }); setHistoryOpen(false); await load(); await loadThreads(); input.current?.focus(); } catch (e: any) { setError(e.message); }
  };
  const [threads, setThreads] = useState<Thread[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // "No conversations yet" is said only once the list has arrived, not while it is on its way.
  const [threadsLoaded, setThreadsLoaded] = useState(false);
  const loadThreads = () => get("/api/assistant/threads").then((t: Thread[]) => { setThreads(t.filter((x) => x.turns > 0)); setThreadsLoaded(true); }).catch(() => {});
  // Document listener, not a full-page overlay: an overlay covered the toggle button so it could not be pressed again.
  useEffect(() => {
    if (!historyOpen) return;
    // Captured and marked as handled: Escape closes the list, and not the ⌘K box around it.
    const onDocKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setHistoryOpen(false); } };
    const onPress = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest("#assistant-history-list") || t?.closest('[data-testid="assistant-history"]')) return;
      setHistoryOpen(false);
    };
    window.addEventListener("keydown", onDocKey, true);
    document.addEventListener("pointerdown", onPress);
    return () => { window.removeEventListener("keydown", onDocKey, true); document.removeEventListener("pointerdown", onPress); };
  }, [historyOpen]);
  const openThread = async (t: Thread) => {
    setError(null);
    const page = t.place === place ? null : pageOf(t.place);
    try {
      await api("POST", `/api/assistant/threads/${t.id}/use`, page ? {} : { place });
      setHistoryOpen(false);
      // One about a run or a workflow opens on its page.
      if (page) { onClose?.(); go(page); return; }
      setFolded(false);
      await load();
      await loadThreads();
    }
    catch (e: any) { setError(e.message); }
  };
  const [removingThread, setRemovingThread] = useState<{ id: number; title: string } | null>(null);
  const deleteThread = async (id: number) => {
    setError(null);
    try { await api("DELETE", `/api/assistant/threads/${id}`); await load(); await loadThreads(); }
    catch (e: any) { setError(e.message); }
  };
  /** Refine (`kind: "question"`); the original is kept as a draft so "Back to my text" survives a refresh. */
  const [refined, setRefined, clearRefined] = useDraft<{ mine: string; refined: string; cost: number } | null>(`refine:assistant:question:${place}`, null);
  const [creating, setCreating] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offerProblem, setOfferProblem] = useState<{ turn: number; text: string } | null>(null);
  /** `now`: as the card says. Otherwise the start panel, with the card's values filled in. */
  const offerStart = async (t: Turn, now: boolean) => {
    const o = t.meta?.run_offer;
    if (!o) return;
    setOfferProblem(null);
    try { await (now ? startNow : startRun)({ workflow: o.workflow, inputs: o.inputs, turn: t.id }); onClose?.(); }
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

  /** Back to one quiet line. */
  const rest = () => { setFolded(true); setUsed(false); input.current?.blur(); };
  // Opened on the canvas and not used: a press anywhere else puts it away. A conversation stays until it is hidden.
  const unusedDock = variant === "dock" && used && folded && !pending && !away;
  useEffect(() => {
    if (!unusedDock) return;
    const onPress = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) rest(); };
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, [unusedDock]);
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(question); }
    if (e.key === "Escape") { if (historyOpen) setHistoryOpen(false); else if (onClose) onClose(); else if (designing != null) rest(); }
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

  const all = info?.conversation ?? [];
  const turns = all.filter((t, i) => !t.meta?.auto && !(t.meta?.error && all[i - 1]?.meta?.auto));
  const suggestions = inDesigner
    ? designing ? ["Explain this workflow step by step", "Design the data format between the steps: what each step returns and what the next ones read", "What could go wrong in this workflow, and how would you fix it?", "Run this workflow every weekday at 9am", "Add a step where I approve the result before the last step"] : ["What can a workflow do? Show me a small example on the canvas"]    : runId != null
    ? ["What went wrong, and what should I do next?", `Summarise run #${runId} in plain words`, "What did each step produce?"]
    : ["Which runs failed, and why?", "What is waiting for me?", "What do my workflows do?"];
  const offered = !busy && !folded && turns.at(-1)?.role === "assistant" ? turns.at(-1)!.meta?.options ?? null : null;
  const shown = (!folded && turns.length > 0) || !!pending || away;
  // On the canvas typed text does not keep it large: the line holds it until the person comes back.
  const open = used || shown || (variant !== "dock" && !!question.trim());
  const resting = variant === "dock" && !open;

  const history = (
    <span className="relative">
      <Button variant="ghost" type="button" data-testid="assistant-history" aria-expanded={historyOpen} aria-controls="assistant-history-list" aria-label="Past conversations" title="Past conversations"
        onClick={() => { setHistoryOpen(!historyOpen); void loadThreads(); }}
        className={`h-8 w-8 rounded p-0 ${historyOpen ? "bg-slate-200 text-slate-900" : "text-slate-600 hover:bg-slate-100"}`}>
        <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 4.6V8l2.3 1.6" />
        </svg>
      </Button>
      {historyOpen && (
        <div id="assistant-history-list" data-testid="assistant-history-list" role="menu" aria-label="Past conversations"
          className={`absolute left-0 z-20 max-h-72 w-72 max-w-[80vw] overflow-auto rounded-md border border-border bg-surface p-1 shadow-lg ${variant === "dock" ? "bottom-full mb-1" : "top-full mt-1"}`}>
          {!threadsLoaded && <div className="px-2 py-2 text-xs text-slate-500" data-testid="assistant-history-loading">Loading…</div>}
          {threadsLoaded && threads.length === 0 && <div className="px-2 py-2 text-xs text-slate-500" data-testid="assistant-history-empty">No conversations yet.</div>}
          {threads.map((t) => (
            <div key={t.id} data-testid={`assistant-thread-${t.id}`} data-current={t.current ? "true" : undefined} data-place={t.place}
              className={`flex items-center gap-1 rounded px-1 ${t.current ? "bg-primary/10" : "hover:bg-accent"}`}>
              <Button variant="ghost" type="button" role="menuitem" data-testid={`assistant-thread-open-${t.id}`} onClick={() => void openThread(t)}
                title={t.title || "untitled conversation"} className="h-auto min-w-0 flex-1 items-start justify-start gap-1 px-1 py-1.5 text-left">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs">{t.title || "untitled conversation"}</span>
                  <span className="truncate text-2xs text-slate-400">{`${t.turns} ${t.turns === 1 ? "exchange" : "exchanges"}`}{t.place.startsWith("run:") ? ` · run #${t.place.slice(4)}` : pageOf(t.place) ? ` · ${t.place.slice(9)}` : ""}</span>
                </span>
                {t.current ? <span data-testid={`assistant-thread-current-${t.id}`} className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="in view" /> : null}
              </Button>
              <TrashButton testid={`assistant-thread-delete-${t.id}`} size="sm" label={`Delete ${t.title || "this conversation"}`}
                title="Delete this conversation and everything in it. It cannot be undone."
                onClick={() => setRemovingThread({ id: t.id, title: t.title })} />
            </div>
          ))}
        </div>
      )}
    </span>
  );

  return (
    <>
      <div ref={box} data-testid="assistant-panel" data-variant={variant} data-place={place} data-run={runId ?? ""} data-designing={designing ?? undefined} data-open={open}
        role="group" aria-label={variant === "dialog" ? "Ask, or say what you want done" : placeholder}
        className={variant !== "dock" ? "min-w-0" : `pointer-events-auto mx-auto min-w-0 rounded-lg border border-slate-300 bg-surface ${open ? "max-w-2xl p-3 shadow-xl" : "max-w-md p-1 shadow-md"}`}>
          {shown && <div ref={list} data-testid="assistant-conversation" className={`space-y-2 overflow-auto pb-2 ${variant === "inline" ? "" : variant === "dock" ? "max-h-[28vh] lg:max-h-[40vh]" : "max-h-[55vh]"}`}>
            {turns.map((t, i) => t.role === "user" ? (
              <div key={t.id} data-testid="assistant-turn-user" data-index={i}
                className="ml-8 whitespace-pre-wrap rounded-lg bg-slate-200 px-3 py-1.5 text-sm text-slate-900 dark:bg-slate-700 dark:text-slate-100">{t.text}
                {!!t.meta?.files?.length && <div className="mono mt-1 text-2xs text-slate-600 dark:text-slate-300" data-testid="assistant-turn-files">linked: {t.meta.files.map((f) => f.path).join(", ")}</div>}</div>
            ) : (
              <div key={t.id} data-testid="assistant-turn-assistant" data-index={i} data-error={t.meta?.error ? "true" : undefined}
                className="group mr-8 border-l-2 border-slate-200 px-2 py-1 text-sm">
                {/* A Stop is not a failure: grey, not red. */}
                {t.meta?.error === "stopped"
                  ? <div className="text-sm text-slate-500" data-testid="assistant-stopped">Stopped. Ask something else — this conversation goes on.</div>
                  : t.meta?.error ? <div className="text-red-700">I could not answer: {t.meta.error}</div> : <div className="md text-sm"><FormattedMarkdown text={t.text} /></div>}
                {t.meta?.change && (
                  <div data-testid="assistant-change" data-held={held.includes(t.id) ? "true" : undefined} className="mt-2 rounded border border-purple-200 bg-purple-50 px-2 py-1.5 text-xs text-purple-950">
                    <div className="font-semibold">{held.includes(t.id) ? "Not applied: you edited it while I worked, or had left this page. Apply replaces what is there with my version; or ask me again." : `Changed ${t.meta.change.workflow}`}</div>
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
                    ) : <div className="mt-1 text-purple-800">Open <a className="underline" href={`#/workflows/${encodeURIComponent(t.meta.change.workflow)}`}>{t.meta.change.workflow}</a> to undo or apply this.</div>}
                  </div>
                )}
                {t.meta?.repair && (
                  <div data-testid="assistant-repair" data-mode={t.meta.repair.mode} className="mt-2 rounded border border-teal-200 bg-teal-50 px-2 py-1.5 text-xs text-teal-950">
                    <div className="font-semibold">Correction for run #{t.meta.repair.run_id}</div>
                    <ul className="mt-0.5 list-disc pl-4">{t.meta.repair.summary.map((line) => <li key={line}>{line}</li>)}</ul>
                    {t.meta.started_run
                      ? t.meta.repair.mode === "resume"
                        ? <div className="mt-1" data-testid="assistant-repaired">Applied, and run #{t.meta.started_run} went on.</div>
                        : <a className="mt-1 inline-block font-medium underline" data-testid="assistant-started" href={`#/runs/${t.meta.started_run}/full`}>Started: run #{t.meta.started_run}</a>
                      : i === turns.length - 1 && stopped && (
                        <>
                          <div className="mt-1" data-testid="assistant-repair-what">{t.meta.repair.mode === "resume"
                            ? `This run goes on where it stopped, with the correction. Finished steps are not run again.${t.meta.repair.saves ? " Later runs of the workflow have it too." : ""}`
                            : t.meta.repair.from
                              ? `${t.meta.repair.from} has to run again, so this starts a new run there. The steps before it keep their results, and the workflow keeps the correction.`
                              : "The correction reaches back to the first step, so this starts a new run with the same inputs. The workflow keeps the correction."}</div>
                          <AsyncButton data-testid="assistant-repair-go" variant="default" className="mt-1.5 px-2 py-0.5 text-xs"
                            onClick={async () => {
                              setProblem(null);
                              try {
                                const r = await api("POST", `/api/assistant/turns/${t.id}/start`, {});
                                await load();
                                if (t.meta?.repair?.mode === "rerun") go(`/runs/${r.run.id}/full`); else stopped.moved();
                              } catch (e: any) { setProblem(e.message); }
                            }}>{t.meta.repair.mode === "resume" ? `Resume run #${t.meta.repair.run_id}` : t.meta.repair.from ? `Run again from ${t.meta.repair.from}` : "Run again with the correction"}</AsyncButton>
                          {problem && <div data-testid="assistant-repair-error" className="mt-1 text-destructive">{problem}</div>}
                        </>
                      )}
                  </div>
                )}
                {t.meta?.proposal && (
                  // Never created unseen: only on the person's click.
                  <div data-testid="assistant-proposal" className="mt-2 rounded border border-purple-200 bg-purple-50 px-2 py-1.5 text-xs text-purple-950">
                    <div className="font-semibold">New workflow “{t.meta.proposal.name}”</div>
                    <div className="mt-1" data-testid="assistant-proposal-steps"><StepList compact steps={stepsInWords(t.meta.proposal.definition)} /></div>
                    {/* Only the newest card: an old one is not about to be run. */}
                    {i === turns.length - 1 && !t.meta.started_run && <div className="mt-1.5"><ReadyLine definition={t.meta.proposal.definition} /></div>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {t.meta.started_run
                        ? <a className="font-medium underline" data-testid="assistant-started" href={`#/runs/${t.meta.started_run}/full`}>Started: run #{t.meta.started_run}</a>
                        : (
                          <AsyncButton data-testid="assistant-proposal-once" variant="default" className="px-2 py-0.5 text-xs"
                            onClick={async () => {
                              const p = t.meta?.proposal;
                              if (!p) return;
                              setProblem(null);
                              try { await startRun({ workflow: p.name, turn: t.id, fields: describeInputsOf(p.definition), definition: p.definition }); onClose?.(); } catch (e: any) { setProblem(e.message); }
                            }}>Run it now</AsyncButton>
                        )}
                      {!t.meta.started_run && <>
                      <AsyncButton data-testid="assistant-proposal-create" variant="outline" className="px-2 py-0.5 text-xs"
                        busy={creating === t.id}
                        onClick={async () => {
                          if (!t.meta?.proposal) return;
                          setCreating(t.id); setProblem(null);
                          try {
                            await api("PUT", `/api/workflows/${encodeURIComponent(t.meta.proposal.name)}`, { definition: t.meta.proposal.definition });
                            onClose?.();
                            go(`/workflows/${encodeURIComponent(t.meta.proposal.name)}`);
                          } catch (e: any) { setProblem(e.message); } finally { setCreating(null); }
                        }}>
                        Save to my workflows
                      </AsyncButton>
                      <span className="text-purple-800"><b>Run it now</b> does it once, and you can keep it afterwards. <b>Save to my workflows</b> adds it to your list and runs nothing yet.</span>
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
                {t.meta?.remember && (
                  <div data-testid="assistant-remember" data-action={t.meta.remember.action} className="mt-2 rounded border border-teal-200 bg-teal-50 px-2 py-1.5 text-xs text-teal-950">
                    <div className="font-semibold">{undone.includes(t.id) ? "Undone" : t.meta.remember.action === "forgot" ? "Forgotten" : "Remembered"} for <a className="underline" href={`#/workflows/${encodeURIComponent(t.meta.remember.workflow)}`}>{t.meta.remember.workflow}</a></div>
                    <div className="mt-0.5 [overflow-wrap:anywhere]">{t.meta.remember.text}</div>
                    {!undone.includes(t.id) && (
                      <AsyncButton data-testid="assistant-remember-undo" variant="outline" className="mt-1.5 px-2 py-0.5 text-xs"
                        onClick={async () => {
                          const r = t.meta!.remember!;
                          try {
                            if (r.action === "added") await api("DELETE", `/api/notes/${r.id}`);
                            else if (r.action === "changed") await api("PATCH", `/api/notes/${r.id}`, { text: r.before });
                            else await api("POST", `/api/workflows/${encodeURIComponent(r.workflow)}/notes`, { text: r.before });
                            setUndone((ids) => [...ids, t.id]);
                            window.dispatchEvent(new CustomEvent("chief:notes"));
                          } catch (e: any) { setError(e.message); }
                        }}>Undo</AsyncButton>
                    )}
                  </div>
                )}
                {t.meta?.remember_error && (
                  <div data-testid="assistant-remember-error" className="mt-2 whitespace-pre-wrap rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-950"><b>Nothing was kept.</b> Chief did not accept the note:{"\n"}{t.meta.remember_error}</div>
                )}
                {t.meta?.fix && (
                  <div data-testid="assistant-fix" className="mt-2 rounded border border-teal-200 bg-teal-50 px-2 py-1.5 text-xs text-teal-950">
                    <div className="font-semibold">Corrected step {t.meta.fix.step} on run #{t.meta.fix.run_id}</div>
                    <div className="mt-0.5">{undone.includes(t.id) ? "Put back. The step is as it was before this answer." : t.meta.fix.summary}</div>
                    {!undone.includes(t.id) && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {/* The run's own steps as they are now: the page's Resume may bring in a newer workflow over this correction. */}
                      {i === turns.length - 1 && stopped && <AsyncButton data-testid="assistant-fix-resume" variant="default" className="px-2 py-0.5 text-xs" onClick={stopped.resume}>Resume run #{t.meta.fix.run_id}</AsyncButton>}
                      <AsyncButton data-testid="assistant-fix-undo" variant="outline" className="px-2 py-0.5 text-xs"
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
                      </div>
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
                <div className="mt-1 text-2xs text-slate-500 opacity-0 transition-opacity group-hover:opacity-100" data-testid="assistant-turn-meta">{t.meta?.adapter}{t.meta?.model ? ` · ${t.meta.model}` : ""}{SHOW_COST ? ` · ${usd(t.meta?.cost_usd)}` : ""}{t.meta?.run_id != null ? ` · run #${t.meta.run_id}` : ""}{t.meta?.resumed ? " · continued" : ""}</div>
              </div>
            ))}
            {busy && (
              <>
                {pending && !silent && <div data-testid="assistant-turn-pending" className="ml-8 whitespace-pre-wrap rounded-lg bg-slate-200 px-3 py-1.5 text-sm text-slate-900 dark:bg-slate-700 dark:text-slate-100">{pending}</div>}
                <div data-testid="assistant-thinking" className="mr-8 flex items-center gap-2 border-l-2 border-slate-200 px-2 py-1 text-sm text-slate-500"><Spinner /> {silent && pending ? "Looking at what went wrong…" : inDesigner ? "Working on the workflow…" : "Reading what Chief has recorded…"}</div>
              </>
            )}
          </div>}

          <div className={resting ? "flex items-center gap-1" : undefined}>
            <ErrorBox error={error} testid="assistant-error" />
            {folded && turns.length > 0 && !busy && (
              <Button variant="link" type="button" className={`h-auto text-xs text-slate-500 ${resting ? "order-last shrink-0 px-2" : "mb-1.5 px-0"}`} data-testid="assistant-unfold" title="Show what was said here" onClick={() => setFolded(false)}>{resting ? "Last answer" : "Show what was said here"}</Button>
            )}
            {used && turns.length === 0 && !busy && place !== "today" && (
              // `whitespace-normal` overrides Button's `whitespace-nowrap`: suggestions are whole sentences.
              <div className={`mb-2 flex gap-1 ${variant === "dock" ? "flex-wrap" : "flex-col"}`}>
                {suggestions.slice(0, variant === "dock" ? 3 : undefined).map((s, i) => (
                  <Button variant="outline" className={`h-auto justify-start whitespace-normal rounded-lg border border-slate-300 text-left leading-snug ${variant === "dock" ? "px-2 py-1 text-xs" : "w-full px-2.5 py-1.5 text-sm"}`} key={s} type="button" data-testid={`assistant-suggestion-${i}`} onClick={() => ask(s)}>{s}</Button>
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
            <Textarea ref={input} data-testid={boxTestid} data-bot-box="" rows={1} autoFocus={autoFocus} aria-label={placeholder} onFocus={() => setUsed(true)}
              className={`block w-full resize-none ${resting ? "border-0 shadow-none" : ""} ${place === "today" ? "text-base" : "text-sm leading-5"}`} style={{ minHeight: place === "today" ? "4rem" : open ? "3.75rem" : "2.25rem", maxHeight: "33vh" }}
              placeholder={offered ? "Your own answer…" : placeholder}
              value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={onKey} disabled={busy} />
            {matches?.(question)}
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
            {open && <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              {history}
              {shown && !busy && (
                <AsyncButton data-testid="assistant-new" variant="ghost" className="h-8 w-8 px-0 text-slate-600"
                  aria-label="Start over" title="Start over: this conversation stays under Past conversations" onClick={reset}>
                  <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
                </AsyncButton>
              )}
              {!busy && (
                <Button variant="ghost" size="sm" className="h-7 shrink-0 px-1.5 text-2xs text-slate-600" type="button" data-testid="assistant-link"
                  title="Link a file by its path: the bot may read it to answer, for the rest of this conversation. Keys, tokens and Chief's own data are refused"
                  onClick={() => setLinkDraft("")}>Link a file</Button>
              )}
              {!busy && (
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
              <span className="min-w-0 flex-1 text-2xs text-slate-500">{place === "today" && !shown ? "Chief finds the workflow, or puts one together. Nothing runs until you press Start." : ""}</span>
              {shown && !busy && designing != null && <Button variant="ghost" size="sm" type="button" className="h-7 px-1.5 text-2xs text-slate-600" data-testid="assistant-close" onClick={rest}>Hide</Button>}
              {/* "Stop", not "Cancel": Cancel means a run is finished for good (15.90); here the thread goes on. */}
              {busy
                ? <AsyncButton data-testid="assistant-cancel" variant="outline" className="shrink-0" busy={stopping} onClick={async () => { setStopping(true); await stop(); setStopping(false); }} title="Stop this answer. The conversation stays: ask something else straight after">Stop</AsyncButton>
                : <AsyncButton data-testid={sendTestid} variant="default" className="shrink-0" disabled={!question.trim()} onClick={() => ask(question)}>{designing != null ? "Send" : "Ask"}</AsyncButton>}
            </div>}
            {/* Who answers and what it may reach: there to be found, not to be read each time. Chosen in Settings. */}
            {info && shown && (
              <details data-testid="assistant-about" className="mt-1 text-2xs text-slate-500">
                <summary className="w-fit cursor-pointer">Answered by {agentName(info.adapter)}</summary>
                <div className="mt-1 [overflow-wrap:anywhere]">
                  <span data-testid="assistant-reach">{info.adapter}{info.model ? ` · ${info.model}` : ""} · {REACH_TOOLS[info.tools ?? "read-only"] ?? info.tools} · {info.mcp === "all" ? "every MCP server" : "no MCP"}</span>
                  {" · "}<span data-testid="assistant-folder">in {info.folder}</span>
                  {" · "}<a href="#/settings/advanced" className="text-primary hover:underline" data-testid="assistant-settings-link">Settings</a>
                </div>
                {!!info.actions?.length && (
                  <div data-testid="assistant-actions" className="mt-1">
                    <span data-testid="assistant-actions-summary">What it did ({info.actions.length} {info.actions.length === 1 ? "call" : "calls"})</span>
                    <ol className="mt-1 space-y-0.5">
                      {info.actions.slice(-12).map((a, i) => (
                        <li key={i} data-testid={`assistant-action-${i}`} className="mono truncate text-slate-600" title={`${a.tool} ${JSON.stringify(a.input)}`}>
                          <span className={a.isError ? "text-red-700" : "text-slate-800"}>{a.tool}</span>
                          {a.input != null && <span className="text-slate-500"> {JSON.stringify(a.input).slice(0, 80)}</span>}
                          {a.result != null && <span className="text-slate-400"> → {a.result.replace(/\s+/g, " ").slice(0, 60)}</span>}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </details>
            )}
          </div>
      </div>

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

/** ⌘K on a page that has no box of its own (26.7). Not a modal: the start form opens over it. */
export function AssistantDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <>
      <div data-testid="assistant-backdrop" className="fixed inset-0 z-40 bg-black/20" onClick={onClose} />
      <div role="dialog" aria-label="Ask, or say what you want done" data-testid="assistant-dialog"
        className="fixed inset-x-3 top-[10vh] z-40 mx-auto max-w-2xl rounded-lg border border-border bg-surface p-3 shadow-2xl">
        <Assistant place="chief" variant="dialog" placeholder="Ask, or say what you want done…" onClose={onClose} />
      </div>
    </>
  );
}
