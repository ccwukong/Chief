import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { agentList, get } from "./api";
import { Designer } from "./pages/designer";
import { RunDetail } from "./pages/run-detail";
import { Runs } from "./pages/runs";
import { Settings } from "./pages/settings";
import { Schedules } from "./pages/schedules";
import { Library } from "./pages/library";
import { Today } from "./pages/today";
import { WorkflowPage } from "./pages/workflow";
import { StartRunHost } from "./start-run";
import { Assistant } from "./assistant";
import { WorkflowSwitcher } from "./designer/workflow-menu";
import { go, readDraft, removeDraft, useDraft, useHashRoute, useWindowWidth, writeDraft } from "./ui";
import { cn } from "./lib/utils";
import { usePolling } from "./polling";
import { Button } from "./components/ui/button";
import { Separator } from "./components/ui/separator";

/** Must match API_LEVEL in the server. */
const REQUIRED_API = 20;

const NAV = [["today", "Today"], ["workflows", "Workflows"], ["library", "Gists"]] as const;
/** One rail item, four tabs. Each keeps its address, and the open workflow travels with the tab (23.3). The canvas is last (25.7). */
const WORKFLOW_TABS = [["workflows", "Overview"], ["runs", "Runs"], ["schedules", "Schedules"], ["designer", "Advanced"]] as const;
const isWorkflowTab = (p: string) => WORKFLOW_TABS.some(([k]) => k === p);

/** The canvas keeps the last workflow in the address. All workflows is a list or a filter on the other tabs, not a canvas. */
function workflowTabHref(tab: string, workflow: string, showingAll: boolean): string {
  if (tab === "workflows") return workflow && !showingAll ? `#/workflows/${encodeURIComponent(workflow)}` : "#/workflows";
  if (tab === "designer" && workflow) return `#/designer/${encodeURIComponent(workflow)}`;
  if (tab === "runs" || tab === "schedules" || tab === "designer") return `#/${tab}`;
  return "#/runs";
}
function carryWorkflow(tab: string, workflow: string, showingAll: boolean) {
  if (tab !== "runs" && tab !== "schedules") return;
  const filter = showingAll ? "" : workflow;
  if (filter) {
    writeDraft("runs:workflow", filter);
    writeDraft("schedule:new:workflow", filter);
  } else {
    removeDraft("runs:workflow");
    removeDraft("schedule:new:workflow");
  }
}
const SETTINGS = ["settings", "Settings"] as const;
const RAIL_RULE = "mx-2 my-2.5 w-auto";

const NAV_ITEM_COMPACT = "flex-col gap-0.5 px-0 py-1.5 md:justify-center md:px-0 text-[10px] leading-none";
// One line: a wrapped caption breaks the rail layout.
const CAPTION = "block w-full min-w-0 truncate px-0.5 text-center leading-[1.1]";
/** The highlight covers the icon and its caption (15.73). */
const SELECTED = "bg-accent text-primary";
const ICON_BOX = "flex items-center justify-center py-0.5 w-full";

/** 24 px grid, stroked in currentColor. */
const PATHS: Record<string, string> = {
  today: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  runs: "M4 6h16M4 12h16M4 18h10",
  designer: "M6 4h4v4H6zM14 16h4v4h-4zM8 8v4a4 4 0 0 0 4 4h2",
  schedules: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  library: "M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10M9 8h5",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  gates: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  menu: "M4 6h16M4 12h16M4 18h16",
  collapse: "M11 17l-5-5 5-5M18 17l-5-5 5-5",
  expand: "M13 17l5-5-5-5M6 17l5-5-5-5",
  close: "M6 6l12 12M18 6L6 18",
};
/** Optical size correction per glyph, scaled about the centre (the gear's path spans more of the grid). */
const ICON_SCALE: Record<string, number> = { settings: 0.86 };

const Icon = ({ name, className = "h-5 w-5" }: { name: string; className?: string }) => (
  <svg viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} transform={ICON_SCALE[name] ? `translate(12 12) scale(${ICON_SCALE[name]}) translate(-12 -12)` : undefined} />
  </svg>
);

/** The sparkle every AI feature in chief carries. */
function Sparkle() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4 shrink-0">
      <path d="M8 1.5l1.4 3.9 3.9 1.4-3.9 1.4L8 12.1 6.6 8.2 2.7 6.8l3.9-1.4z" fill="currentColor" />
      <path d="M12.6 10.4l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="currentColor" />
    </svg>
  );
}

function RailItem({ text, icon, href, testid, captionTestid, active, pressed, title, onClick, ...rest }: {
  text: string; icon: ReactNode; href?: string; testid: string; captionTestid: string;
  active: boolean; pressed?: boolean; title?: string; onClick?: () => void;
  "aria-current"?: "page"; "aria-controls"?: string;
}) {
  const inner = (
    <>
      <span className={ICON_BOX}>{icon}</span>
      <span data-testid={captionTestid} className={cn("hidden md:block", CAPTION)}>{text}</span>
    </>
  );
  const className = cn(
    "group flex items-center rounded-md text-sm font-medium transition-colors",
    NAV_ITEM_COMPACT,
    active ? SELECTED : "text-slate-700 hover:bg-slate-100",
  );
  return href
    ? <a href={href} data-testid={testid} title={title} onClick={onClick} className={className} {...rest}>{inner}</a>
    // `h-auto` overrides Button's `h-9`, which clips the caption.
    : <Button variant="ghost" type="button" data-testid={testid} title={title} onClick={onClick} aria-pressed={pressed} className={cn("h-auto text-left", className)} {...rest}>{inner}</Button>;
}

export function App() {
  const route = useHashRoute();
  const page = route[0] === "gists" ? "library" : route[0] ?? "today";
  // Last Workflows tab, in memory only: nothing is stored in the browser (E9.6-3).
  const [lastTab, setLastTab] = useState("workflows");
  useEffect(() => { if (isWorkflowTab(page)) setLastTab(page); }, [page]);
  // The last concrete workflow. "" on the menu means every workflow, and Design still returns to this one.
  const [workflow, setWorkflow] = useState(() => readDraft<string>("workflow:last") || readDraft<string>("runs:workflow") || "");
  const [all, setAll] = useState(() => !readDraft<string>("runs:workflow"));
  const [unsavedLabel, setUnsavedLabel] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => setUnsavedLabel((e as CustomEvent<string>).detail || null);
    window.addEventListener("chief:workflow-label", on);
    return () => window.removeEventListener("chief:workflow-label", on);
  }, []);
  useEffect(() => {
    // The list is every workflow, on the tabs beside it too.
    if (page === "workflows" && !route[1]) {
      setAll(true);
      removeDraft("runs:workflow");
      removeDraft("schedule:new:workflow");
    }
    if ((page === "designer" || page === "workflows") && route[1]) {
      setWorkflow(route[1]);
      setAll(false);
      writeDraft("workflow:last", route[1]);
      writeDraft("runs:workflow", route[1]);
      writeDraft("schedule:new:workflow", route[1]);
    }
  }, [page, route[1]]);
  const chooseWorkflow = useCallback((name: string) => {
    if (!name) {
      setAll(true);
      removeDraft("runs:workflow");
      removeDraft("schedule:new:workflow");
      if (page === "workflows") go("/workflows");
      return;
    }
    setAll(false);
    setWorkflow(name);
    writeDraft("workflow:last", name);
    writeDraft("runs:workflow", name);
    writeDraft("schedule:new:workflow", name);
    if (page === "designer" || page === "workflows") go(`/${page}/${encodeURIComponent(name)}`);
  }, [page]);
  // The open workflow was deleted: forget it, so Design does not open a missing canvas.
  const forgetWorkflow = useCallback(() => {
    setAll(true);
    setWorkflow("");
    removeDraft("workflow:last");
    removeDraft("runs:workflow");
    removeDraft("schedule:new:workflow");
  }, []);
  const menuValue = page === "designer" || page === "workflows" ? (route[1] ?? "") : (all ? "" : workflow);
  const runFocus = all ? "" : workflow;
  const [waiting, setWaiting] = useState<{ id: number; run_id: number; node_id: string | null; kind: string; reason: string; payload: any }[]>([]);
  const [stale, setStale] = useState(false);
  /** Usable agent CLIs (found and switched on); empty means nothing can run (15.15). */
  const [adapters, setAdapters] = useState<string[] | null>(null);
  /** Found, on or off: distinguishes "switched off" from "not installed" in the warnings. */
  const [found, setFound] = useState<string[]>([]);
  const routeKey = route.join("/");
  // Re-fetched on navigation so switching a CLI on in Settings needs no reload.
  useEffect(() => {
    get("/api/meta").then((m) => {
      setStale(!(Number(m?.api) >= REQUIRED_API));
      setAdapters(Array.isArray(m?.usable_adapters) ? m.usable_adapters : null);
      setFound(Array.isArray(m?.found_providers) ? m.found_providers : []);
    }).catch(() => { setStale(true); setAdapters(null); setFound([]); });
  }, [routeKey]);
  const noAgent = adapters !== null && adapters.length === 0;

  // Polled: a gate can open in a run driven by another process. Only a newer answer is applied: a slow reply that
  // arrives after a later one would otherwise put back gates already answered (the bell once stayed at 2).
  const gatesAsked = useRef(0);
  const gatesShown = useRef(0);
  const loadGates = useCallback(() => { // Wait steps are parked on the clock, not on a person (17.1).
    const n = ++gatesAsked.current;
    void get("/api/gates").then((gs: any[]) => {
      if (n < gatesShown.current) return;
      gatesShown.current = n;
      setWaiting(gs.filter((g) => g.reason !== "wait"));
    }).catch(() => {}); }, []);
  usePolling(loadGates, 2500);

  const width = useWindowWidth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useDraft("ui:assistant-open", false);
  // Pages open the assistant by dispatching `chief:open-assistant` on window.
  useEffect(() => {
    const on = () => setAssistantOpen(true);
    window.addEventListener("chief:open-assistant", on);
    return () => window.removeEventListener("chief:open-assistant", on);
  }, []);
  useEffect(() => setMenuOpen(false), [routeKey]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const badgeCount = waiting.length + (noAgent ? 1 : 0);
  const gatesHref = waiting.length ? `#/runs/${waiting[0].run_id}` : noAgent ? "#/settings/agents" : "#/runs";
  const gatesText = noAgent && !waiting.length ? "No agent CLI configured" : `${waiting.length} gate${waiting.length === 1 ? "" : "s"} waiting`;
  const gatesTone = noAgent && !waiting.length ? "bg-red-100 text-red-900" : waiting.length ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-500";


  /** Tabs and the workflow menu: in the header on wide windows, in a row of their own on narrow ones. */
  const workflowChrome = (className: string) => isWorkflowTab(page) && (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <nav data-testid="workflows-tabs" aria-label="Workflows" className="flex shrink-0 items-stretch gap-1 self-stretch max-md:max-w-full max-md:flex-wrap">
        {WORKFLOW_TABS.map(([key, text]) => (
          <a key={key} href={workflowTabHref(key, workflow, all)} data-testid={`workflows-tab-${key}`} aria-current={page === key ? "page" : undefined}
            onClick={() => carryWorkflow(key, workflow, all)}
            className={cn("-mb-px flex items-center border-b-2 px-3 py-2 text-sm max-md:px-2", page === key ? "border-slate-900 font-medium text-slate-900" : "border-transparent text-slate-500 hover:text-slate-900")}>
            {text}
          </a>
        ))}
      </nav>
      <WorkflowSwitcher page={page} value={menuValue} unsavedLabel={page === "designer" ? unsavedLabel : null} onChoose={chooseWorkflow} />
    </div>
  );
  return (
    <div className="flex h-full flex-col md:flex-row">
      <header className="flex items-center gap-3 border-b border-slate-200 bg-surface px-4 py-2 md:hidden" data-testid="mobile-bar">
        <Button variant="outline" className="p-1.5" data-testid="nav-menu" aria-label="Open the navigation" aria-expanded={menuOpen} aria-controls="sidenav" onClick={() => setMenuOpen(true)}>
          <Icon name="menu" />
        </Button>
        <a href="#/today" className="text-lg font-bold tracking-tight">Chief</a>
        <a href={gatesHref} data-testid="gates-badge-bar" data-count={badgeCount} data-no-agent={noAgent || undefined} className={`ml-auto rounded px-2 py-1 text-xs font-semibold ${gatesTone}`}>{gatesText}</a>
      </header>
      {menuOpen && <div data-testid="nav-backdrop" className="fixed inset-0 z-40 bg-black/30 md:hidden" onClick={() => setMenuOpen(false)} />}

      <aside id="sidenav" data-testid="sidenav" data-collapsed="true" data-open={menuOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-surface transition-transform md:static md:z-auto md:translate-x-0 md:transition-[width] ${menuOpen ? "translate-x-0 shadow-xl" : "-translate-x-full"} md:w-[72px]`}>
        <div className="flex items-center justify-between gap-2 py-3 pl-5 pr-3 md:flex-col md:px-0">
          <a href="#/today" className="flex items-center gap-2 py-1 text-lg font-bold tracking-tight" data-testid="brand" title="Chief">
            <img src="/logo.svg" alt="" data-testid="brand-logo" className="h-7 w-7 shrink-0 rounded-md" /><span className="md:sr-only">Chief</span>
          </a>
          <Button variant="outline" className="p-1.5 md:hidden" data-testid="nav-close" aria-label="Close the navigation" title="Close the navigation" onClick={() => setMenuOpen(false)}>
            <Icon name="close" className="h-4 w-4" />
          </Button>
        </div>
        <nav className={"flex flex-col gap-1 md:px-1.5"} aria-label="Main">
          <Separator className={RAIL_RULE} data-testid="rail-rule-top" />
          {NAV.map(([key, text]) => {
            const here = key === "workflows" ? isWorkflowTab(page) : page === key;
            return (
              <RailItem key={key} text={text} icon={<Icon name={key === "workflows" ? "designer" : key} className="h-[18px] w-[18px]" />}
                href={key === "workflows" ? workflowTabHref(here ? page : lastTab, workflow, all) : key === "library" ? "#/gists" : `#/${key}`} testid={`nav-${key}`} captionTestid={`nav-${key}-caption`}
                active={here && !assistantOpen} aria-current={here && !assistantOpen ? "page" : undefined}
                onClick={() => { if (key === "workflows") carryWorkflow(here ? page : lastTab, workflow, all); if (assistantOpen) setAssistantOpen(false); }} />
            );
          })}
          {/* chief bot: a toggle, not a page. */}
          <RailItem text="Chief" icon={<Sparkle />} testid="nav-assistant"
            captionTestid="nav-assistant-caption" active={assistantOpen} pressed={assistantOpen} aria-controls="assistant-panel"
            title="Chief bot" onClick={() => setAssistantOpen(!assistantOpen)} />
          <Separator className={RAIL_RULE} data-testid="rail-rule-settings" />
          <RailItem text={SETTINGS[1]} icon={<Icon name="settings" className="h-[18px] w-[18px]" />}
            href={`#/${SETTINGS[0]}`} testid={`nav-${SETTINGS[0]}`} captionTestid={`nav-${SETTINGS[0]}-caption`}
            active={page === SETTINGS[0] && !assistantOpen} aria-current={page === SETTINGS[0] && !assistantOpen ? "page" : undefined}
            onClick={() => { if (assistantOpen) setAssistantOpen(false); }} />
        </nav>
      </aside>
      <Assistant open={assistantOpen} setOpen={setAssistantOpen}
        runId={page === "runs" && route[1] && Number.isInteger(Number(route[1])) ? Number(route[1]) : null}
        designing={page === "designer" ? route[1] ?? "" : null} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div data-testid="app-header" className="hidden h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-surface px-4 md:flex">
          {/* Pages portal their own controls into #page-bar. */}
          {width >= 768 && workflowChrome("self-stretch flex-nowrap")}
          <div id="page-bar" data-testid="page-bar" className="flex min-w-0 flex-1 items-center" />
          <Notifications waiting={waiting} noAgent={noAgent} found={found} route={routeKey} />
        </div>
        {noAgent && (
          <div data-testid="no-agent-cli" role="alert" data-found={found.length} className="border-b border-red-300 bg-red-50 py-2 text-sm text-red-900">
            <div className="page-width">
              {found.length ? <>
                <b>Every agent CLI is switched off, so Chief cannot run a workflow.</b>{" "}
                {agentList(found)} {found.length === 1 ? "was" : "were"} found on this machine, so this is not an
                installation problem.{" "}
              </> : <>
                <b>No agent CLI is set up, so Chief cannot run a workflow.</b> A step needs one of the agent CLIs
                (Claude Code, Codex, Grok Build, Antigravity or OpenCode) installed.{" "}
              </>}
              <a data-testid="no-agent-cli-settings" className="underline font-medium" href="#/settings/agents">
                Open Settings › Agent CLIs
              </a>{" "}
              {found.length ? "to switch one on." : "to see what Chief looked for."} You can still draw a workflow
              and read its runs.
            </div>
          </div>
        )}
        {stale && (
          <div data-testid="stale-server" role="alert" className="border-b border-red-300 bg-red-50 py-2 text-sm text-red-900">
            <div className="page-width"><b>The Chief server that is running is older than this page.</b> Some things will not work (for example model lists and autosave) until you restart it: stop <code>chief serve</code> and start it again, then reload.</div>
          </div>
        )}
        {width < 768 && workflowChrome("flex-wrap border-b border-slate-200 bg-surface px-4")}
        <main className="min-h-0 flex-1 overflow-auto" data-testid={`page-${page}`}>
          {/* #/runs/37 opens over the list; #/runs/37/full (or a narrow window) shows the run alone. */}
          {page === "today" && <Today />}
          {page === "workflows" && <WorkflowPage name={route[1] ?? null} onMissing={forgetWorkflow} />}
          {page === "runs" && (route[1] && (route[2] === "full" || width < 1024)
            ? <RunDetail key={route[1]} id={Number(route[1])} />
            : <Runs openId={route[1] ? Number(route[1]) : null} focus={runFocus} onFocus={forgetWorkflow} />)}
          {page === "designer" && <Designer name={route[1] ?? null} />}
          {page === "schedules" && <Schedules focus={runFocus} />}
          {page === "library" && <Library />}
          {page === "settings" && <Settings />}
          {!["today", "workflows", "runs", "designer", "schedules", "library", "settings"].includes(page) && <div className="p-6">Page not found.</div>}
        </main>
      </div>
      <StartRunHost />
    </div>
  );
}


/** The bell: waiting gates plus the no-agent-CLI condition. */
function Notifications({ waiting, noAgent, found, route }: { waiting: { id: number; run_id: number; node_id: string | null; kind: string; reason: string; payload: any }[]; noAgent: boolean; found: string[]; route: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as globalThis.Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mousedown", onDown); };
  }, [open]);
  const count = waiting.length + (noAgent ? 1 : 0);
  const text = noAgent && !waiting.length ? (found.length ? "Every agent CLI is switched off" : "No agent CLI configured") : `${waiting.length} gate${waiting.length === 1 ? "" : "s"} waiting`;
  const urgent = noAgent || waiting.length > 0;
  const what = (g: { reason: string; kind: string }) => (g.reason === "needs_input" ? "The step asks you" : g.reason === "budget" ? "Budget reached" : `${g.kind} gate`);
  return (
    <div ref={box} className="relative">
      <Button variant="ghost" type="button" data-testid="gates-badge" data-count={count} aria-haspopup="true" aria-expanded={open} title={text} onClick={() => setOpen(!open)}
        className={`relative flex items-center rounded-full p-2 ${noAgent ? "text-red-700 hover:bg-red-50" : waiting.length ? "text-amber-700 hover:bg-amber-50" : "text-slate-500 hover:bg-slate-100"} ${urgent ? `after:absolute after:-right-0.5 after:-top-0.5 after:flex after:h-4 after:min-w-4 after:items-center after:justify-center after:rounded-full after:px-1 after:text-2xs after:font-bold after:text-white after:content-[attr(data-count)] ${noAgent ? "after:bg-red-600" : "after:bg-amber-500"}` : ""}`}>
        <Icon name="gates" className="h-5 w-5" /><span className="sr-only">{text}</span>
      </Button>
      {open && (
        <div data-testid="notifications" role="menu" className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded border border-slate-200 bg-surface shadow-xl">
          <div className="border-b border-slate-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{urgent ? "Needs you" : "Notifications"}</div>
          {noAgent && (
            <a role="menuitem" href="#/settings/agents" data-testid="notification-no-agent" onClick={() => setOpen(false)}
              className="block border-b border-red-200 bg-red-50 px-3 py-2 text-sm hover:bg-red-100">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-red-800">{found.length ? "Every agent CLI is off" : "No agent CLI"}</span>
                <span className="ml-auto text-red-700">Runs cannot start</span>
              </div>
              <div className="mt-0.5 line-clamp-2 text-slate-800">
                {found.length
                  ? `${agentList(found)} ${found.length === 1 ? "was" : "were"} found. Switch one on in Settings › Agent CLIs.`
                  : "None is installed. Open Settings › Agent CLIs to see what Chief looked for."}
              </div>
            </a>
          )}
          {!urgent && <div data-testid="notifications-empty" className="px-3 py-4 text-sm text-slate-500">Nothing is waiting for you.</div>}
          <div className="max-h-96 overflow-auto">
            {waiting.map((g) => (
              <a key={g.id} role="menuitem" href={`#/runs/${g.run_id}`} data-testid={`notification-${g.id}`} onClick={() => setOpen(false)}
                className="block border-b border-slate-100 px-3 py-2 text-sm last:border-b-0 hover:bg-slate-50">
                <div className="flex items-center gap-2 text-xs text-slate-500"><span className="font-semibold text-slate-700">Run #{g.run_id}</span>{g.node_id && <span>· {g.node_id}</span>}<span className="ml-auto">{what(g)}</span></div>
                <div className="mt-0.5 line-clamp-2 text-slate-800">{String(g.payload?.message ?? "Waiting for your answer.")}</div>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
