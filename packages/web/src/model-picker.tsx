import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { agentName, get } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";

export interface ModelRef { agent: string; model: string | null }
interface Choice { value: string; label: string; description?: string }
interface Group { agent: string; name: string; models: Choice[]; note?: string; signIn?: boolean }
export interface AllModels { default: ModelRef; recent: ModelRef[]; groups: Group[] }

// One answer for every picker on the page: a CLI takes seconds to list its models.
let asked: Promise<AllModels> | null = null;
// Before any picker's own listener, so a change in Settings is asked about once.
window.addEventListener("chief:settings", () => { asked = null; });

export function useModels(): { all: AllModels | null; error: string | null; reload: (refresh?: boolean) => void } {
  const [all, setAll] = useState<AllModels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const read = () => {
    asked ??= get<AllModels>("/api/models/all");
    asked.then((r) => { if (live.current) { setAll(r); setError(null); } }).catch((e) => { asked = null; if (live.current) setError(e.message); });
  };
  useEffect(() => {
    live.current = true;
    read();
    const again = () => read();
    window.addEventListener("chief:settings", again);
    return () => { live.current = false; window.removeEventListener("chief:settings", again); };
  }, []);
  return { all, error, reload: (refresh = false) => { asked = refresh ? get<AllModels>("/api/models/all?refresh=1") : null; read(); } };
}

/** "Opus 5.5 (claude-opus-5-5)" is its name and its id: the name is enough. */
const plain = (label: string) => label.replace(/ \([a-z0-9][a-z0-9.:/[\]-]*\)$/, "");

export function modelName(m: ModelRef, all: AllModels | null): string {
  if (!m.model) return `${agentName(m.agent)}'s default`;
  const hit = all?.groups.find((g) => g.agent === m.agent)?.models.find((c) => c.value === m.model);
  return `${hit ? plain(hit.label) : m.model} · ${agentName(m.agent)}`;
}

/** As the server decides it (`cliWith`): a step that names only a model runs on the CLI that has it. */
export function stepModel(step: { agent?: string; model?: string }, workflowAgent: string, all: AllModels | null): ModelRef | null {
  if (step.agent) return { agent: step.agent, model: step.model || null };
  if (!step.model) return null;
  const has = (g: Group) => g.models.some((m) => m.value === step.model);
  const own = all?.groups.find((g) => g.agent === workflowAgent);
  const others = all && own?.models.length && !has(own) ? all.groups.filter(has) : [];
  return { agent: others.length === 1 ? others[0].agent : workflowAgent, model: step.model };
}

const SHOWN = 8;
const id = (m: ModelRef) => `${m.agent}-${m.model ?? "default"}`;

/** The one way to choose a model (26.6): by its name, whichever CLI has it. `none` is the choice of not choosing. */
export function ModelPicker({ value, onChange, testid, none, label, disabled, className = "w-full" }: {
  value: ModelRef | null;
  onChange: (m: ModelRef | null) => void;
  testid: string;
  none?: { label: string; uses?: ModelRef | null };
  /** What is being chosen, for a screen reader. */
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  const { all, error, reload } = useModels();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [whole, setWhole] = useState<string[]>([]);
  const [box, setBox] = useState<{ left: number; width: number; top?: number; bottom?: number; height: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(Math.max(r.width, 300), window.innerWidth - 16);
    const below = window.innerHeight - r.bottom - 12, up = below < 260 && r.top > below;
    setBox({ left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), width, height: Math.min(380, up ? r.top - 12 : below), ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
  };
  useEffect(() => {
    if (!open) return;
    place();
    // Captured: Escape closes the list and not the panel around it.
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); } };
    const onPress = (e: PointerEvent) => { const t = e.target as Node; if (!btn.current?.contains(t) && !pop.current?.contains(t)) setOpen(false); };
    const onScroll = (e: Event) => { if (!pop.current?.contains(e.target as Node)) place(); };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPress);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPress);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const choose = (m: ModelRef | null) => { setOpen(false); btn.current?.focus(); onChange(m); };
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const same = (a: ModelRef | null, b: ModelRef | null) => a?.agent === b?.agent && (a?.model ?? null) === (b?.model ?? null);

  const row = (m: ModelRef | null, text: string, sub: string | undefined, key: string) => (
    <Button key={key} variant="ghost" type="button" role="option" aria-selected={same(m, value)} data-testid={`${testid}-${key}`}
      className={`h-auto w-full flex-col items-start justify-start gap-0 whitespace-normal px-2 py-1.5 text-left ${same(m, value) ? "bg-accent" : ""}`} onClick={() => choose(m)}>
      <span className="text-sm [overflow-wrap:anywhere]">{text}</span>
      {sub && <span className="text-xs font-normal text-slate-500 [overflow-wrap:anywhere]">{sub}</span>}
    </Button>
  );
  const heading = (text: string) => <div className="px-2 pb-0.5 pt-2 text-2xs font-semibold uppercase tracking-wide text-slate-500">{text}</div>;

  const groups = (all?.groups ?? []).map((g) => {
    const own = g.models.find((m) => m.value === "default");
    const rows = [
      { ref: { agent: g.agent, model: null } as ModelRef, text: `${g.name}'s default`, sub: own ? "Whatever it uses by itself" : undefined, find: `${g.name} default` },
      ...g.models.filter((m) => m.value !== "default").map((m) => ({ ref: { agent: g.agent, model: m.value } as ModelRef, text: plain(m.label), sub: m.label === m.value ? undefined : m.description, find: `${g.name} ${m.label} ${m.value}` })),
    ].filter((r) => matches(r.find));
    // While searching everything that matches is shown; otherwise a long list starts short.
    const cut = !words.length && !whole.includes(g.agent) && rows.length > SHOWN + 2;
    return { ...g, rows: cut ? rows.slice(0, SHOWN) : rows, more: cut ? rows.length : 0 };
  });
  const found = groups.some((g) => g.rows.length);
  const recent = words.length ? [] : (all?.recent ?? []).filter((m) => m.model || all?.groups.some((g) => g.agent === m.agent));
  const missing = !!value && !!all && !all.groups.some((g) => g.agent === value.agent);

  const onArrows = (e: ReactKeyboardEvent) => {
    if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); pop.current?.querySelector<HTMLElement>('[role="option"]')?.click(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const rows = [...(pop.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[Math.max(0, Math.min(rows.length - 1, e.key === "ArrowDown" ? at + 1 : at - 1))]?.focus();
  };

  return (
    <>
      <Button ref={btn} variant="outline" type="button" disabled={disabled} data-testid={testid} data-agent={value?.agent ?? ""} data-model={value?.model ?? ""} data-loaded={!!all} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        className={`h-9 min-w-0 justify-between gap-2 px-2.5 font-normal ${className}`} onClick={() => { setOpen((v) => !v); setQuery(""); setWhole([]); }}>
        <span className="truncate">{value ? modelName(value, all) : none?.uses ? <>{modelName(none.uses, all)} <span className="text-slate-500">({none.label.toLowerCase()})</span></> : none?.label ?? "Choose a model…"}</span>
        <svg viewBox="0 0 10 6" aria-hidden="true" className="h-1.5 w-2.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1 1l4 4 4-4" /></svg>
      </Button>
      {missing && <span data-testid={`${testid}-missing`} className="mt-1 block text-xs text-amber-800">{agentName(value.agent)} is not installed, or is switched off in Settings › Agent CLIs.</span>}
      {open && box && createPortal(
        <div ref={pop} data-testid={`${testid}-list`} onKeyDown={onArrows}
          className="fixed z-50 flex flex-col overflow-hidden rounded-md border border-border bg-surface shadow-lg"
          style={{ left: box.left, width: box.width, top: box.top, bottom: box.bottom, maxHeight: box.height }}>
          <div className="border-b border-slate-200 p-2">
            <Input autoFocus data-testid={`${testid}-search`} aria-label="Search models" placeholder="Search models" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8" />
          </div>
          <div role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1">
            {!all && !error && <p className="px-2 py-2 text-xs text-slate-500">Asking your agent CLIs for their models…</p>}
            {error && <p data-testid={`${testid}-error`} className="px-2 py-2 text-xs text-red-700">The models could not be read: {error}. <Button variant="link" type="button" className="h-auto px-0 text-xs" onClick={() => reload()}>Try again</Button></p>}
            {none && matches(none.label) && row(null, none.label, none.uses ? modelName(none.uses, all) : undefined, "none")}
            {recent.length > 0 && <>{heading("Recent")}{recent.map((m) => row(m, modelName(m, all), undefined, `recent-${id(m)}`))}</>}
            {groups.map((g) => (g.rows.length > 0 || (!words.length && g.note)) && (
              <div key={g.agent} role="group" aria-label={g.name}>
                {heading(g.name)}
                {g.note && <p data-testid={`${testid}-note-${g.agent}`} className="px-2 py-1 text-xs text-amber-800">{g.note} {g.signIn && <Button variant="link" type="button" className="h-auto px-0 text-xs" data-testid={`${testid}-refresh`} onClick={() => reload(true)}>Check again</Button>}</p>}
                {!g.signIn && g.rows.map((r) => row(r.ref, r.text, r.sub, `option-${id(r.ref)}`))}
                {g.more > 0 && <Button variant="link" type="button" className="h-auto px-2 py-1 text-xs" data-testid={`${testid}-more-${g.agent}`} onClick={() => setWhole((w) => [...w, g.agent])}>All {g.more} from {g.name}</Button>}
              </div>
            ))}
            {all && !found && <p data-testid={`${testid}-empty`} className="px-2 py-2 text-xs text-slate-500">{all.groups.length ? "No model matches." : "No agent CLI was found. Install one, or set its path in Settings › Agent CLIs."}</p>}
          </div>
        </div>, document.body)}
    </>
  );
}
