import {
  addEdge, Background, ControlButton, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow,
  type Connection, type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import { CostEstimate } from "../cost-estimate";
import "@xyflow/react/dist/style.css";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { AGENT_NAME, api, get } from "../api";
import { SHOW_BUDGETS } from "../features";
import { useAppTheme } from "../theme";
import { autoLayout, cleanNode, newNode, placeNodes, type NodeDef } from "../designer/model";
import { Assistant } from "../assistant";
import { designerBridge } from "../designer/bridge";
import { startRun } from "../start-run";
import { NodePanel } from "../designer/panel";
import { ModelPicker } from "../model-picker";
import { AsyncButton, COMPACT_BELOW, ErrorBox, go, Help, Modal, PanelResizeHandle, Spinner, readDraft, removeDraft, TrashButton, useDraft, useRightPanelResize, useWindowWidth, writeDraft } from "../ui";
import { FieldInput, getPath, inferFieldType, inputRefsOf, parseInputs, setInputPath } from "../run-inputs";
import { JsonEditor } from "../json-editor";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { Checkbox } from "../components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { YamlEditor } from "../yaml-editor";

const DefsContext = createContext<Record<string, NodeDef>>({});
/** Keys of the nodes nothing points to: they run first. */
const EntryContext = createContext<Set<string>>(new Set());
const EDGE_COLOR = "#334155";
const EDGE_SELECTED_COLOR = "#2563eb";
// interactionWidth: a wider invisible click target around the thin arrow.
const EDGE_OPTIONS = { markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: EDGE_COLOR }, style: { strokeWidth: 2, stroke: EDGE_COLOR }, interactionWidth: 28 };
const EDGE_SELECTED = { markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: EDGE_SELECTED_COLOR }, style: { strokeWidth: 4, stroke: EDGE_SELECTED_COLOR }, zIndex: 10 };
const NEW = "\u0000new";
const draftKey = (name: string | null) => `designer:${name ?? "__new__"}`;
const DND = "application/chief-node";
const TOP_ROW_FROM = "(min-width: 1280px)";
/** The workflow fields the designer's form and canvas hold themselves; every other one is kept in `wf.rest`. */
const FORM_FIELDS = new Set(["name", "description", "budget", "agent", "model", "inputs", "input-fields", "nodes", "edges"]);
const TYPE_COLOR: Record<string, string> = { agent: "border-primary", script: "border-emerald-500", check: "border-teal-500", gate: "border-amber-500", "for-each": "border-purple-500", loop: "border-sky-500" };

/** Drawn rather than `«`/`»` text, to match the weight of the other icons. */
function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className={`h-4 w-4 shrink-0 ${dir === "right" ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7.5 2L3.5 6l4 4" />
    </svg>
  );
}

/** Canvas node. The React Flow id is an internal key; the workflow node id is editable. */
function FlowNode({ id, selected }: NodeProps) {
  const def = useContext(DefsContext)[id];
  const entry = useContext(EntryContext).has(id);
  if (!def) return null;
  const inner = def.type === "for-each" ? def.node : def;
  const detail = def.type === "gate" ? def.kind
    : def.type === "for-each" ? `for each → ${inner?.type ?? "agent"}`
    : def.type === "wait" ? `wait: check every ${def.every || "15m"}, up to ${def.deadline || "?"}`
    : def.type === "workflow" ? `${def.detach ? "start" : "run"} workflow ${def.workflow || "(not chosen)"}`
    : def.type === "loop" ? `repeat: ${(def.nodes ?? []).map((s: any) => s.id).join(" → ") || "no steps"}`
    : inner?.type === "script" ? inner.run || "script"
    : inner?.type === "check" ? inner.command || "check"
    : !Array.isArray(inner?.mcp) ? "all MCP servers" : inner.mcp.join(", ") || "no MCP";
  // A step with its own model shows it on the canvas (15.11, 26.6).
  const ownModel = inner?.type === "agent" ? inner.model ?? inner.agent : undefined;
  return (
    <div data-testid={`flow-node-${def.id}`} data-node-type={def.type} className={`w-52 rounded border-2 bg-surface px-3 py-2 shadow-sm ${TYPE_COLOR[def.type]} ${selected ? "ring-2 ring-ring" : ""}`}>
      <Handle type="target" position={Position.Top} />
      {entry && <span data-testid={`runs-first-${def.id}`} title="Nothing points to this node, so it runs first" className="absolute -top-2.5 right-2 rounded bg-slate-200 px-1.5 text-2xs font-semibold uppercase tracking-wide text-slate-800">runs first</span>}
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-2xs font-semibold uppercase tracking-wide text-slate-500">{def.type}</span>
        {ownModel && <span data-testid={`flow-agent-${def.id}`} title={`This step has its own model: ${[inner.model, inner.agent].filter(Boolean).join(", from ")}`} className="truncate rounded bg-primary/10 px-1 text-2xs font-semibold text-primary">{ownModel}</span>}
      </div>
      <div className="truncate text-sm font-semibold">{def.id || "(no id)"}</div>
      <div className="truncate text-xs text-slate-600">{detail}</div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
const nodeTypes = { chief: FlowNode };

type Phase = "empty" | "saving" | "saved" | "blocked";

interface Validation { ok: boolean; errors: string[]; warnings: string[]; environment: string[]; estimates: { node_id: string; chars: number; est_tokens: number }[] }

const counted = (n: number, one: string) => n ? [`${n} ${one}${n === 1 ? "" : "s"}`] : [];

/** What checking the workflow found, in one line that opens (26.11). Its place is kept while the answer is awaited, so nothing below moves (B.17). */
function Checks({ v }: { v: Validation | null }) {
  // What the person chose holds until the result turns: errors keep the workflow from being saved, so they open by themselves.
  const [chosen, setChosen] = useState<{ ok: boolean; open: boolean } | null>(null);
  if (!v) return <div data-testid="validation-wait" className="mb-3 h-8" />;
  const open = chosen?.ok === v.ok ? chosen.open : !v.ok;
  const found = [...counted(v.errors.length, "error"), ...counted(v.warnings.length, "warning"), ...(v.environment.length ? [`${counted(v.environment.length, "problem")[0]} on this machine`] : [])];
  const tone = !v.ok ? "text-red-800" : found.length ? "text-amber-800" : "text-green-800";
  const heading = "mt-2 text-xs font-semibold uppercase text-slate-500";
  return (
    <div data-testid="validation" data-ok={v.ok} className="mb-3 text-sm">
      <Button variant="ghost" type="button" data-testid="validation-toggle" aria-expanded={open} className={`h-8 w-full justify-between px-2 font-semibold ${tone}`} onClick={() => setChosen({ ok: v.ok, open: !open })}>
        <span data-testid="validation-summary" className="min-w-0 truncate">{found.join(" · ") || "Valid"}</span>
        <span className={open ? "rotate-90" : ""}><Chevron dir="right" /></span>
      </Button>
      {open && (
        <div data-testid="validation-details" className="mt-1 rounded border border-slate-200 bg-slate-50 px-3 py-2 [overflow-wrap:anywhere]">
          {v.errors.length > 0 && <ul data-testid="validation-errors" className="list-disc pl-5 text-red-800">{v.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
          {v.warnings.length > 0 && <ul data-testid="validation-warnings" className="list-disc pl-5 text-amber-800">{v.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul>}
          {v.environment.length > 0 && <><div className={heading}>On this machine</div><ul data-testid="validation-environment" className="list-disc pl-5 text-slate-700">{v.environment.map((e, i) => <li key={i}>{e}</li>)}</ul></>}
          {v.estimates.length > 0 && <><div className={heading}>Prompt size (before templates)</div><ul data-testid="validation-estimates" className="mono text-xs">{v.estimates.map((e) => <li key={e.node_id}>{e.node_id}: ~{e.est_tokens} tokens</li>)}</ul></>}
        </div>
      )}
    </div>
  );
}

function DesignerInner({ name }: { name: string | null }) {
  const flow = useReactFlow();
  // React Flow needs the theme by name for its own dots and controls.
  const theme = useAppTheme();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [defs, setDefs] = useState<Record<string, NodeDef>>({});
  const [wf, setWf] = useState({ name: "", description: "", warn: "", max: "", baseDir: "", agent: "", model: "", inputs: {} as Record<string, unknown>, inputFields: [] as any[], repoPath: "", repoBranch: "", triggerCommand: "", triggerEvery: "", triggerNetwork: false, rest: {} as Record<string, unknown> });
  /** Text of the workflow inputs field; `wf.inputs` follows it whenever it is a valid JSON object. */
  const [inputsText, setInputsText] = useState("{}");
  const [selected, setSelected] = useState<string | null>(null);
  const [meta, setMeta] = useState<any>(null);
  const [servers, setServers] = useState<any[]>([]);
  const [paletteReady, setPaletteReady] = useState(false);
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [isArchived, setIsArchived] = useState(false);
  const [runCount, setRunCount] = useState(0);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Autosave state. `blocked`: the canvas is not a valid workflow yet; the last valid version stays stored.
  const [phase, setPhaseState] = useState<Phase>("empty");
  const phaseRef = useRef<Phase>("empty");
  const setPhase = (p: Phase) => { phaseRef.current = p; setPhaseState(p); };
  const [dirty, setDirty] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [approvals, setApprovals] = useState<{ node_id: string; script: string; widening: string; approved: boolean; missing: boolean }[]>([]);
  const snapRef = useRef("");
  const lastAttempt = useRef<string | null>(null);
  const publishTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const publishing = useRef(false);
  const again = useRef(false);
  const storedValidation = useRef<Validation | null>(null);
  const savedNameRef = useRef<string | null>(null);
  const markSaved = (n: string | null) => { savedNameRef.current = n; setSavedName(n); };
  const nameRef = useRef(name);
  nameRef.current = name;
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText, clearImportText] = useDraft("designer:import-text", "");
  const newWfResize = useRightPanelResize({ draftKey: "ui:new-wf-panel-width", defaultWidth: 448, minWidth: 360 });
  const [savedPanelWidth, setPanelWidth] = useDraft("ui:designer-panel-width", window.innerWidth < COMPACT_BELOW ? PANEL_MIN : PANEL_DEFAULT);
  // Live width while dragging; persisted on release.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const panelWidth = dragWidth ?? savedPanelWidth;
  const startResize = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX, startW = savedPanelWidth;
    let last = startW;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => { last = clampPanel(startW + (startX - ev.clientX)); setDragWidth(last); };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setPanelWidth(last);
      setDragWidth(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  useEffect(() => {
    const fit = () => setPanelWidth((w) => clampPanel(w));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const [loadTick, setLoadTick] = useState(0);
  const baseline = useRef<string | null>(null);
  const lastWritten = useRef<string | null>(null);
  const rebase = useRef(false);
  const pendingDraft = useRef<any>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  // Import dialog tabs (15.135): a template by folder (default) or YAML; a YAML draft opens on the YAML tab.
  const [importTab, setImportTab] = useState<"template" | "yaml">("template");
  const [importTemplate, setImportTemplate] = useState("");
  // `null` while loading.
  const [templates, setTemplates] = useState<{ category: string; name: string; folder: string; description: string }[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const keySeq = useRef(0);
  const loadedName = useRef<string | null>(null);
  // The saved workflow being fetched: the empty-canvas hint is not shown for it while it is on its way.
  const [loadingName, setLoadingName] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);

  const scriptsEnabled = meta ? !!meta.sandbox?.available : true;
  const usable = (st: unknown) => st === "connected" || st === "configured";
  const serversByAgent = useMemo(() => {
    const out: Record<string, { name: string; status: string }[]> = {};
    for (const s of servers) (out[s.adapter] ??= []).push({ name: String(s.name), status: String(s.config?.status ?? "unknown") });
    for (const list of Object.values(out)) list.sort((a, b) => Number(usable(b.status)) - Number(usable(a.status)) || a.name.localeCompare(b.name));
    return out;
  }, [servers]);
  const namesByAgent = useMemo(() => Object.fromEntries(Object.entries(serversByAgent).map(([a, l]) => [a, l.map((x) => x.name)])), [serversByAgent]);
  const providerState = useMemo<Record<string, { name: string; enabled: boolean; found: boolean }>>(
    () => Object.fromEntries(((meta?.providers ?? []) as { name: string; enabled: boolean; found: boolean }[]).map((p) => [p.name, p])),
    [meta],
  );
  // The status list shows every known CLI; pickers use `meta.adapters`, the switched-on ones only (15.14).
  const agentOrder: string[] = (meta?.providers ?? []).map((p: { name: string }) => p.name).length ? (meta.providers as { name: string }[]).map((p) => p.name) : (meta?.adapters ?? Object.keys(serversByAgent));
  const totalServers = servers.length;
  // Two calls: the server decides what "live" means (15.2).
  const refreshList = () => get("/api/workflows")
    .then((live) => { setWorkflows(live); window.dispatchEvent(new Event("chief:workflows")); }).catch(() => {});

  useEffect(() => {
    get("/api/meta").then(setMeta).catch((e) => setError(e.message));
    refreshList();
  }, []);

  // MCP servers depend on the folder the steps run in (local scope, .mcp.json); re-read when it changes.
  const [mcpFolder, setMcpFolder] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams();
      if (wf.baseDir.trim()) q.set("base_dir", wf.baseDir.trim()); else if (wf.name.trim()) q.set("name", wf.name.trim());
      fetch(`/api/mcp?${q}`).then(async (res) => {
        if (!live || !res.ok) return;
        setServers(await res.json());
        setMcpFolder(res.headers.get("X-Mcp-Folder"));
      }).catch(() => {}).finally(() => live && setPaletteReady(true));
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [wf.baseDir, wf.name]);

  const loadDefinition = useCallback((d: any, baseDir: string | null, keepBaseline = false) => {
    // The loaded definition becomes the saved baseline, unless it is itself unsaved work.
    if (!keepBaseline) rebase.current = true;
    setLoadTick((t) => t + 1);
    const pos = autoLayout(d.nodes ?? [], d.edges ?? []);
    const keyOf: Record<string, string> = {};
    const nextDefs: Record<string, NodeDef> = {};
    const nextNodes: Node[] = (d.nodes ?? []).map((n: any) => {
      const key = `k${++keySeq.current}`;
      keyOf[n.id] = key;
      const { position: _p, ...rest } = n;
      // `map` is the pre-16.5 name of for-each.
      nextDefs[key] = rest.type === "map" ? { ...rest, type: "for-each" } : rest;
      return { id: key, type: "chief", position: pos[n.id], data: {} };
    });
    setDefs(nextDefs);
    setNodes(nextNodes);
    setEdges((d.edges ?? []).filter((e: any) => keyOf[e.from] && keyOf[e.to]).map((e: any) => ({ id: `${keyOf[e.from]}-${keyOf[e.to]}`, source: keyOf[e.from], target: keyOf[e.to] })));
    setWf({ name: d.name ?? "", description: d.description ?? "", warn: String(d.budget?.["warn-usd"] ?? ""), max: String(d.budget?.["max-usd"] ?? ""), baseDir: baseDir ?? "", agent: d.agent ?? "", model: d.model ?? "", inputs: d.inputs ?? {}, inputFields: Array.isArray(d["input-fields"]) ? d["input-fields"] : [],
      repoPath: d.repo?.path ?? "", repoBranch: d.repo?.branch ?? "",
      triggerCommand: d.trigger?.command ?? "", triggerEvery: d.trigger?.every ?? "", triggerNetwork: !!d.trigger?.sandbox?.network,
      // Every top-level field the form does not hold itself is carried through unchanged, so opening a workflow never
      // loses one: an allow-list here once dropped `max-concurrent` (21.2) from any workflow edited in the designer.
      rest: Object.fromEntries(Object.entries(d).filter(([k]) => !FORM_FIELDS.has(k))) });
    setInputsText(Object.keys(d.inputs ?? {}).length ? JSON.stringify(d.inputs, null, 2) : "{}");
    setSelected(null);
    setValidation(null);
  }, [setNodes, setEdges]);

  useEffect(() => {
    const draft = readDraft(draftKey(name));
    if (!name) {
      if (loadedName.current !== NEW) {
        loadedName.current = NEW; markSaved(null); setVersion(null); setApprovals([]);
        pendingDraft.current = draft;
        loadDefinition({ nodes: [], edges: [] }, null);
      }
      return;
    }
    if (name === loadedName.current) return;
    loadedName.current = name;
    setLoadingName(name);
    get(`/api/workflows/${encodeURIComponent(name)}`).then((w) => {
      pendingDraft.current = draft;
      markSaved(w.name);
      setVersion(w.version);
      setApprovals(w.approvals ?? []);
      setIsArchived(!!w.archived);
      setRunCount(w.runs ?? 0);
      loadDefinition(w.definition, w.base_dir);
    }).catch((e) => setError(e.message)).finally(() => setLoadingName((cur) => (cur === name ? null : cur)));
  }, [name, loadDefinition]);

  // On wide windows the designer's bar is portalled into the app's top row. That row is one line high, so the bar
  // goes there only where all of it fits on one line beside the tabs; narrower, it is a row of its own that wraps.
  // (At 1024 px its buttons wrapped upwards out of the window, where they could not be clicked.)
  const [topRow, setTopRow] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(() => window.matchMedia(TOP_ROW_FROM).matches);
  useEffect(() => {
    setTopRow(document.getElementById("page-bar"));
    const mq = window.matchMedia(TOP_ROW_FROM);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // The window's width is not the row's: Chief bot's panel takes a third of it. So the bar is measured where it is: in
  // the top row and wider than the room there, it moves to a row of its own, remembering how wide it needed to be; it
  // moves back once the top row has that much room again (the panel closed, the window widened).
  const [fits, setFits] = useState(true);
  const needed = useRef(0);
  useEffect(() => {
    if (!topRow || typeof ResizeObserver === "undefined") return;
    const check = () => {
      const bar = topRow.querySelector<HTMLElement>('[data-testid="designer-bar"]');
      if (bar) { if (bar.scrollWidth > bar.clientWidth + 1) { needed.current = bar.scrollWidth; setFits(false); } }
      else if (topRow.clientWidth >= needed.current) setFits(true);
    };
    // An observer reports once as it starts, and this runs again whenever the bar moves (`fits`, `wide`).
    const ro = new ResizeObserver(check);
    ro.observe(topRow);
    return () => ro.disconnect();
  }, [topRow, fits, wide]);
  const inTopRow = wide && !!topRow && fits;

  const [creating, setCreating] = useState(false);
  // The shell's New workflow button opens this panel. From another tab it arrives as ?new=1.
  useEffect(() => {
    const open = () => setCreating(true);
    window.addEventListener("chief:new-workflow", open);
    if (new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("new") === "1") {
      setCreating(true);
      const base = window.location.hash.split("?")[0] || "#/designer";
      window.history.replaceState(null, "", base);
    }
    return () => window.removeEventListener("chief:new-workflow", open);
  }, []);
  // The menu lives in the shell, which cannot see a name that is typed but not saved yet.
  useEffect(() => {
    const label = !savedName && wf.name.trim() ? `${wf.name.trim()} (new, not saved yet)` : "";
    window.dispatchEvent(new CustomEvent("chief:workflow-label", { detail: label }));
    return () => { window.dispatchEvent(new CustomEvent("chief:workflow-label", { detail: "" })); };
  }, [savedName, wf.name]);
  const blankForm = { name: "", baseDir: "", warn: "", max: "" };
  const [form, setForm, clearForm] = useDraft("new-workflow:form", blankForm);
  const formName = form.name.trim();
  const formProblem = !formName ? "Give the workflow a name." : !/^[a-z0-9][a-z0-9-]*$/.test(formName) ? "Use lower-case letters, digits and dashes, for example daily-triage." : workflows.some((w) => w.name === formName) ? `A workflow named "${formName}" already exists.` : null;
  useEffect(() => {
    if (!creating) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCreating(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [creating]);
  // Saved as a workflow once it has its first step.
  const createFromForm = () => {
    if (formProblem) return;
    const f = form;
    startNew();
    setWf((cur) => ({ ...cur, name: f.name.trim(), baseDir: f.baseDir.trim(), warn: f.warn, max: f.max }));
    setInputsText("{}");
    clearForm();
    setCreating(false);
    setNote(`New workflow "${f.name.trim()}": drag a building block onto the canvas. It is saved as soon as it has its first step.`);
  };

  // Clones the last valid version.
  const cloneThis = async () => {
    if (!savedName) return;
    setError(null);
    try {
      const r = await api("POST", `/api/workflows/${encodeURIComponent(savedName)}/clone`, {});
      refreshList();
      setNote(`Cloned "${r.from}" as "${r.name}". Type a new name in the Name field to rename it.${dirty ? ` The copy is "${r.from}" as last saved: changes that were not a valid workflow yet are not in it.` : ""}${(r.approvals ?? []).some((a: any) => !a.approved) ? " Scripts that widen the sandbox need approving again for the copy." : ""}`);
      go(`/designer/${encodeURIComponent(r.name)}`);
    } catch (e: any) { setError(e.message); }
  };

  // Archive (15.2): nothing is deleted; it leaves every list and its schedules stop firing (keeping their own on/off).
  const toggleArchive = async () => {
    if (!savedName) return;
    setError(null);
    const wasArchived = isArchived;
    try {
      await api("POST", `/api/workflows/${encodeURIComponent(savedName)}/${wasArchived ? "unarchive" : "archive"}`);
      setIsArchived(!wasArchived);
      setNote(wasArchived ? `"${savedName}" is in service again.` : `"${savedName}" is archived: it is out of every list, and its schedules have stopped. Its runs are kept — you can reopen it from Archived in the workflow menu above.`);
      refreshList();
    } catch (e: any) { setError(e.message); }
  };

  // Only offered with no runs; the server refuses the rest.
  const deleteThis = async () => {
    if (!savedName) return;
    setError(null);
    try {
      await api("DELETE", `/api/workflows/${encodeURIComponent(savedName)}`);
      removeDraft(draftKey(savedName));
      setNote(`"${savedName}" was removed.`);
      refreshList();
      go("/runs");
    } catch (e: any) { setError(e.message); }
  };

  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // Not only on a route change: after an import the URL is already /designer.
  const startNew = () => {
    removeDraft(draftKey(null));
    loadedName.current = NEW;
    markSaved(null);
    setVersion(null);
    setApprovals([]);
    setExported(null);
    setNote(null);
    setError(null);
    loadDefinition({ nodes: [], edges: [] }, null);
    go("/designer");
  };

  const build = useCallback(() => {
    const idOf = (key: string) => defs[key]?.id;
    const budget: Record<string, number> = {};
    if (wf.warn.trim() && Number.isFinite(Number(wf.warn))) budget["warn-usd"] = Number(wf.warn);
    if (wf.max.trim() && Number.isFinite(Number(wf.max))) budget["max-usd"] = Number(wf.max);
    return {
      name: wf.name.trim(),
      ...(wf.description.trim() ? { description: wf.description.trim() } : {}),
      ...(wf.agent ? { agent: wf.agent, ...(wf.model ? { model: wf.model } : {}) } : {}),
      ...(Object.keys(budget).length ? { budget } : {}),
      ...(Object.keys(wf.inputs).length ? { inputs: wf.inputs } : {}),
      // Carried through so autosave never drops it (15.121).
      ...(wf.inputFields.length ? { "input-fields": wf.inputFields } : {}),
      ...Object.fromEntries(Object.entries(wf.rest).filter(([k]) => k !== "repo" && k !== "trigger")),
      // 20.1: the trigger's other sandbox settings (env, write) are carried through.
      ...(wf.triggerCommand.trim() ? { trigger: (() => {
        const before = (wf.rest.trigger as any) ?? {};
        const sb = { ...(before.sandbox ?? {}), network: wf.triggerNetwork || undefined };
        const clean = Object.fromEntries(Object.entries(sb).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));
        return { ...before, command: wf.triggerCommand.trim(), ...(wf.triggerEvery.trim() ? { every: wf.triggerEvery.trim() } : { every: undefined }), ...(Object.keys(clean).length ? { sandbox: clean } : { sandbox: undefined }) };
      })() } : {}),
      ...(wf.repoPath.trim() ? { repo: { ...((wf.rest.repo as object) ?? {}), path: wf.repoPath.trim(), ...(wf.repoBranch.trim() ? { branch: wf.repoBranch.trim() } : { branch: undefined }) } } : {}),
      nodes: nodes.filter((n) => defs[n.id]).map((n) => ({ ...cleanNode(defs[n.id]), position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
      edges: edges.filter((e) => idOf(e.source) && idOf(e.target)).map((e) => ({ from: idOf(e.source), to: idOf(e.target) })),
    };
  }, [defs, nodes, edges, wf]);

  // ── the input fields (15.121) ──────────────────────────────────────────────
  const usedPaths = useMemo(() => inputRefsOf({ nodes: nodes.filter((n) => defs[n.id]).map((n) => defs[n.id]) }), [defs, nodes]);
  const declaredPaths = new Set(wf.inputFields.map((f: any) => f.path));
  const suggested = usedPaths.filter((p) => !declaredPaths.has(p));
  const setField = (i: number, patch: Record<string, unknown>) =>
    setWf((w) => ({ ...w, inputFields: w.inputFields.map((f: any, k: number) => (k === i ? { ...f, ...patch } : f)) }));
  const setOption = (i: number, j: number, patch: Record<string, unknown>) =>
    setWf((w) => ({ ...w, inputFields: w.inputFields.map((f: any, k: number) => (k === i ? { ...f, options: (f.options ?? []).map((o: any, m: number) => (m === j ? { ...o, ...patch } : o)) } : f)) }));
  // A field's value is its default, stored only in `inputs[path]` (15.119).
  const setFieldValue = (path: string, value: unknown) => {
    const next = setInputPath(wf.inputs, path, value);
    setWf((w) => ({ ...w, inputs: next }));
    setInputsText(JSON.stringify(next, null, 2));
  };
  const addField = () => {
    const n = wf.inputFields.length + 1;
    setWf((w) => ({ ...w, inputFields: [...w.inputFields, { path: `input-${n}`, label: `Input ${n}`, type: "text", required: false }] }));
  };
  const adoptSuggested = () => {
    const added = suggested.map((path) => {
      const r = getPath(wf.inputs, path);
      return { path, label: path.split(".").pop() ?? path, type: inferFieldType(r.value, r.found), required: false };
    });
    setWf((w) => ({ ...w, inputFields: [...w.inputFields, ...added] }));
  };

  // Canvas → stored workflow; an invalid canvas stays as the working copy with the reasons shown.
  const publish = async () => {
    if (publishing.current) { again.current = true; return; }
    const snap = snapRef.current;
    if (!snap || snap === baseline.current) return;
    lastAttempt.current = snap;
    const { definition, baseDir } = JSON.parse(snap) as { definition: any; baseDir: string };
    if (!definition.nodes.length && !savedNameRef.current) { setValidation(null); setPhase("empty"); return; }
    if (!definition.name) {
      setValidation({ ok: false, errors: ["Give the workflow a name: type one in the Name field at the top of this page (lower-case letters, digits and dashes, for example daily-triage)."], warnings: [], environment: [], estimates: [] });
      setPhase("blocked");
      return;
    }
    publishing.current = true;
    setPhase("saving");
    setError(null);
    try {
      const base_dir = baseDir.trim() || undefined;
      const v: Validation = await api("POST", "/api/workflows/validate", { definition, base_dir });
      setValidation(v);
      if (!v.ok) { setPhase("blocked"); return; }
      storedValidation.current = v;
      // A new name renames the workflow rather than creating a second one.
      const rename_from = savedNameRef.current && savedNameRef.current !== definition.name ? savedNameRef.current : undefined;
      const r = await api("PUT", `/api/workflows/${encodeURIComponent(definition.name)}`, { definition, base_dir, autosave: true, rename_from });
      baseline.current = snap;
      loadedName.current = r.name;
      markSaved(r.name);
      setVersion(r.version);
      setApprovals(r.approvals ?? []);
      setSavedAt(new Date());
        const oldKey = draftKey(nameRef.current), newKey = draftKey(r.name);
      if (snapRef.current === snap) {
        removeDraft(oldKey); removeDraft(newKey);
        lastWritten.current = null;
        setDirty(false);
        setPhase("saved");
      } else if (oldKey !== newKey) {
        writeDraft(newKey, JSON.parse(snapRef.current));
        removeDraft(oldKey);
      }
      refreshList();
      if (nameRef.current !== r.name) go(`/designer/${encodeURIComponent(r.name)}`);
    } catch (e: any) {
      setError(e.message);
      setPhase("blocked");
    } finally {
      publishing.current = false;
      if (again.current || (snapRef.current !== baseline.current && snapRef.current !== lastAttempt.current)) { again.current = false; void publish(); }
    }
  };

  // Autosave: each change is stored at once as the working copy and published shortly after; no-op renders do neither.
  useEffect(() => {
    const snapshot = JSON.stringify({ definition: build(), baseDir: wf.baseDir, inputsText });
    snapRef.current = snapshot;
    if (rebase.current) {
      rebase.current = false;
      baseline.current = snapshot;
      lastWritten.current = null;
      lastAttempt.current = null;
      storedValidation.current = null;
      setDirty(false);
      setPhase(savedNameRef.current ? "saved" : "empty");
      if (savedNameRef.current) {
        const { definition, baseDir } = JSON.parse(snapshot);
        api("POST", "/api/workflows/validate", { definition, base_dir: baseDir.trim() || undefined })
          .then((v: Validation) => { if (baseline.current === snapshot) { storedValidation.current = v; if (snapRef.current === snapshot) setValidation(v); } })
          .catch(() => {});
      }
      const d = pendingDraft.current;
      pendingDraft.current = null;
      if (d?.definition && JSON.stringify(d) !== snapshot) {
        loadDefinition(d.definition, d.baseDir || null, true);
        if (typeof d.inputsText === "string") setInputsText(d.inputsText);
        lastWritten.current = JSON.stringify(d);
      }
      return;
    }
    if (baseline.current === null) return;
    if (snapshot === baseline.current) {
      if (lastWritten.current !== null) { removeDraft(draftKey(name)); lastWritten.current = null; }
      clearTimeout(publishTimer.current);
      setDirty(false);
      if (!publishing.current) { setValidation(storedValidation.current); setPhase(savedNameRef.current ? "saved" : "empty"); }
      return;
    }
    setDirty(true);
    if (snapshot !== lastWritten.current) {
      writeDraft(draftKey(name), JSON.parse(snapshot));
      lastWritten.current = snapshot;
    }
    if (snapshot !== lastAttempt.current) {
      clearTimeout(publishTimer.current);
      publishTimer.current = setTimeout(() => void publish(), 400);
    }
  }, [defs, nodes, edges, wf, inputsText, loadTick]);
  useEffect(() => () => clearTimeout(publishTimer.current), []);

  // The assistant (9.65) reads and replaces the canvas through this; its changes autosave like any edit.
  const bridge = useRef({ build, baseDir: wf.baseDir });
  bridge.current = { build, baseDir: wf.baseDir };
  useEffect(() => {
    designerBridge.set({
      snapshot: () => ({ definition: bridge.current.build(), baseDir: bridge.current.baseDir }),
      apply: (d, text) => {
        const now = bridge.current.build();
        const onCanvas = Object.fromEntries(now.nodes.map((n: any) => [n.id, n.position]));
        const edges = (d.edges ?? []).map((e: any) => (typeof e === "string" ? { from: e.split("->")[0].trim(), to: e.split("->")[1].trim() } : e));
        loadDefinition({ ...d, edges, nodes: placeNodes(d.nodes ?? [], edges, onCanvas) }, bridge.current.baseDir || null, true);
        setError(null);
        setNote(text);
        setTimeout(() => flow.fitView({ padding: 0.2, maxZoom: 1 }), 50);
      },
    });
    return () => designerBridge.set(null);
  }, [loadDefinition, flow]);

  const entries = useMemo(() => {
    const targets = new Set(edges.map((e) => e.target));
    return new Set(nodes.map((n) => n.id).filter((k) => !targets.has(k)));
  }, [nodes, edges]);

  const addNode = useCallback((kind: string, server: string | null, position: { x: number; y: number }) => {
    if ((kind === "script" || kind === "check") && !scriptsEnabled) return;
    const key = `k${++keySeq.current}`;
    setDefs((cur) => ({ ...cur, [key]: newNode(kind, server, new Set(Object.values(cur).map((d) => d.id))) }));
    setNodes((cur) => [...cur.map((n) => ({ ...n, selected: false })), { id: key, type: "chief", position, data: {}, selected: true }]);
    setSelected(key);
  }, [scriptsEnabled, setNodes]);

  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [tab, setTab] = useState<"workflow" | "step">("workflow");
  useEffect(() => { setTab(selected || selectedEdge ? "step" : "workflow"); }, [selected, selectedEdge]);

  // ── narrower windows ──────────────────────────────────────────────────────
  // Between 1024 px and COMPACT_BELOW the blocks become a rail and the panel opens only when it has content.
  // Manual open/close is kept per kind of window.
  const winWidth = useWindowWidth();
  const sideBySide = winWidth >= 1024;
  const compact = sideBySide && winWidth < COMPACT_BELOW;
  const [panelPins, setPanelPins] = useDraft<{ compact?: boolean; wide?: boolean }>("ui:designer-panel-open", {});
  const [railPins, setRailPins] = useDraft<{ compact?: boolean; wide?: boolean }>("ui:designer-blocks-open", {});
  const kindOfWindow = compact ? "compact" : "wide";
  const panelStays = panelPins[kindOfWindow] ?? !compact;
  const [panelOpen, setPanelOpen] = useState(panelStays);
  useEffect(() => { setPanelOpen(panelStays || !!selected || !!selectedEdge); }, [panelStays, selected, selectedEdge]);
  const togglePanel = () => { const next = !panelOpen; setPanelOpen(next); setPanelPins((cur) => ({ ...cur, [kindOfWindow]: next })); };
  const panelShown = !sideBySide || panelOpen;
  const railFull = !sideBySide || (railPins[kindOfWindow] ?? !compact);
  const toggleRail = () => setRailPins((cur) => ({ ...cur, [kindOfWindow]: !railFull }));
  const onSelectionChange = useCallback(({ nodes: picked, edges: pickedEdges }: { nodes: Node[]; edges: Edge[] }) => {
    setSelected(picked.length === 1 ? picked[0].id : null);
    setSelectedEdge(picked.length === 0 && pickedEdges.length === 1 ? pickedEdges[0].id : null);
  }, []);
  const shownEdges = useMemo(() => edges.map((e) => (e.selected ? { ...e, ...EDGE_SELECTED } : e)), [edges]);
  const pickedEdge = selectedEdge ? edges.find((e) => e.id === selectedEdge) ?? null : null;

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData(DND);
    if (!raw) return;
    const { kind, server } = JSON.parse(raw);
    addNode(kind, server, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const removeNode = (key: string) => {
    setNodes((cur) => cur.filter((n) => n.id !== key));
    setEdges((cur) => cur.filter((e) => e.source !== key && e.target !== key));
    setDefs((cur) => { const { [key]: _gone, ...rest } = cur; return rest; });
    setSelected(null);
  };

  useEffect(() => { if (phase === "blocked" || error) setPanelOpen(true); }, [phase, error]);

  // Flushes the autosave before a run; an invalid canvas cannot run.
  const readyToRun = async (): Promise<string | null> => {
    clearTimeout(publishTimer.current);
    const idle = async () => { while (publishing.current) await new Promise((r) => setTimeout(r, 40)); };
    await idle();
    await publish();
    await idle();
    if (!savedNameRef.current || snapRef.current !== baseline.current) { setError("This workflow cannot run yet. Fix what is listed below; your changes are kept."); return null; }
    return savedNameRef.current;
  };
  const run = async () => {
    const name = await readyToRun();
    if (!name) return;
    try { await startRun({ workflow: name }); }
    catch (e: any) { setError(e.message); setTab("workflow"); }
  };

  // A security decision: always an explicit action.
  const approveSandbox = async () => {
    if (!savedName) return;
    try { setApprovals(await api("POST", `/api/workflows/${encodeURIComponent(savedName)}/approve`)); setError(null); }
    catch (e: any) { setError(e.message); }
  };
  const unapproved = approvals.filter((a) => !a.approved);

  const doImport = async () => {
    setImportErrors([]);
    try { if (await loadYaml(importText, "from YAML")) clearImportText(); } catch (e: any) { setImportErrors([e.message]); }
  };

  const loadYaml = async (yaml: string, from: string) => {
    const v = await api("POST", "/api/workflows/validate", { yaml });
    if (!v.ok || !v.definition) { setImportErrors(v.errors?.length ? v.errors : ["The file is not a valid workflow."]); return false; }
    loadedName.current = v.definition.name;
    // Importing under an existing name updates that workflow.
    markSaved(workflows.some((w) => w.name === v.definition.name) ? v.definition.name : null);
    loadDefinition(v.definition, null, true);
    setImportOpen(false);
    setNote(`Imported "${v.definition.name}" ${from} onto the canvas.`);
    setTimeout(() => flow.fitView({ padding: 0.2 }), 50);
    return true;
  };
  const importFromTemplate = async (folder?: unknown) => {
    setImportErrors([]);
    try {
      const got = await api("POST", "/api/workflows/fetch", { template: typeof folder === "string" ? folder : importTemplate });
      if (await loadYaml(got.yaml, `from the template ${got.template}`)) setImportTemplate("");
    } catch (e: any) { setImportErrors([e.message]); }
  };
  const openImport = () => {
    setImportErrors([]); setImportTab(importText.trim() ? "yaml" : "template"); setImportOpen(true);
    setTemplatesError(null);
    get("/api/workflows/templates").then((r: any) => setTemplates(r.templates)).catch((e) => { setTemplates([]); setTemplatesError(e.message); });
  };

  const doExport = async () => {
    if (!savedName) return;
    try { setExported(await api("GET", `/api/workflows/${encodeURIComponent(savedName)}/export`)); } catch (e: any) { setError(e.message); }
  };

  const drag = (kind: string, server: string | null) => (e: React.DragEvent) => { e.dataTransfer.setData(DND, JSON.stringify({ kind, server })); e.dataTransfer.effectAllowed = "copy"; };
  const dropPoint = () => ({ x: 80 + (nodes.length % 4) * 240, y: 60 + Math.floor(nodes.length / 4) * 130 });
  const paletteItem = (testid: string, label: string, kind: string, server: string | null, sub?: string) => (
    <div key={testid} data-testid={testid} draggable onDragStart={drag(kind, server)} onDoubleClick={() => addNode(kind, server, dropPoint())}
      title={railFull ? `Drag onto the canvas (or double-click): ${sub ?? label}` : `${label}: ${sub}. Drag onto the canvas (or double-click)`}
      className={`mb-1 cursor-grab rounded border border-slate-300 bg-surface text-sm hover:border-slate-400 ${railFull ? "px-2 py-1.5" : "px-1 py-1.5 text-center"}`}>
      <div className={railFull ? "font-medium" : "text-xs font-medium"}>{label}</div>
      {sub && railFull && <div className="text-xs text-slate-500">{sub}</div>}
    </div>
  );
  const sel = selected ? defs[selected] : null;
  const fitAll = () => { void flow.fitView({ padding: 0.3, maxZoom: 1, minZoom: 0.1 }); };
  const selAgent = sel?.type === "for-each" ? (sel.node?.type === "agent" ? sel.node : null) : sel?.type === "agent" ? sel : null;
  // An agent node with no `mcp` list may use every connected server.
  const selUsesAll = !!selAgent && !Array.isArray(selAgent.mcp);
  const usedBySelected = new Set<string>((selAgent?.mcp as string[] | undefined) ?? []);
  const workflowAgent = wf.agent || meta?.default_adapter || "claude-code";
  const selAgentCli = selAgent ? (selAgent.agent as string | undefined) ?? workflowAgent : null;
  const DOT: Record<string, string> = { connected: "bg-green-500", configured: "bg-green-500", "needs-auth": "bg-slate-300", failed: "bg-red-500", disabled: "bg-slate-300", pending: "bg-amber-400" };
  // Folded server groups live in React state: a fixed `open` prop re-opened groups on every re-render.
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const mcpRow = (agent: string) => (r: { name: string; status: string }) => {
    const used = agent === selAgentCli && ((selUsesAll && usable(r.status)) || usedBySelected.has(r.name) || [...usedBySelected].some((u) => r.name.startsWith(u + "-")));
    return (
      <li key={`${agent}/${r.name}`} data-testid={`palette-mcp-${r.name}`} data-agent={agent} data-status={r.status} data-used={used} draggable={false}
        title={`${r.name} (${AGENT_NAME[agent] ?? agent}): ${r.status.replace("-", " ")}${used ? " · the selected node may use it" : ""}`}
        className={`flex cursor-default select-none items-center gap-1.5 py-0.5 ${usable(r.status) ? "text-slate-700" : "text-slate-400"} ${used ? "font-semibold" : ""}`}>
        <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${DOT[r.status] ?? "bg-slate-300"}`} />
        <span className="truncate">{r.name}</span>
        {used && <span className="ml-auto text-primary" aria-label="used by the selected node">✓</span>}
        {!usable(r.status) && !used && <span className="ml-auto shrink-0 text-2xs">{r.status.replace("-", " ")}</span>}
      </li>
    );
  };

  return (
    <div className="flex min-h-full flex-col lg:h-full">
      {/* On wide windows the bar is portalled into the app's top row. */}
      {(() => {
        const bar = (
      <div data-testid="designer-bar" className={inTopRow ? "flex min-w-0 flex-1 items-center gap-2" : "flex flex-wrap items-center gap-2 border-b border-slate-200 bg-surface px-4 py-2"}>
        {phase !== "empty" && (
          <Button variant="ghost" type="button" data-testid="designer-status" data-state={phase} onClick={() => setPanelOpen(true)} title={phase === "blocked" ? "This is not a runnable workflow yet: show what is missing" : "Saved automatically"}
            className={`hidden shrink-0 rounded px-2 py-1 text-xs sm:block ${phase === "blocked" ? "bg-amber-100 font-medium text-amber-900" : "text-slate-500"}`}>
            {phase === "saving" ? "Saving…" : phase === "saved" ? `✓ Saved · v${version}` : "● Not runnable yet"}
          </Button>
        )}
        <div className={`flex gap-2 sm:ml-auto ${inTopRow ? "shrink-0" : "flex-wrap"}`} data-testid="wf-actions">
          {isArchived && (
            <Button variant="outline" type="button" data-testid="archived-chip" onClick={() => setPanelOpen(true)}
              title="This workflow is archived: it is out of every list and its schedules have stopped. Open the panel to unarchive it.">
              Archived
            </Button>
          )}
          <AsyncButton data-testid="btn-run" variant="default" onClick={run} disabled={isArchived}
            title={isArchived ? "Archived workflows can be unarchived, not run" : undefined}>Run</AsyncButton>
          <Button variant="outline" data-testid="btn-import"  title="Import a workflow from YAML" onClick={openImport}>Import</Button>
          <AsyncButton data-testid="btn-export" variant="outline" disabled={!savedName} title={savedName ? "Export the workflow as YAML" : "Nothing to export yet"} onClick={doExport}>Export</AsyncButton>
          <span aria-hidden="true" className="hidden w-px self-stretch bg-slate-200 sm:block" />
          <AsyncButton data-testid="btn-clone" variant="outline" disabled={!savedName} onClick={cloneThis}
            title={savedName ? `Make a copy of "${savedName}" to change (its runs, schedules and script approvals are not copied)` : "Nothing to clone yet: open a workflow first"}>Clone</AsyncButton>
        </div>
      </div>
        );
        return inTopRow ? createPortal(bar, topRow!) : bar;
      })()}

      <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
        <aside className={`max-h-56 w-full shrink-0 overflow-auto border-b border-slate-200 bg-slate-50 lg:max-h-none lg:border-b-0 lg:border-r ${railFull ? "p-3 lg:w-56" : "p-1.5 lg:w-[4.5rem]"}`} data-testid="palette" data-ready={paletteReady} data-full={railFull}>
          {railFull ? (
            <>
              <div className="flex items-center justify-between">
                <div className="label">Building blocks<Help id="blocks" /></div>
                {sideBySide && <Button variant="ghost" className="mb-1 h-8 w-8 px-0 text-slate-600" type="button" data-testid="palette-toggle" aria-expanded="true" title="Shrink this column to the four blocks, for a wider canvas" onClick={toggleRail}><Chevron dir="left" /></Button>}
              </div>
              <p className="mb-2 text-xs text-slate-500">Drag one onto the canvas.</p>
            </>
          ) : (
            <Button variant="ghost" className="mb-1.5 h-8 w-full px-0 text-slate-600" type="button" data-testid="palette-toggle" aria-expanded="false" title="Show the blocks with their explanations, and the MCP servers" onClick={toggleRail}><Chevron dir="right" /></Button>
          )}
          {paletteItem("palette-agent", "Agent", "agent", null, "runs a prompt")}
          {scriptsEnabled
            ? paletteItem("palette-check", "Check", "check", null, "runs a command, sandboxed; its exit code is the result")
            : (
              <div data-testid="palette-check" data-disabled="true" aria-disabled="true" draggable={false} className="mb-1 cursor-not-allowed rounded border border-slate-200 bg-slate-100 px-2 py-1.5 text-sm text-slate-400">
                <div className="font-medium">Check</div>
                <div className="text-xs" data-testid="palette-check-reason">Disabled: {meta?.sandbox?.reason ?? "no sandbox backend on this platform"}</div>
              </div>
            )}
          {paletteItem("palette-gate", "Gate", "gate", null, "human decision")}
          {paletteItem("palette-map", "For each", "for-each", null, "one step per item of a list")}
          {paletteItem("palette-loop", "Loop", "loop", null, "repeat until it is good")}
          {paletteItem("palette-wait", "Wait", "wait", null, "check on a timer until it happens")}
          {paletteItem("palette-workflow", "Workflow", "workflow", null, "run another workflow as a step")}

          {!railFull && (
            <Button variant="outline" className="mt-2 flex h-auto w-full flex-col gap-0 overflow-hidden px-1 py-1 text-center leading-tight" type="button" data-testid="palette-servers" title="MCP servers the agent CLI is connected to here: show the list" onClick={toggleRail}>
              <span className="block text-sm font-semibold text-slate-800" data-testid="palette-servers-count">{paletteReady ? Object.values(serversByAgent).flat().filter((r: any) => usable(r.status)).length : "…"}</span>
              <span className="block w-full truncate text-2xs uppercase tracking-wide text-slate-500">MCP</span>
            </Button>
          )}
          {/* MCP servers are information, not blocks: deliberately not draggable. */}
          <div className={`mt-5 border-t border-slate-200 pt-3 ${railFull ? "" : "hidden"}`} data-testid="palette-mcp-list">
            <div className="label">MCP servers</div>
            <p className="mb-2 text-xs text-slate-500" data-testid="palette-mcp-explained">What each agent CLI is connected to. Not blocks: an agent node may use all the servers of its agent unless you restrict it in its panel.</p>
            {mcpFolder && <p className="mono mb-2 break-all text-2xs text-slate-500" data-testid="palette-mcp-folder" title="The servers depend on the folder the agent runs in">in {mcpFolder}</p>}
            {paletteReady && totalServers === 0 && <div className="mb-2 text-xs text-slate-500" data-testid="palette-empty">Your agent CLIs report no MCP servers here. Chief does not configure them: Settings › MCP servers has the exact command for each CLI.</div>}
            {/* Every CLI is listed, even one not installed or switched off (15.19). */}
            {agentOrder.map((agent) => {
              const rows = serversByAgent[agent] ?? [];
              const on = rows.filter((r) => usable(r.status)), off = rows.filter((r) => !usable(r.status));
              const provider = providerState[agent];
              const why = provider && !provider.found ? "not installed" : provider && !provider.enabled ? "switched off in Settings" : null;
              if (!rows.length) {
                return paletteReady && agent !== workflowAgent
                  ? <div key={agent} data-testid={`palette-mcp-agent-${agent}`} data-count="0" data-why={why ?? "none"} className="mt-2 text-xs text-slate-400">{AGENT_NAME[agent] ?? agent}: no servers ({why ?? "none set up"})</div>
                  : null;
              }
              return (
                <div key={agent} data-testid={`palette-mcp-agent-${agent}`} data-count={rows.length} data-why={why ?? undefined} className="mt-2 first:mt-0">
                  <details data-testid={`palette-mcp-group-${agent}`} open={!folded.has(agent)}
                    onToggle={(e) => {
                      const isOpen = (e.currentTarget as HTMLDetailsElement).open;
                      setFolded((cur) => { const next = new Set(cur); if (isOpen) next.delete(agent); else next.add(agent); return next; });
                    }}>
                    <summary className="flex cursor-pointer list-none items-baseline justify-between gap-1 rounded text-xs font-semibold text-slate-700 hover:text-slate-900" title={why ? `${AGENT_NAME[agent] ?? agent}: ${why}` : `Show or hide ${AGENT_NAME[agent] ?? agent}'s servers: ${on.length} connected, ${off.length} not`}>
                      {/* Caret rotation is a plain CSS rule in styles.css (`details[open] .caret`); the utility form did not apply. */}
                      <span className="flex min-w-0 items-baseline gap-1">
                        <svg viewBox="0 0 12 12" aria-hidden="true" data-testid={`palette-mcp-caret-${agent}`} className="caret h-2.5 w-2.5 shrink-0 self-center">
                          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span data-testid={`palette-mcp-agent-name-${agent}`} className="truncate">{AGENT_NAME[agent] ?? agent}</span>
                      </span>
                      <span className="shrink-0 font-normal text-slate-500">{why ?? `${on.length} ${on.some((r) => r.status === "configured") ? "set up" : "connected"}`}</span>
                    </summary>
                    <ul className="text-xs">{on.map(mcpRow(agent))}</ul>
                    {off.length > 0 && (
                      <details className="mt-1" data-testid={agent === "claude-code" ? "palette-mcp-unavailable" : `palette-mcp-unavailable-${agent}`}>
                        <summary className="cursor-pointer text-xs text-slate-500">Not connected ({off.length})</summary>
                        <ul className="mt-1 text-xs">{off.map(mcpRow(agent))}</ul>
                      </details>
                    )}
                  </details>
                </div>
              );
            })}
          </div>
        </aside>

        <div ref={wrapper} className="relative h-[60vh] min-w-0 shrink-0 lg:h-auto lg:flex-1" data-testid="canvas" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }} onDrop={onDrop}>
          <DefsContext.Provider value={defs}><EntryContext.Provider value={entries}>
            <ReactFlow nodes={nodes} edges={shownEdges} nodeTypes={nodeTypes} defaultEdgeOptions={EDGE_OPTIONS} fitView fitViewOptions={{ maxZoom: 1, padding: 0.3 }}
              colorMode={theme}
              // Attribution is credited in THIRD-PARTY-NOTICES instead (15.9).
              proOptions={{ hideAttribution: true }}
              onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
              onConnect={(c: Connection) => setEdges((cur) => addEdge({ ...c, id: `${c.source}-${c.target}` }, cur))}
              onNodesDelete={(gone) => { const keys = new Set(gone.map((g) => g.id)); setDefs((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !keys.has(k)))); setSelected((s) => (s && keys.has(s) ? null : s)); }}
              onSelectionChange={onSelectionChange}
              // Also when already selected while the Workflow tab is open.
              onNodeClick={() => setTab("step")} onEdgeClick={() => setTab("step")}>
              <Background />
              {/* Our own labelled fit-view button replaces the library's. */}
              <Controls showFitView={false}>
                <ControlButton data-testid="canvas-fit" title="Fit the whole workflow in the canvas" aria-label="Fit the whole workflow in the canvas" onClick={fitAll}>
                  <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
                    <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    <rect x="5.5" y="5.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                </ControlButton>
              </Controls>
            </ReactFlow>
          </EntryContext.Provider></DefsContext.Provider>
          {nodes.length === 0 && loadingName && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400" data-testid="canvas-loading">Loading {loadingName}…</div>}
          {nodes.length === 0 && !loadingName && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400" data-testid="canvas-empty">Drag a building block here.</div>}
          {/* 26.9: over the canvas and nothing else, clear of the zoom buttons, so the panel keeps its whole height. */}
          <div data-testid="designer-ask" className="pointer-events-none absolute bottom-3 left-14 right-3 z-10"><Assistant place={`workflow:${name ?? ""}`} variant="dock" designing={name ?? ""} placeholder={name ? "Change this workflow, or ask about it…" : "Say what the workflow should do…"} /></div>
        </div>

        <div data-testid="panel-resize" role="separator" aria-orientation="vertical" aria-label="Resize the side panel" tabIndex={0}
          aria-valuenow={panelWidth} aria-valuemin={PANEL_MIN} aria-valuemax={Math.round(window.innerWidth * PANEL_MAX_SHARE)}
          title="Drag to resize · double-click to reset"
          className={`group relative z-10 -mr-1 hidden w-2 shrink-0 cursor-col-resize touch-none ${panelShown ? "lg:block" : ""} ${dragWidth !== null ? "bg-primary/30" : "hover:bg-primary/20 focus-visible:bg-primary/20"}`}
          onPointerDown={startResize} onDoubleClick={() => setPanelWidth(PANEL_DEFAULT)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 64 : 16;
            if (e.key === "ArrowLeft") { e.preventDefault(); setPanelWidth((w) => clampPanel(w + step)); }
            if (e.key === "ArrowRight") { e.preventDefault(); setPanelWidth((w) => clampPanel(w - step)); }
          }}>
          <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-slate-200 group-hover:bg-primary" />
        </div>
        {!panelShown && (
          <div className="hidden shrink-0 border-l border-slate-200 bg-slate-100 p-1 lg:block" data-testid="side-panel-closed">
            <Button variant="outline" className="group flex h-full flex-col border border-slate-400 bg-slate-50 shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring" type="button" data-testid="panel-toggle" aria-expanded="false" aria-controls="designer-panel" title="Show the panel: the workflow's settings and the selected step" onClick={togglePanel}>
              <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:-translate-x-0.5">
                <path d="M7.5 2L3.5 6l4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="text-2xs font-bold uppercase tracking-widest [writing-mode:vertical-rl]">Panel</span>
            </Button>
          </div>
        )}
        <aside id="designer-panel" className={`relative w-full shrink-0 overflow-auto border-t border-slate-200 bg-surface p-4 lg:w-[var(--panel-w)] lg:border-t-0 ${panelShown ? "" : "lg:hidden"}`} data-testid="side-panel" data-open={panelShown}
          style={{ ["--panel-w" as any]: `${panelWidth}px` }}>
          {sideBySide && panelShown && <Button variant="ghost" className="absolute right-2 top-2 z-10 h-8 w-8 px-0 text-slate-500" type="button" data-testid="panel-toggle" aria-expanded="true" aria-controls="designer-panel" title="Hide the panel, for a wider canvas. It comes back when a step is selected" onClick={togglePanel}><Chevron dir="right" /></Button>}
          <ErrorBox error={error} testid="designer-error" />
          <div data-testid="autosave-status" data-state={phase} data-dirty={dirty} data-version={version ?? ""} className={`mb-3 pr-7 text-xs ${phase === "blocked" ? "text-amber-800" : "text-slate-500"}`}>
            {phase === "empty" && "Nothing to save yet. Drop a block on the canvas and give the workflow a name; everything is saved automatically."}
            {phase === "saving" && "Saving…"}
            {phase === "saved" && <>✓ Saved automatically · {savedName} v{version}{savedAt ? ` · ${savedAt.toLocaleTimeString([], { hour12: false })}` : ""}</>}
            {phase === "blocked" && <>● Your changes are stored, but this is not a runnable workflow yet{savedName ? `. “${savedName}” keeps its last valid version (v${version}) until the problems below are fixed.` : "."}</>}
          </div>
          {unapproved.length > 0 && (
            <div data-testid="approval-needed" className="mb-3 rounded border-2 border-amber-400 bg-amber-50 p-3 text-sm">
              <div className="mb-1 font-semibold text-amber-900">Approval needed before this workflow can run</div>
              <p className="mb-2">These steps ask for more than the default sandbox. Approve only if you have read the commands and the scripts they run; the approval is tied to their current content.</p>
              <ul data-testid="approve-list" className="mb-2 list-disc pl-5">{unapproved.map((a) => <li key={a.node_id}><b>{a.node_id}</b>: {a.widening}{a.missing ? " (script file not found)" : ""}</li>)}</ul>
              <AsyncButton data-testid="approve-confirm" variant="default" onClick={approveSandbox}>Approve these permissions</AsyncButton>
            </div>
          )}
          {note && <div data-testid="designer-note" className="mb-3 rounded border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">{note}</div>}
          {isArchived && (
            <div data-testid="archived-banner" role="status" className="mb-3 flex flex-wrap items-center gap-2 rounded border border-slate-300 bg-slate-100 px-3 py-2 text-sm text-slate-700">
              <span>This workflow is archived: it is not offered when starting a run, and its schedules have stopped.</span>
              <Button variant="link" size="sm" className="px-0" type="button" data-testid="archived-unarchive" onClick={() => void toggleArchive()}>Unarchive</Button>
            </div>
          )}
          {phase !== "empty" && <Checks v={validation} />}
          <Tabs value={tab} onValueChange={(v) => setTab(v as "workflow" | "step")}>
            <TabsList aria-label="Side panel" data-testid="panel-tabs" className="mb-3 w-full">
              {([["workflow", "Workflow"], ["step", sel && selected ? `Step: ${sel.id || "(no id)"}` : pickedEdge ? "Connection" : "Step"]] as const).map(([key, label]) => (
                <TabsTrigger key={key} value={key} data-testid={`tab-${key}`} className="max-w-[60%] truncate">{label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {/* Disabled while a workflow loads: what is typed before it arrives would be replaced by it. */}
          <fieldset disabled={!!loadingName} className="contents" data-testid="panel-form">
          {tab === "workflow" && (
          <section data-testid="wf-settings" role="tabpanel">
            <div className="grid grid-cols-3 gap-x-2 gap-y-2">
          <label className="col-span-3"><span className="label">Name</span>
            <Input data-testid="wf-name" aria-invalid={phase === "blocked" && !wf.name.trim() ? true : undefined} placeholder="daily-triage" value={wf.name} onChange={(e) => setWf({ ...wf, name: e.target.value })} />
            <span className="mt-1 block text-xs text-slate-500">Lower-case letters, digits and dashes. It is how the workflow is named in runs and on the command line.</span>
          </label>
          {/* Hidden with budgets (15.24); existing values stay in `wf` and are still saved. */}
          {SHOW_BUDGETS && <>
            <label><span className="label">Warn $<Help id="wf-warn" /></span><Input data-testid="wf-warn"  value={wf.warn} onChange={(e) => setWf({ ...wf, warn: e.target.value })} /></label>
            <label><span className="label">Max $<Help id="wf-max" /></span><Input data-testid="wf-max"  value={wf.max} onChange={(e) => setWf({ ...wf, max: e.target.value })} /></label>
          </>}
          <label className="col-span-3"><span className="label">Working directory<Help id="wf-base-dir" /></span><Input className="mono" data-testid="wf-base-dir"  placeholder={meta ? `${meta.workspace_dir}/${wf.name || "<name>"}` : ""} value={wf.baseDir} onChange={(e) => setWf({ ...wf, baseDir: e.target.value })} /></label>
          <label className="col-span-2"><span className="label">Repository (optional)<Help id="wf-repo" /></span><Input className="mono" data-testid="wf-repo-path" placeholder="~/code/my-service" value={wf.repoPath} onChange={(e) => setWf({ ...wf, repoPath: e.target.value })} /></label>
          <label className="col-span-2"><span className="label">Starts itself when a command lists something new (optional)<Help id="wf-trigger" /></span><Input className="mono" data-testid="wf-trigger-command" placeholder="gh api 'search/issues?q=…' --jq '[.items[] | {key: .number, title, url: .html_url}]'" value={wf.triggerCommand} onChange={(e) => setWf({ ...wf, triggerCommand: e.target.value })} /></label>
          <label><span className="label">Every</span><Input className="mono" data-testid="wf-trigger-every" placeholder="5m" disabled={!wf.triggerCommand.trim()} value={wf.triggerEvery} onChange={(e) => setWf({ ...wf, triggerEvery: e.target.value })} /></label>
          {wf.triggerCommand.trim() && <label className="col-span-3 flex items-center gap-2 text-sm"><Checkbox data-testid="wf-trigger-network" checked={wf.triggerNetwork} onCheckedChange={(v) => setWf({ ...wf, triggerNetwork: !!v })} /> The command may use the network (needs your approval)</label>}
          <label className="col-span-3 flex items-center gap-2 text-sm"><Checkbox data-testid="wf-learn" checked={wf.rest.learn === true}
            onCheckedChange={(v) => setWf({ ...wf, rest: Object.fromEntries([...Object.entries(wf.rest).filter(([k]) => k !== "learn"), ...(v ? [["learn", true]] : [])]) })} />
            Learn from earlier runs: one short agent call after each run, and its steps are told what the last three taught<Help id="wf-learn" /></label>
          {/* 21.2: a whole number from 1, or empty for no limit of its own; anything else is not written. */}
          <label className="col-span-3"><span className="label">Runs of this workflow at once (optional)<Help id="wf-max-concurrent" /></span>
            <Input className="w-28" type="number" min={1} step={1} data-testid="wf-max-concurrent" placeholder="no limit" value={String(wf.rest["max-concurrent"] ?? "")}
              onChange={(e) => {
                const v = e.target.value.trim(), n = Number(v);
                if (v !== "" && !(Number.isInteger(n) && n >= 1)) return;
                setWf({ ...wf, rest: Object.fromEntries([...Object.entries(wf.rest).filter(([k]) => k !== "max-concurrent"), ...(v ? [["max-concurrent", n]] : [])]) });
              }} />
          </label>
          <label><span className="label">Branch<Help id="wf-repo-branch" /></span><Input className="mono" data-testid="wf-repo-branch" placeholder="chief/run-<number>" disabled={!wf.repoPath.trim()} value={wf.repoBranch} onChange={(e) => setWf({ ...wf, repoBranch: e.target.value })} /></label>
          {/* Precedence (step, workflow, Settings) is in docs/workflow-guide.md. */}
          <div className="col-span-3"><span className="label">Model</span>
            <ModelPicker testid="wf-model" label="Model of this workflow" value={wf.agent ? { agent: wf.agent, model: wf.model || null } : null} none={{ label: "Default" }} onChange={(m) => setWf({ ...wf, agent: m?.agent ?? "", model: m?.model ?? "" })} />
          </div>
          {/* Inputs (15.121): a field's value is its default, stored in `inputs`; the JSON view covers objects and lists. */}
          {wf.name && <div className="col-span-3"><CostEstimate workflow={wf.name} testid="wf-estimate" /></div>}
          <div className="col-span-3" data-testid="wf-inputs-block">
            <div className="flex flex-wrap items-center gap-2">
              <span className="label mb-0">Inputs<Help id="wf-inputs" /></span>
              {suggested.length > 0 && (
                <Button variant="link" className="ml-auto h-auto px-0 text-2xs" type="button" data-testid="wf-inputs-adopt"
                  title="Declare every input the prompts use and no field covers yet" onClick={adoptSuggested}>Add {suggested.length === 1 ? "the input" : `the ${suggested.length} inputs`} the prompts use</Button>
              )}
              <Button variant="link" className={`h-auto px-0 text-2xs ${suggested.length ? "" : "ml-auto"}`} type="button" data-testid="wf-inputs-add" onClick={addField}>Add a field</Button>
            </div>
            {wf.inputFields.length === 0 ? (
              <p data-testid="wf-inputs-empty" className="mt-1 text-xs text-slate-500">
                No fields yet. A run is asked for these; until one is added, an input is asked for by its path.
              </p>
            ) : (
              <ul data-testid="wf-input-fields" className="mt-1 space-y-2">
                {wf.inputFields.map((raw: any, i: number) => {
                  const f = raw as any;
                  const parsedValues = parseInputs(inputsText);
                  const choice = f.type === "choose-one" || f.type === "choose-many";
                  return (
                    <li key={i} data-testid={`wf-input-field-${i}`} data-type={f.type} className="rounded border border-slate-200 bg-slate-50 p-2">
                      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                        <label className="min-w-0"><span className="label">Asked as</span>
                          <Input data-testid={`wf-field-label-${i}`} placeholder="Pull request link" value={f.label ?? ""} onChange={(e) => setField(i, { label: e.target.value })} /></label>
                        <label className="min-w-0"><span className="label">Path</span>
                          <Input className="mono" data-testid={`wf-field-path-${i}`} placeholder="prlink" value={f.path ?? ""} onChange={(e) => setField(i, { path: e.target.value })} /></label>
                        <label className="min-w-0"><span className="label">Type</span>
                          <Select className="w-full" data-testid={`wf-field-type-${i}`} value={f.type ?? "text"} onChange={(e) => setField(i, { type: e.target.value, ...(e.target.value === "choose-one" || e.target.value === "choose-many" ? { options: f.options?.length ? f.options : [{ label: "", value: "" }] } : { options: undefined }) })}>
                            {["text", "long-text", "number", "choose-one", "choose-many", "yes-no"].map((t) => <option key={t} value={t}>{FIELD_TYPE_LABEL[t] ?? t}</option>)}
                          </Select></label>
                        <label className="flex items-end gap-2 pb-1.5 text-sm">
                          <Checkbox data-testid={`wf-field-required-${i}`} checked={!!f.required} onCheckedChange={(v) => setField(i, { required: !!v })} />
                          <span>Must be given</span>
                        </label>
                      </div>
                      <label className="mt-1 block"><span className="label">Value <span className="font-normal normal-case text-slate-400">(the default a run starts with)</span></span>
                        <FieldInput field={{ ...f, label: f.label || f.path, required: false } as any} value={getPath(parsedValues ?? {}, f.path ?? "").value}
                          disabled={!parsedValues} stem={`wf-field-value-${i}`} onChange={(v) => setFieldValue(f.path, v)} /></label>
                      <label className="mt-1 block"><span className="label">Note <span className="font-normal normal-case text-slate-400">(optional)</span></span>
                        <Input data-testid={`wf-field-description-${i}`} placeholder="One line of context under the field" value={f.description ?? ""} onChange={(e) => setField(i, { description: e.target.value })} /></label>
                      {choice && (
                        <div className="mt-1" data-testid={`wf-field-options-${i}`}>
                          <span className="label">Options</span>
                          <ul className="space-y-1">
                            {(f.options ?? []).map((o: any, j: number) => (
                              <li key={j} className="flex items-center gap-1">
                                <Input className="min-w-0 flex-1" data-testid={`wf-field-option-label-${i}-${j}`} placeholder="Shown as" value={o.label ?? ""} onChange={(e) => setOption(i, j, { label: e.target.value })} />
                                <Input className="mono min-w-0 flex-1" data-testid={`wf-field-option-value-${i}-${j}`} placeholder="the value the step gets" value={typeof o.value === "string" ? o.value : JSON.stringify(o.value ?? "")} onChange={(e) => setOption(i, j, { value: e.target.value })} />
                                <TrashButton testid={`wf-field-option-remove-${i}-${j}`} size="sm" label={`Remove option ${j + 1}`} onClick={() => setWf((w) => ({ ...w, inputFields: w.inputFields.map((x: any, k: number) => (k === i ? { ...x, options: x.options.filter((_: any, m: number) => m !== j) } : x)) }))} />
                              </li>
                            ))}
                          </ul>
                          <Button variant="link" size="sm" className="h-auto px-0 text-2xs" type="button" data-testid={`wf-field-option-add-${i}`}
                            onClick={() => setWf((w) => ({ ...w, inputFields: w.inputFields.map((x: any, k: number) => (k === i ? { ...x, options: [...(x.options ?? []), { label: "", value: "" }] } : x)) }))}>Add an option</Button>
                        </div>
                      )}
                      <div className="mt-1 flex justify-end">
                        <TrashButton testid={`wf-field-remove-${i}`} size="sm" label={`Remove the field “${f.label || f.path || i + 1}”`}
                          onClick={() => setWf((w) => ({ ...w, inputFields: w.inputFields.filter((_: any, k: number) => k !== i) }))} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-2">
              <span className="label">The values as JSON<Help id="wf-inputs-json" /></span>
              <JsonEditor testid="wf-inputs" rows={3} invalid={!inputsValid(inputsText)} title="The workflow's inputs, as a JSON object" value={inputsText}
                placeholder={'{\n  "prlink": ""\n}'}
                onChange={(t) => { setInputsText(t); const v = parseInputs(t); if (v) setWf((cur) => ({ ...cur, inputs: v })); }} />
            </div>
          </div>
            </div>
            {/* Archive rather than delete (15.2): a workflow with runs cannot be deleted. */}
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3" data-testid="wf-danger">
              <AsyncButton data-testid="wf-archive" variant="outline" disabled={!savedName} onClick={toggleArchive}
                title={isArchived ? "Put it back in service: it is offered again and its schedules fire again" : "Take it out of service: hidden from every list, its schedules stop firing, and its runs are kept"}>
                {isArchived ? "Unarchive workflow" : "Archive workflow"}
              </AsyncButton>
              <TrashButton testid="wf-delete" label={runCount > 0 ? "Delete workflow" : `Delete ${savedName || "workflow"}`}
                disabled={!savedName || runCount > 0}
                title={!savedName ? "Nothing to delete yet: give it a name first"
                  : runCount > 0 ? `Its ${runCount} run${runCount === 1 ? " is" : "s are"} kept in full, so it cannot be deleted. Archive it instead.`
                    : "Remove it for good: it has no runs, so there is no record to keep."}
                onClick={() => setConfirmingDelete(true)} />
            </div>
          </section>
          )}
          {tab === "step" && (
          <div role="tabpanel" data-testid="step-tab">
          {sel && selected
            ? <NodePanel node={sel} servers={paletteReady ? namesByAgent : null} scriptsEnabled={scriptsEnabled} adapter={wf.agent || meta?.default_adapter || "claude-code"} onDelete={() => removeNode(selected)} change={(patch) => setDefs((cur) => ({ ...cur, [selected]: { ...cur[selected], ...patch } as NodeDef }))} />
            : pickedEdge
            ? (
              <div data-testid="edge-panel" className="rounded border-2 border-ring bg-accent p-3 text-sm">
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">Connection selected</div>
                <div className="mb-3 font-medium" data-testid="edge-label">{defs[pickedEdge.source]?.id ?? "?"} → {defs[pickedEdge.target]?.id ?? "?"}</div>
                <p className="mb-3 text-slate-700">“{defs[pickedEdge.target]?.id}” runs after “{defs[pickedEdge.source]?.id}” has completed.</p>
                <div className="flex items-center gap-2">
                  <TrashButton testid="edge-delete" label="Delete this connection" title="Delete this connection: the arrow between the two steps goes" onClick={() => { setEdges((cur) => cur.filter((e) => e.id !== pickedEdge.id)); setSelectedEdge(null); }} />
                  <span className="text-xs text-slate-500">or press Backspace</span>
                </div>
              </div>
            )
            : <div className="text-sm text-slate-500" data-testid="panel-empty">Select a node to edit it. Connect nodes by dragging from the bottom handle of one to the top handle of another: the arrow points to the node that runs after. Nodes marked “runs first” have nothing pointing to them.</div>}
          </div>
          )}
          </fieldset>
        </aside>
      </div>

      {creating && (
        <>
          <div data-testid="new-wf-backdrop" className="fixed inset-0 z-40 bg-black/20" onClick={() => setCreating(false)} />
          <aside data-testid="new-wf-panel" role="dialog" aria-modal="true" aria-label="New workflow"
            className="slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl" style={{ width: newWfResize.width }}>
            <PanelResizeHandle testid="new-wf-panel-resize" label="Resize the new workflow panel" resize={newWfResize} />
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">New workflow</h2>
              <Button variant="ghost" size="icon-sm" className="text-slate-500" type="button" data-testid="new-wf-close" aria-label="Close" title="Close (Escape)" onClick={() => setCreating(false)}>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </Button>
            </div>
            <label className="mb-3 block"><span className="label">Name</span>
              <Input data-testid="new-wf-name" autoFocus  placeholder="daily-triage" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <span className="mt-1 block text-xs text-slate-500">Lower-case letters, digits and dashes.</span>
            </label>
            <label className="mb-3 block"><span className="label">Working directory (optional)</span>
              <Input className="mono" data-testid="new-wf-base-dir"  placeholder={meta ? `${meta.workspace_dir}/${formName || "<name>"}` : ""} value={form.baseDir} onChange={(e) => setForm({ ...form, baseDir: e.target.value })} />
              <span className="mt-1 block text-xs text-slate-500">Where its steps run. Empty: a folder of its own in the workspace.</span>
            </label>
            <div className="mb-3 grid grid-cols-3 gap-2">
              {SHOW_BUDGETS && <>
                <label><span className="label">Warn $</span><Input data-testid="new-wf-warn"  value={form.warn} onChange={(e) => setForm({ ...form, warn: e.target.value })} /></label>
                <label><span className="label">Max $</span><Input data-testid="new-wf-max"  value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} /></label>
              </>}
            </div>
            {formName && formProblem && <p data-testid="new-wf-problem" className="mb-3 text-sm text-red-700">{formProblem}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="default" data-testid="new-wf-create"  disabled={!!formProblem} title={formProblem ?? undefined} onClick={createFromForm}>Create</Button>
              <Button variant="outline" data-testid="new-wf-import"  onClick={() => { setCreating(false); openImport(); }}>Import instead</Button>
            </div>
            <p className="mt-4 text-xs text-slate-500">The workflow is saved as soon as it has its first step. Its settings stay editable in the panel on the right of the designer.</p>
            </div>
          </aside>
        </>
      )}
      {importOpen && (
        <Modal title="Import a workflow" testid="import-modal" onClose={() => setImportOpen(false)}>
          <Tabs value={importTab} onValueChange={(v) => { setImportTab(v as "template" | "yaml"); setImportErrors([]); }}>
            <TabsList className="mb-3">
              <TabsTrigger value="template" data-testid="import-tab-template">From templates</TabsTrigger>
              <TabsTrigger value="yaml" data-testid="import-tab-yaml">YAML</TabsTrigger>
            </TabsList>
            <TabsContent value="template">
              {templates === null && <p className="mb-3 flex items-center gap-2 text-sm text-slate-600" data-testid="import-template-loading"><Spinner /> Reading the templates…</p>}
              {templatesError && <p className="mb-3 text-sm text-slate-700" data-testid="import-template-list-error">The list of templates could not be read ({templatesError}). Close this and open it again to retry, or paste a workflow on the YAML tab.</p>}
              {templates && templates.length > 0 && (
                <div role="radiogroup" aria-label="Templates" data-testid="import-template-list" className="mb-3 max-h-72 overflow-auto rounded-md border border-slate-300">
                  {[...new Set(templates.map((t) => t.category))].map((cat) => (
                    <div key={cat}>
                      <div data-testid="import-template-category" className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">{cat}</div>
                      {templates.filter((t) => t.category === cat).map((t) => (
                        <Button key={t.folder} variant="ghost" type="button" role="radio" aria-checked={importTemplate === t.folder} data-testid={`import-template-option-${t.name}`}
                          className={`flex h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-none px-3 py-2 text-left ${importTemplate === t.folder ? "bg-accent" : ""}`}
                          onClick={() => { setImportTemplate(t.folder); setImportErrors([]); }} onDoubleClick={() => { setImportTemplate(t.folder); void importFromTemplate(t.folder); }}>
                          <span className="text-sm font-medium text-slate-900">{t.name}</span>
                          <span className="text-xs font-normal text-slate-600">{t.description}</span>
                        </Button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              <p data-testid="import-templates" className="mb-3 text-xs text-slate-500">
                From the <a className="underline" href={meta?.templates_repo ?? "https://github.com/ccwukong/chief-workflow-templates"} target="_blank" rel="noreferrer">workflow templates</a> repository.
                Templates are made by the community: read one before you run it; using it is your own responsibility.
              </p>
              {importErrors.length > 0 && <ul data-testid="import-errors" className="mb-2 list-disc pl-5 text-sm text-red-800">{importErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
              <AsyncButton data-testid="import-template-load" variant="default" disabled={!importTemplate.trim()} onClick={importFromTemplate}>Load onto the canvas</AsyncButton>
            </TabsContent>
            <TabsContent value="yaml">
              <div className="mb-2"><YamlEditor testid="import-yaml" ariaLabel="Workflow YAML" value={importText} onChange={setImportText} placeholder="Paste or write a workflow's YAML here" /></div>
              {importErrors.length > 0 && <ul data-testid="import-errors" className="mb-2 list-disc pl-5 text-sm text-red-800">{importErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
              <AsyncButton data-testid="import-load" variant="default" disabled={!importText.trim()} onClick={doImport}>Load onto the canvas</AsyncButton>
            </TabsContent>
          </Tabs>
        </Modal>
      )}

      {confirmingDelete && savedName && (
        <Modal title={`Delete "${savedName}"?`} testid="delete-modal" onClose={() => setConfirmingDelete(false)}>
          <p className="mb-3 text-sm text-slate-700">It has no runs, so nothing has been recorded from it. This cannot be undone.</p>
          <div className="flex flex-wrap gap-2">
            <AsyncButton data-testid="delete-yes" variant="destructive" onClick={() => { setConfirmingDelete(false); void deleteThis(); }}>Delete</AsyncButton>
            <Button variant="outline" data-testid="delete-no" onClick={() => setConfirmingDelete(false)}>Keep it</Button>
          </div>
        </Modal>
      )}

      {exported !== null && (
        <Modal title={`${savedName}.yaml`} testid="export-modal" onClose={() => setExported(null)}>
          <Textarea data-testid="export-yaml" readOnly rows={18} className="mono text-xs mb-2" value={exported} />
          <Button asChild size="sm"><a data-testid="export-download" download={`${savedName}.yaml`} href={`data:text/yaml;charset=utf-8,${encodeURIComponent(exported)}`}>Download</a></Button>
        </Modal>
      )}
    </div>
  );
}

const inputsValid = (text: string) => parseInputs(text) !== null;

const FIELD_TYPE_LABEL: Record<string, string> = {
  text: "One line of text",
  "long-text": "A longer text",
  number: "A number",
  "choose-one": "One of a list",
  "choose-many": "Some of a list",
  "yes-no": "Yes or no",
};

const PANEL_DEFAULT = 384, PANEL_MIN = 320, PANEL_MAX_SHARE = 0.6;
const clampPanel = (w: number) => Math.round(Math.min(Math.max(w, PANEL_MIN), Math.max(PANEL_MIN, window.innerWidth * PANEL_MAX_SHARE)));

export function Designer({ name }: { name: string | null }) {
  return <ReactFlowProvider><DesignerInner name={name} /></ReactFlowProvider>;
}
