import { JsonEditor } from "./json-editor";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { HELP } from "./help";
import { api, STATUS_COLOR } from "./api";
import { Button } from "./components/ui/button";
import { Spinner as UiSpinner } from "./components/ui/spinner";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { Label } from "./components/ui/label";
import { cn } from "./lib/utils";
import { Select } from "./components/ui/select";
import { Badge } from "./components/ui/badge";

/** Colours come from `STATUS_COLOR` (checked by E9.30-1); do not add a second palette. */
export function Status({ value, testid }: { value: string; testid?: string }) {
  return (
    <Badge data-testid={testid} data-status={value} variant="outline"
      className={cn("border-transparent font-semibold", STATUS_COLOR[value] ?? "bg-slate-200")}>
      {value.replace("_", " ")}
    </Badge>
  );
}

/** The one delete control (15.94–15.96). `label` is the required accessible name. */
export function TrashButton({ testid, label, title, size = "md", disabled, onClick }: {
  testid: string; label: string; title?: string; size?: "sm" | "md"; disabled?: boolean; onClick: () => void;
}) {
  return (
    <Button variant="ghost" type="button" data-testid={testid} aria-label={label} title={title ?? `${label}…`} disabled={disabled} onClick={onClick}
      className={cn("shrink-0 px-0 text-slate-500 hover:bg-red-50 hover:text-destructive", size === "sm" ? "h-7 w-7" : "h-8 w-8")}>
      <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 4.5h11M6 4.5V3.2c0-.4.3-.7.7-.7h2.6c.4 0 .7.3.7.7v1.3M4.2 4.5l.6 8.3c0 .5.4.9.9.9h4.6c.5 0 .9-.4.9-.9l.6-8.3M6.6 7v4M9.4 7v4" />
      </svg>
    </Button>
  );
}

export function ErrorBox({ error, testid = "error" }: { error: string | null; testid?: string }) {
  if (!error) return null;
  return (
    <div data-testid={testid} role="alert"
      className="mb-3 whitespace-pre-wrap rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-700">
      {error}
    </div>
  );
}

/** The "?" next to a setting (text in help.ts). Positioned against the window so a scrolling panel cannot clip it. */
export function Help({ id }: { id: string }) {
  const entry = HELP[id];
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  // maxHeight 0 means "not placed yet".
  const [pos, setPos] = useState({ top: 0, left: 0, maxHeight: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const open = hover || pinned;
  // Never cover the "?": a bubble over its own button swallows the click that closes it.
  useLayoutEffect(() => {
    if (!open || !btn.current || !bubble.current) return;
    const r = btn.current.getBoundingClientRect(), edge = 8, gap = 6;
    const below = window.innerHeight - edge - (r.bottom + gap), above = r.top - gap - edge;
    const down = below >= above;
    const maxHeight = Math.max(60, down ? below : above);
    const h = Math.min(bubble.current.offsetHeight, maxHeight);
    const top = down ? r.bottom + gap : Math.max(edge, r.top - gap - h);
    const left = Math.max(edge, Math.min(r.left - edge, window.innerWidth - 328));
    if (Math.abs(pos.top - top) < 0.5 && pos.left === left && pos.maxHeight === maxHeight) return;
    setPos({ top, left, maxHeight });
  }, [open, pos.top, pos.left, pos.maxHeight]);
  if (!entry) return null;
  return (
    <span className="ml-1 inline-block align-middle" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <Button variant="outline" className="h-4 w-4 rounded-full border border-slate-400 font-bold leading-none focus:outline-2 focus:outline-ring" ref={btn} type="button" data-testid={`help-${id}`} aria-label="What is this?" aria-expanded={open} // Inside a <label>: without preventDefault a click would move the cursor into the field.
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setPinned((p) => !p); }}
        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setPinned(true); }}
        onBlur={() => setPinned(false)}
        onKeyDown={(e) => { if (e.key === "Escape") { setPinned(false); setHover(false); } }}>?</Button>
      {open && (
        <span ref={bubble} role="tooltip" data-testid={`help-text-${id}`}
          style={{ position: "fixed", top: pos.top, left: pos.left, maxHeight: pos.maxHeight ? `${pos.maxHeight}px` : "calc(100vh - 16px)" }}
          className="z-50 block w-80 overflow-auto rounded border border-slate-300 bg-surface p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-slate-700 shadow-xl">
          <span className="block whitespace-pre-line">{entry.text}</span>
          {entry.use && <><span className="mt-2 block font-semibold text-slate-500">Use case</span><span data-testid={`help-use-${id}`} className="block">{entry.use}</span></>}
          {entry.example && <><span className="mt-2 block font-semibold text-slate-500">Example</span><code data-testid={`help-example-${id}`} className="mono mt-0.5 block whitespace-pre-wrap rounded bg-slate-100 p-1.5 text-slate-800">{entry.example}</code></>}
        </span>
      )}
    </span>
  );
}

/** `hint` is text under the field; it may be marked up (a warning in amber, for instance). */
export function Field({ label, children, hint, help }: { label: string; children: ReactNode; hint?: ReactNode; help?: string }) {
  return (
    <label className="mb-3 block min-w-0">
      <Label asChild><span className="label">{label}{help && <Help id={help} />}</span></Label>
      {children}
      {/* `overflow-wrap:anywhere`: a long path must wrap, not widen the page (E9.28-2). */}
      {hint && <span className="mt-1 block text-sm text-slate-500 [overflow-wrap:anywhere]">{hint}</span>}
    </label>
  );
}

/** Radix dialog (focus trap, scroll lock, Escape). `testid` is on the content. */
export function Modal({ title, children, onClose, testid }: { title: string; children: ReactNode; onClose: () => void; testid?: string }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent data-testid={testid} aria-describedby={undefined} className="max-h-[85vh] w-[640px] overflow-auto">
        <div className="mb-3 flex items-center justify-between gap-3">
          <DialogTitle className="text-lg">{title}</DialogTitle>
          <Button variant="ghost" size="icon-sm" className="text-slate-500" type="button" data-testid="modal-close" aria-label="Close" title="Close (Escape)" onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </Button>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return <UiSpinner className={className} />;
}

/** For any action that calls the server: spinner while `onClick` runs, same size, not re-clickable. */
export function AsyncButton({ onClick, busy, disabled, className, variant = "outline", size = "default", children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  onClick: () => unknown; busy?: boolean; variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "xs" | "lg" | "icon" | "icon-sm";
}) {
  const [running, setRunning] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const spinning = running || !!busy;
  const click = async () => {
    if (spinning) return;
    setRunning(true);
    try { await onClick(); } finally { if (mounted.current) setRunning(false); }
  };
  return (
    <Button variant={variant} size={size} {...rest} className={cn("relative", className)} disabled={disabled || spinning} aria-busy={spinning || undefined} onClick={click}>
      {/* `contents` keeps the button's inline-flex layout for icon + label. */}
      <span className={`contents ${spinning ? "invisible" : ""}`}>{children}</span>
      {spinning && <span className="absolute inset-0 flex items-center justify-center"><Spinner /></span>}
    </Button>
  );
}

/** Only these can be deleted. */
export const FINISHED = ["completed", "failed", "reverted", "cancelled"];

export function ConfirmDeleteRuns({ ids, onDone, onClose }: { ids: number[]; onDone: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = ids.length === 1;
  const confirm = async () => {
    setBusy(true); setError(null);
    try { await api("POST", "/api/runs/delete", { ids }); onDone(); } catch (e: any) { setError(e.message); setBusy(false); }
  };
  return (
    <Modal title={one ? `Delete run #${ids[0]}?` : `Delete ${ids.length} runs?`} onClose={onClose} testid="confirm-delete">
      <ErrorBox error={error} testid="confirm-delete-error" />
      <p className="mb-2 text-sm">{one ? "The run and everything recorded for it" : "These runs and everything recorded for them"} (steps, gate answers, side effects, the replay) will be deleted. <b>This cannot be undone.</b></p>
      <p className="mb-4 text-sm text-slate-600">What {one ? "the run" : "they"} changed outside Chief — a message sent, a document written — stays as it is. Deleting the run removes the record only.</p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" data-testid="confirm-delete-keep"  disabled={busy} onClick={onClose}>Keep</Button>
        <AsyncButton data-testid="confirm-delete-yes" variant="destructive" busy={busy} onClick={confirm}>{one ? "Delete run" : `Delete ${ids.length} runs`}</AsyncButton>
      </div>
    </Modal>
  );
}

export const PAGE_SIZES = [25, 50, 100];

export function Pager({ page, perPage, total, onPage, onPerPage, sizes = PAGE_SIZES, testid = "pager" }: { page: number; perPage: number; total: number; onPage: (p: number) => void; onPerPage: (n: number) => void; sizes?: number[]; testid?: string }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const from = total ? (page - 1) * perPage + 1 : 0, to = Math.min(page * perPage, total);
  return (
    <div data-testid={testid} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
      <span data-testid={`${testid}-range`}>{total ? `${from}–${to} of ${total}` : "None"}</span>
      <label className="flex items-center gap-2">Per page
        <Select className="w-20" data-testid={`${testid}-size`}  value={perPage} onChange={(e) => onPerPage(Number(e.target.value))}>
          {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" data-testid={`${testid}-prev`}  disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <span data-testid={`${testid}-page`} className="whitespace-nowrap">Page {page} of {pages}</span>
        <Button variant="outline" data-testid={`${testid}-next`}  disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}

/** Text area bound to a JSON value. Invalid JSON is flagged and not propagated. */
export function JsonField({ value, onChange, testid, rows = 4, placeholder }: { value: unknown; onChange: (v: unknown) => void; testid?: string; rows?: number; placeholder?: string }) {
  const asText = (v: unknown) => (v === undefined || v === null ? "" : JSON.stringify(v, null, 2));
  const [text, setText] = useState(asText(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { if (!bad) setText((t) => { try { return JSON.stringify(t.trim() ? JSON.parse(t) : undefined) === JSON.stringify(value ?? undefined) ? t : asText(value); } catch { return asText(value); } }); }, [value, bad]);
  return (
    <>
      <JsonEditor testid={testid} rows={rows} placeholder={placeholder} invalid={bad} value={text}
        onChange={(t) => {
          setText(t);
          if (!t.trim()) { setBad(false); onChange(undefined); return; }
          try { onChange(JSON.parse(t)); setBad(false); } catch { setBad(true); }
        }} />
      {bad && <span className="text-xs text-red-700">The last valid value is kept.</span>}
    </>
  );
}

export function useHashRoute(): string[] {
  // A `?query` in the hash is excluded from the parts; `hashQuery` reads it.
  const read = () => window.location.hash.replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean).map(decodeURIComponent);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const on = () => setParts(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return parts;
}

export const go = (path: string) => { window.location.hash = path; };

/** The `?name=value` pairs in the hash (`#/runs?tab=runs`). */
export function hashQuery(): URLSearchParams {
  const q = window.location.hash.split("?")[1];
  return new URLSearchParams(q ?? "");
}

// Drafts: stored in chief's SQLite `draft` schema, never browser storage. Loaded once at start-up, written through.

const cache = new Map<string, unknown>();
let seq = Date.now() * 1000;
let inFlight = 0;
const track = (d: number) => { inFlight += d; (window as any).__chiefDraftWrites = inFlight; };

function send(method: string, url: string, body?: unknown) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  track(1);
  // keepalive survives a refresh; browsers cap it at 64 KB.
  fetch(url, { method, body: payload, headers: payload ? { "Content-Type": "application/json" } : undefined, keepalive: !payload || payload.length < 60_000 })
    .catch(() => { /* the draft stays in memory; the next change tries again */ })
    .finally(() => track(-1));
}

/** Called once before the app renders. */
export async function loadDrafts(): Promise<void> {
  track(0);
  try {
    const res = await fetch("/api/drafts");
    if (res.ok) for (const [k, v] of Object.entries(await res.json())) cache.set(k, v);
  } catch { /* start without drafts */ }
  // Clean up legacy localStorage drafts.
  try { for (const k of Object.keys(localStorage)) if (k.startsWith("chief:draft:")) localStorage.removeItem(k); } catch { /* ignore */ }
}

export function readDraft<T = any>(key: string): T | null {
  return cache.has(key) ? (cache.get(key) as T) : null;
}
export function writeDraft(key: string, value: unknown) {
  cache.set(key, value);
  send("PUT", `/api/drafts/${encodeURIComponent(key)}`, { value, seq: ++seq });
}
export function removeDraft(key: string) {
  if (!cache.has(key)) return;
  cache.delete(key);
  send("DELETE", `/api/drafts/${encodeURIComponent(key)}?seq=${++seq}`);
}
export function removeDrafts(prefix: string) {
  let any = false;
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) { cache.delete(k); any = true; }
  if (any) send("DELETE", `/api/drafts?prefix=${encodeURIComponent(prefix)}&seq=${++seq}`);
}

/** Below this window width the designer goes compact (a 14-inch laptop is about 1512 px). */
export const COMPACT_BELOW = 1600;
export function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

/** State persisted as a draft; removed when it equals `initial` again or on `clear`. */
export function useDraft<T>(key: string, initial: T): [T, (v: T | ((prev: T) => T)) => void, () => void] {
  const [value, setValue] = useState<T>(() => readDraft<T>(key) ?? initial);
  useEffect(() => {
    if (JSON.stringify(value) === JSON.stringify(initial)) removeDraft(key); else writeDraft(key, value);
    // `initial` is a constant per call site.
  }, [key, value]);
  const clear = useCallback(() => { removeDraft(key); setValue(initial); }, [key]);
  return [value, setValue, clear];
}

export interface RightPanelResize {
  width: number;
  min: number;
  max: number;
  dragging: boolean;
  onPointerDown: (e: ReactPointerEvent) => void;
  onKeyDown: (e: ReactKeyboardEvent) => void;
  reset: () => void;
}

/** Right-hand panel resize (15.126). Width is saved as a draft only when a drag ends; clamped to the viewport. */
export function useRightPanelResize({
  draftKey,
  defaultWidth,
  minWidth = 360,
  maxWidth,
}: {
  draftKey: string;
  defaultWidth: number | ((winWidth: number) => number);
  minWidth?: number;
  maxWidth?: (winWidth: number) => number;
}): RightPanelResize {
  const [savedWidth, setSavedWidth] = useDraft(draftKey, 0);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const winWidth = useWindowWidth();

  const bounds = (vw: number) => {
    const lo = Math.min(minWidth, vw);
    const rawHi = vw < 640 ? vw : (maxWidth ? maxWidth(vw) : Math.round(vw * 0.85));
    const hi = Math.min(vw, Math.max(lo, rawHi));
    return { lo, hi };
  };
  const clamp = (w: number, vw = window.innerWidth) => {
    const { lo, hi } = bounds(vw);
    return Math.round(Math.min(Math.max(w, lo), hi));
  };

  const { lo: min, hi: max } = bounds(winWidth);
  const resolvedDefault = typeof defaultWidth === "function" ? defaultWidth(winWidth) : defaultWidth;
  const width = clamp(dragWidth ?? (savedWidth || resolvedDefault), winWidth);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX, startW = width;
    let last = startW, moved = false;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => {
      const next = clamp(startW + (startX - ev.clientX));
      if (next !== startW) moved = true;
      last = next;
      setDragWidth(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (moved) setSavedWidth(last);
      setDragWidth(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowLeft") { e.preventDefault(); setSavedWidth(clamp(width + step)); }
    if (e.key === "ArrowRight") { e.preventDefault(); setSavedWidth(clamp(width - step)); }
  };

  const reset = () => setSavedWidth(0);

  return { width, min, max, dragging: dragWidth !== null, onPointerDown, onKeyDown, reset };
}

export function PanelResizeHandle({ testid, label, resize }: { testid: string; label: string; resize: RightPanelResize }) {
  return (
    <div
      data-testid={testid}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      aria-valuenow={resize.width}
      aria-valuemin={resize.min}
      aria-valuemax={resize.max}
      title="Drag to resize · double-click to reset"
      className={`group absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none outline-none ${resize.dragging ? "bg-primary/30" : "hover:bg-primary/20 focus-visible:bg-primary/20"}`}
      onPointerDown={resize.onPointerDown}
      onDoubleClick={resize.reset}
      onKeyDown={resize.onKeyDown}
    >
      <span className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 ${resize.dragging ? "bg-primary" : "bg-transparent group-hover:bg-primary group-focus-visible:bg-primary"}`} />
    </div>
  );
}
