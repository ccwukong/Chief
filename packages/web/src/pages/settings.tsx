import { useEffect, useRef, useState } from "react";
import { api, get } from "../api";
import { AsyncButton, ErrorBox, Field, Help, go, readDraft, removeDraft, useHashRoute, writeDraft } from "../ui";
import { applyAppearance, appearanceNow, BASE_COLORS, isBaseColor, isTextScale, isTheme, TEXT_SCALES, useAppTheme, type BaseColor, type TextScale, type Theme } from "../theme";
import { SHOW_BUDGETS } from "../features";
import { McpServers } from "./mcp-section";
import { ModelSelect } from "../designer/panel";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";

/** `#/settings` is General. The others keep an address (`#/settings/agents`) so a link can open that section. */
const SETTINGS_TABS = [
  ["general", "General"],
  ["appearance", "Appearance"],
  ["bot", "Chief bot"],
  ["agents", "Agent CLIs"],
  ["mcp", "MCP servers"],
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number][0];
const isSettingsTab = (value: string | undefined): value is SettingsTab => SETTINGS_TABS.some(([id]) => id === value);
const TAB_TRIGGER = "h-8 px-3 text-sm font-medium text-slate-600 data-[state=active]:bg-surface data-[state=active]:font-semibold data-[state=active]:text-slate-900 data-[state=active]:shadow-sm";

/** Shape of `/api/doctor`'s `providers` (the web app may not import the engine). */
interface ProviderState { name: string; enabled: boolean; chosen: boolean; found: boolean; path: string | null; version: string | null; ok: boolean; note?: string }
const AGENT_LABEL: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", antigravity: "Antigravity", opencode: "OpenCode" };
const ADAPTERS = ["claude-code", "codex", "grok-build", "antigravity", "opencode"];

export function Settings() {
  const route = useHashRoute();
  const tab: SettingsTab = isSettingsTab(route[1]) ? route[1] : "general";
  const [f, setF] = useState<Record<string, any> | null>(null);
  const [doctor, setDoctor] = useState<any | null>(null);
  const [defaultWorkspace, setDefaultWorkspace] = useState("");
  const [mcpWritable, setMcpWritable] = useState<string[]>([]);
  const [mcpAuthable, setMcpAuthable] = useState<string[]>([]);
  const [mcpLogoutable, setMcpLogoutable] = useState<string[]>([]);
  useEffect(() => { get("/api/meta").then((m) => { setDefaultWorkspace(m?.default_workspace_dir ?? ""); setMcpWritable(Array.isArray(m?.mcp_writable) ? m.mcp_writable : []); setMcpAuthable(Array.isArray(m?.mcp_auth) ? m.mcp_auth : []); setMcpLogoutable(Array.isArray(m?.mcp_logout) ? m.mcp_logout : []); }).catch(() => {}); }, []);
  const [error, setError] = useState<string | null>(null);

  const [state, setState] = useState<"saved" | "saving" | "invalid">("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef<Record<string, any> | null>(null);
  const saving = useRef(false);
  // Edit counter: a save only clears the draft if nothing was typed while it was in flight.
  const typed = useRef(0);
  const load = () => get("/api/settings").then((s) => {
    // An unsaved draft (invalid value, or a refresh mid-typing) wins over the server.
    const draft = readDraft<Record<string, any>>("settings");
    const form = {
      adapter: s["default-adapter"] ?? "claude-code",
      warn: s["default-budget"]?.["warn-usd"] ?? "", max: s["default-budget"]?.["max-usd"] ?? "",
      limit: s["output-size-limit"] ?? 20000, maxRuns: s["max-runs"] ?? 4, notify: s.notify !== false, takeaways: s.takeaways !== false, workspace: s["workspace-dir"] ?? "", editor: s["editor-command"] ?? "",
      notifyCommand: s["notify-command"] ?? "", notifyNetwork: s["notify-network"] === true, notifyEnv: Array.isArray(s["notify-env"]) ? s["notify-env"].join(", ") : "", notifySummary: s["notify-summary"] === true,
      ...(draft ?? {}),
    };
    setF(form);
    if (draft) void save(form);
  }).catch((e) => setError(e.message));
  const save = async (form: Record<string, any>) => {
    // One save at a time, always the newest form: parallel saves could land out of order and revert a field.
    latest.current = form;
    if (saving.current) return;
    saving.current = true;
    try {
      while (latest.current) {
        const next = latest.current;
        latest.current = null;
        // Typing during this request must keep its draft (E6.6-2).
        const edits = typed.current;
        const budget: Record<string, number> = {};
        for (const [key, v] of [["warn-usd", next.warn], ["max-usd", next.max]] as const) {
          if (v === "" || v == null) continue;
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) { setState("invalid"); setError(`${key} must be a positive number. Nothing is saved until this is corrected.`); return; }
          budget[key] = n;
        }
        const maxRuns = Number(next.maxRuns);
        if (!Number.isInteger(maxRuns) || maxRuns < 0) { setState("invalid"); setError("Runs at once must be a whole number; 0 means no limit. Nothing is saved until this is corrected."); return; }
        const limit = Number(next.limit);
        if (!Number.isInteger(limit) || limit < 100) { setState("invalid"); setError("The output size limit must be a whole number of at least 100 characters. Nothing is saved until this is corrected."); return; }
        setState("saving");
        try {
          await api("PUT", "/api/settings", {
            "default-adapter": next.adapter,
            "default-budget": budget, "output-size-limit": limit, "max-runs": maxRuns, notify: !!next.notify, takeaways: !!next.takeaways, "workspace-dir": String(next.workspace).trim() || null,
            "editor-command": String(next.editor ?? "").trim() || null,
            // 21.3: the person's own notification command and its sandbox; the approval is never sent from here.
            "notify-command": String(next.notifyCommand ?? "").trim() || null, "notify-network": !!next.notifyNetwork,
            "notify-env": String(next.notifyEnv ?? "").split(/[\s,]+/).filter(Boolean), "notify-summary": !!next.notifySummary,
          });
          window.dispatchEvent(new CustomEvent("chief:notify-settings"));
        } catch (e: any) { setState("invalid"); setError(e.message); return; }
        // The open chief bot panel follows the default agent CLI.
        window.dispatchEvent(new CustomEvent("chief:settings", { detail: { "default-adapter": next.adapter } }));
        if (typed.current === edits && !latest.current) removeDraft("settings");
        setError(null);
        setState("saved");
        setSavedAt(new Date());
      }
      loadDoctor();
    } finally { saving.current = false; }
  };
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  // A slow check must not overwrite a newer one: refreshing MCP asks again, and the earlier answer can arrive last.
  const doctorAsked = useRef(0);
  const loadDoctor = () => {
    const n = ++doctorAsked.current;
    get("/api/doctor").then((d) => { if (n === doctorAsked.current) setDoctor(d); }).catch(() => {});
  };
  useEffect(() => { load(); loadDoctor(); }, []);

  if (!f) return <div className="p-6"><ErrorBox error={error} />Loading…</div>;
  const setValue = (k: string, value: unknown) => {
    const next = { ...f, [k]: value };
    setF(next);
    writeDraft("settings", next);
    typed.current += 1;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(next), 400);
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const next = { ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value };
    setF(next);
    writeDraft("settings", next);
    typed.current += 1;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(next), 400);
  };

  const select = (next: string) => {
    if (next === tab) return;
    go(next === "general" ? "/settings" : `/settings/${next}`);
  };

  return (
    <div className="page-width py-6" data-testid="page-column">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-xl font-semibold">Settings</h1>
        <div data-testid="settings-status" data-state={state} className={`text-sm ${state === "invalid" ? "text-amber-800" : "text-slate-500"}`}>
          {state === "saving" && "Saving…"}
          {state === "saved" && (savedAt ? `✓ Saved automatically · ${savedAt.toLocaleTimeString([], { hour12: false })}` : "Changes are saved automatically.")}
          {state === "invalid" && "● Not saved yet: see the message above."}
        </div>
      </div>
      <ErrorBox error={error} />
      <Tabs value={tab} onValueChange={select} data-testid="settings-tabs-root" data-tab={tab} className="min-w-0">
        <TabsList aria-label="Settings sections" data-testid="settings-tabs" className="mb-4 inline-flex h-auto w-fit max-w-full flex-wrap justify-start gap-0.5 border border-slate-300 bg-slate-100 p-0.5">
          {SETTINGS_TABS.map(([id, label]) => (
            <TabsTrigger key={id} value={id} data-testid={`settings-tab-${id}`} className={TAB_TRIGGER}>{label}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="general" data-testid="settings-pane-general" className="mt-0 min-w-0">
      <div className="grid items-start gap-5 xl:grid-cols-3">
      <Card className="min-w-0 xl:col-span-2" data-testid="settings-card">
          <Field label="Default agent CLI" hint="What a workflow or a step uses when it does not choose one. Only the CLIs switched on in Agent CLIs are offered.">
          <Select data-testid="setting-default-adapter"  value={f.adapter} onChange={set("adapter")}>
            {((doctor?.providers ?? []) as ProviderState[]).filter((p) => p.enabled || p.name === f.adapter).map((p) => <option key={p.name} value={p.name}>{AGENT_LABEL[p.name] ?? p.name}</option>)}
            {!doctor && ADAPTERS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a] ?? a}</option>)}
          </Select>
        </Field>
        <BackupModel providers={(doctor?.providers ?? null) as ProviderState[] | null} />
        <div className="grid gap-x-3 sm:grid-cols-2 lg:grid-cols-3">
          {/* Hidden with budgets (15.24); `save` still sends the stored values, so hiding does not clear them. */}
          {SHOW_BUDGETS && (
            <>
              <Field label="Default budget: warn (USD)" help="setting-warn-usd"><Input data-testid="setting-warn-usd"  value={f.warn} onChange={set("warn")} /></Field>
              <Field label="Default budget: max (USD)" help="setting-max-usd" hint="Used when a workflow sets none"><Input data-testid="setting-max-usd"  value={f.max} onChange={set("max")} /></Field>
            </>
          )}
          <Field label="Output size limit (chars)" hint="Larger outputs are truncated in prompts"><Input data-testid="setting-output-size-limit"  value={f.limit} onChange={set("limit")} /></Field>
          <Field label="Runs at once" help="setting-max-runs" hint="More than this wait their turn; 0 is no limit"><Input data-testid="setting-max-runs" value={f.maxRuns} onChange={set("maxRuns")} /></Field>
        </div>
        <Field label="Workspace directory" help="setting-workspace-dir" hint={`Base directory for workflows created in the designer. Empty: ${defaultWorkspace || "the default"}`}><Input className="mono" data-testid="setting-workspace-dir"  placeholder={defaultWorkspace} value={f.workspace} onChange={set("workspace")} /></Field>
        <Field label="Editor command" help="setting-editor-command" hint="Opens a failed run's copy of the repository. Empty: code, else the system's opener"><Input className="mono" data-testid="setting-editor-command" placeholder="code" value={f.editor ?? ""} onChange={set("editor")} /></Field>
        <label className="mb-4 flex items-center gap-2 text-sm"><Checkbox data-testid="setting-notify" checked={!!f.notify} onCheckedChange={(v) => setValue("notify", !!v)} /> Notify me when a gate is waiting, a run fails, or a long run completes</label>
        <NotifyCommand f={f} setValue={setValue} />
        <label className="mb-4 flex items-center gap-2 text-sm"><Checkbox data-testid="setting-takeaways" checked={!!f.takeaways} onCheckedChange={(v) => setValue("takeaways", !!v)} /> Write a takeaway when a run completes (one short agent call). It suggests gists you can save</label>
        <KeepAwake />
      </Card>

      <Card className="min-w-0" data-testid="doctor-summary">
        <div className="mb-2 flex items-center gap-3">
          <span className="text-sm font-semibold">Environment</span>
        </div>
        {!doctor ? "Checking…" : (
          <div className="text-sm">
            <div data-testid="doctor-ok" className={doctor.ok ? "text-green-800" : "text-red-800"}>{doctor.ok ? "All good." : `Problems: ${doctor.problems.join("; ")}`}</div>
            <div className="mono mt-2 text-sm text-slate-700 [overflow-wrap:anywhere]">
              <div>home {doctor.home}</div>
              <div>database ok · {doctor.db.migrations} migration(s)</div>
              <div data-testid="doctor-sandbox">sandbox {doctor.sandbox.available ? `ok (${doctor.sandbox.backend})` : `unavailable: ${doctor.sandbox.reason}`} → check steps {doctor.sandbox.script_nodes}</div>
              <div data-testid="doctor-mcp">{doctor.mcp_servers} MCP servers known</div>
              {doctor.adapters.map((a: any) => <div key={a.name} data-testid={`doctor-adapter-${a.name}`}>{a.name}: {a.found ? `${a.version ?? "?"} ${a.ok ? "ok" : a.note ?? ""}` : a.note ?? "not found"}</div>)}
            </div>
          </div>
        )}
      </Card>
      </div>
        </TabsContent>

        <TabsContent value="appearance" data-testid="settings-pane-appearance" className="mt-0 min-w-0">
          <Appearance />
        </TabsContent>
        <TabsContent value="bot" data-testid="settings-pane-bot" className="mt-0 min-w-0">
          <BotSettings providers={(doctor?.providers ?? null) as ProviderState[] | null} />
        </TabsContent>
        <TabsContent value="agents" data-testid="settings-pane-agents" className="mt-0 min-w-0">
          <Providers providers={(doctor?.providers ?? null) as ProviderState[] | null} loading={!doctor}
            defaultAdapter={String(f.adapter ?? "")} onChange={() => { loadDoctor(); load(); }} />
        </TabsContent>
        <TabsContent value="mcp" data-testid="settings-pane-mcp" className="mt-0 min-w-0">
          {doctor
            ? <McpServers writable={mcpWritable} authable={mcpAuthable} logoutable={mcpLogoutable} onRefreshed={loadDoctor} providers={((doctor.providers ?? []) as ProviderState[]).map((p) => ({ name: p.name, enabled: p.enabled, found: p.found }))} />
            : <p className="text-sm text-slate-500">Checking…</p>}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Appearance (15.8): applied at once, stored as chief's setting (not the browser's) so the desktop app and browser agree. */
function Appearance() {
  const [theme, setTheme] = useState<Theme>(() => appearanceNow().theme);
  const [scale, setScale] = useState<TextScale>(() => appearanceNow().scale);
  const [base, setBase] = useState<BaseColor>(() => appearanceNow().base);
  const [error, setError] = useState<string | null>(null);
  // main.tsx already applied these before the first render.
  useEffect(() => {
    get("/api/settings").then((s) => {
      setTheme(isTheme(s.theme) ? s.theme : "system");
      setScale(isTextScale(s["font-size"]) ? s["font-size"] : "default");
      setBase(isBaseColor(s["base-color"]) ? s["base-color"] : "neutral");
    }).catch((e) => setError(e.message));
  }, []);
  // What `system` resolves to now (main.tsx installs the OS listener).
  const painted = useAppTheme();

  const choose = async (next: { theme?: Theme; scale?: TextScale; base?: BaseColor }) => {
    const t = next.theme ?? theme, s = next.scale ?? scale, b = next.base ?? base;
    setTheme(t); setScale(s); setBase(b);
    applyAppearance(t, s, b);
    try {
      await api("PUT", "/api/settings", { theme: t, "font-size": s, "base-color": b });
      setError(null);
    } catch (e: any) { setError(e.message); }
  };

  const themes: [Theme, string, string][] = [["light", "Light", "A light background with dark text"], ["dark", "Dark", "A dark background with light text"], ["system", "System", "Follow System Settings → Appearance"]];
  return (
    <Card className="mb-5" data-testid="appearance">
      <h2 className="mb-3 text-sm font-semibold">Appearance</h2>
      <ErrorBox error={error} testid="appearance-error" />
      <div className="flex flex-wrap items-start gap-6">
        <div className="min-w-0">
          <span className="label">Theme</span>
          <div className="flex rounded border border-slate-300 p-0.5" role="group" aria-label="Theme">
            {themes.map(([value, label, title]) => (
              <Button variant="ghost" key={value} type="button" data-testid={`theme-${value}`} aria-pressed={theme === value} title={title} className={`rounded px-3 py-1 text-sm ${theme === value ? "bg-primary text-primary-foreground" : "text-slate-700 hover:bg-slate-100"}`} onClick={() => void choose({ theme: value })}>{label}</Button>
            ))}
          </div>
          <p className="mt-1 text-sm text-slate-500" data-testid="theme-now">
            {theme === "system" ? `Following the system, which is ${painted} right now.` : `Always ${theme}.`}
          </p>
        </div>
        <div className="min-w-0">
          <Field label="Colour scheme" hint="The greys behind everything. Neutral is pure grey; Slate, the old default, had a blue cast.">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colour scheme">
              {(Object.keys(BASE_COLORS) as BaseColor[]).map((value) => (
                <Button variant="outline" key={value} type="button" data-testid={`base-${value}`} aria-pressed={base === value}
                  title={`${BASE_COLORS[value]} greys`} onClick={() => void choose({ base: value })}
                  className={`h-auto flex-col gap-1 px-2 py-1.5 ${base === value ? "ring-2 ring-ring" : ""}`}>
                  <span aria-hidden="true" className="flex overflow-hidden rounded-sm border border-slate-300" data-base-swatch={value}>
                    {BASE_SWATCH[value].map((colour) => <span key={colour} className="block h-3 w-3" style={{ background: colour }} />)}
                  </span>
                  <span className="text-xs">{BASE_COLORS[value]}</span>
                </Button>
              ))}
            </div>
          </Field>
        </div>
        <div className="min-w-0">
          <Field label="Text size" hint="Applies to the whole app: prose, tables and code alike. Default is the size Chief ships with.">
            <Select data-testid="setting-font-size"  value={scale} onChange={(e) => void choose({ scale: e.target.value as TextScale })}>
              {(Object.keys(TEXT_SCALES) as TextScale[]).map((k) => <option key={k} value={k}>{SCALE_NAMES[k]}</option>)}
            </Select>
          </Field>
          {/* The preview rows keep their own sizes on purpose. */}
          <div className="rounded border border-slate-200 p-2" data-testid="font-preview">
            <div className="text-sm" data-size="body">Body text · the prompt you write and the results you read</div>
            <div className="text-xs text-slate-600" data-size="code">Code and hints · a JSON result or a path</div>
            <div className="text-2xs uppercase tracking-wide text-slate-500" data-size="label">Labels · field names and badges</div>
          </div>
        </div>
      </div>
    </Card>
  );
}

// Literal Tailwind values, not `var(--color-slate-*)`: that token is the chosen ramp, so every swatch would look the same.
const BASE_SWATCH: Record<BaseColor, string[]> = {
  neutral: ["oklch(87% 0 none)", "oklch(55.6% 0 none)", "oklch(37.1% 0 none)"],
  gray: ["oklch(87.2% 0.01 258.338)", "oklch(55.1% 0.027 264.364)", "oklch(37.3% 0.034 259.733)"],
  slate: ["oklch(86.9% 0.022 252.894)", "oklch(55.4% 0.046 257.417)", "oklch(37.2% 0.044 257.287)"],
  stone: ["oklch(86.9% 0.005 56.366)", "oklch(55.3% 0.013 58.071)", "oklch(37.4% 0.01 67.558)"],
  zinc: ["oklch(87.1% 0.006 286.286)", "oklch(55.2% 0.016 285.938)", "oklch(37% 0.013 285.805)"],
};

const SCALE_NAMES: Record<TextScale, string> = { default: "Default", large: "Large", larger: "Larger", largest: "Largest" };

/** 26.1: the CLI and model that take over when a step's own are refused. Saved as it is chosen. */
function BackupModel({ providers }: { providers: ProviderState[] | null }) {
  const [backup, setBackup] = useState<{ agent: string; model: string | null } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    get<Record<string, any>>("/api/settings").then((s) => { setBackup(s["backup-model"] ?? null); setLoaded(true); }).catch((e) => setError(e.message));
  }, []);
  const choose = async (next: { agent: string; model: string | null } | null) => {
    setBackup(next);
    try { await api("PUT", "/api/settings", { "backup-model": next }); setError(null); } catch (e: any) { setError(e.message); }
  };
  const offered = (providers ?? []).filter((p) => (p.enabled && p.found) || p.name === backup?.agent).map((p) => p.name);
  const names = backup && !offered.includes(backup.agent) ? [...offered, backup.agent] : offered;
  return (
    <div data-testid="backup-model" className="grid gap-x-3 sm:grid-cols-2">
      <Field label="Backup agent CLI" hint="When a model is refused (a limit, a plan, a login), the step moves to this one by itself and the run says so. Not once the step may have changed something.">
        <Select data-testid="setting-backup-agent" value={backup?.agent ?? ""} disabled={!loaded} onChange={(e) => void choose(e.target.value ? { agent: e.target.value, model: null } : null)}>
          <option value="">None: a refused step fails</option>
          {names.map((n) => <option key={n} value={n}>{AGENT_LABEL[n] ?? n}</option>)}
        </Select>
      </Field>
      {backup && <ModelSelect adapter={backup.agent} value={backup.model ?? undefined} testid="setting-backup-model" onChange={(v) => void choose({ agent: backup.agent, model: v || null })} />}
      <ErrorBox error={error} testid="backup-model-error" />
    </div>
  );
}

/** chief bot settings (15.87). `auto` is not a CLI: the bot follows the page (a run's CLI, or the workflow's). */
function BotSettings({ providers }: { providers: ProviderState[] | null }) {
  const [adapter, setAdapter] = useState("auto");
  const [model, setModel] = useState("");
  const [tools, setTools] = useState("read-only");
  const [mcp, setMcp] = useState("none");
  const [explain, setExplain] = useState(true);
  const [defaultAdapter, setDefaultAdapter] = useState("claude-code");
  // Must match `DEFAULT_CONTEXT_BUDGET` in `ask.ts` (checked by E15.98-1).
  const CONTEXT_BUDGET_DEFAULT = 100_000;
  const [budget, setBudget] = useState(String(CONTEXT_BUDGET_DEFAULT));
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get("/api/settings").then((s: any) => {
      setAdapter(typeof s["assistant-adapter"] === "string" && s["assistant-adapter"] ? s["assistant-adapter"] : "auto");
      setModel(typeof s["assistant-model"] === "string" ? s["assistant-model"] : "");
      setTools(typeof s["assistant-tools"] === "string" ? s["assistant-tools"] : "read-only");
      setMcp(typeof s["assistant-mcp"] === "string" ? s["assistant-mcp"] : "none");
      setDefaultAdapter(typeof s["default-adapter"] === "string" ? s["default-adapter"] : "claude-code");
      setBudget(String(Number(s["assistant-context-budget"]) || CONTEXT_BUDGET_DEFAULT));
      setExplain(s["explain-failures"] !== false);
      setLoaded(true);
    }).catch((e: any) => setError(e.message));
  }, []);

  const save = async (patch: Record<string, unknown>) => {
    try {
      await api("PUT", "/api/settings", patch);
      setError(null);
      // The open panel says which CLI and model answer.
      window.dispatchEvent(new CustomEvent("chief:settings", { detail: patch }));
    } catch (e: any) { setError(e.message); }
  };

  // A model id belongs to its CLI, so changing the CLI clears the model.
  const chooseAdapter = (next: string) => {
    setAdapter(next);
    if (next !== adapter) { setModel(""); void save({ "assistant-adapter": next, "assistant-model": "" }); }
  };

  // `auto` has no model list of its own: offer the default CLI's.
  const listAdapter = adapter === "auto" ? defaultAdapter : adapter;
  // Keep a stored choice whose CLI was since switched off, or the field would misleadingly read `Auto`.
  const offered = providers ?? [];
  const enabled = offered.filter((p) => p.enabled);
  const shown = adapter === "auto" || offered.some((p) => p.name === adapter);
  const options = enabled.length ? enabled : offered;
  const modelHint = adapter === "auto"
    ? `Following the page. Its models come from ${AGENT_LABEL[listAdapter] ?? listAdapter}, Chief's default CLI.`
    : `from ${AGENT_LABEL[adapter] ?? adapter}`;

  return (
    <Card className="mb-5" data-testid="bot-settings">
      <h2 className="mb-1 text-sm font-semibold">Chief bot</h2>
      <p className="mb-3 text-sm text-slate-500">Answers wherever you ask: on Today, a workflow, a run, or ⌘K anywhere. It answers with an agent CLI, never with an API key of its own.</p>
      {error && <p data-testid="bot-settings-error" className="mb-2 text-sm text-red-700">{error}</p>}
      <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Agent CLI" hint="Auto follows the page: a run's CLI on its run, the workflow's on the canvas.">
          <Select data-testid="setting-bot-adapter" value={adapter} disabled={!loaded} onChange={(e) => chooseAdapter(e.target.value)}>
            <option value="auto">Auto — follow the page</option>
            {!shown && <option value={adapter}>{AGENT_LABEL[adapter] ?? adapter}</option>}
            {options.map((p) => <option key={p.name} value={p.name}>{AGENT_LABEL[p.name] ?? p.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2 lg:col-span-1" data-testid="setting-bot-model-field">
          {/* `saySource={false}`: the hint below says the source, including for `auto`. */}
          <ModelSelect adapter={listAdapter} value={model || undefined} testid="setting-bot-model" saySource={false}
            onChange={(v) => { setModel(v); void save({ "assistant-model": v }); }} />
          <p className="mt-1 text-sm text-slate-500" data-testid="bot-model-hint">{modelHint}</p>
        </div>
        <Field label="What it may reach" hint="Read-only can look in the folder it works in and in Chief's directory (its database, logs and files), and can query that database. It cannot write or edit. Claude Code holds reading to those places; the other CLIs are told to, and cannot be held to them.">
          <Select data-testid="setting-bot-tools" value={tools} disabled={!loaded}
            onChange={(e) => { setTools(e.target.value); void save({ "assistant-tools": e.target.value }); }}>
            <option value="none">No tools</option>
            <option value="read-only">Read-only — its folder and Chief's directory</option>
            <option value="default">All of the CLI's own</option>
          </Select>
        </Field>
        <Field label="MCP servers" hint="Whatever the chosen CLI is already connected to, read from that CLI.">
          <Select data-testid="setting-bot-mcp" value={mcp} disabled={!loaded}
            onChange={(e) => { setMcp(e.target.value); void save({ "assistant-mcp": e.target.value }); }}>
            <option value="none">None</option>
            <option value="all">Every connected server</option>
          </Select>
        </Field>
        <Field label="Compact a conversation after" hint="Tokens the CLI reports reading for the session. Past this, Chief has the conversation summarised and continues from the notes.">
          <Input data-testid="setting-bot-context-budget" inputMode="numeric" value={budget} disabled={!loaded}
            onChange={(e) => setBudget(e.target.value)}
            onBlur={(e) => {
              // On blur, not per keystroke: a partly typed number would compact at once.
              const n = Number(e.target.value);
              if (!Number.isFinite(n) || n < 10_000) { setBudget(String(CONTEXT_BUDGET_DEFAULT)); void save({ "assistant-context-budget": CONTEXT_BUDGET_DEFAULT }); }
              else void save({ "assistant-context-budget": Math.round(n) });
            }} />
        </Field>
      </div>
      <label className="mt-1 flex items-center gap-2 text-sm"><Checkbox data-testid="setting-explain-failures" checked={explain} disabled={!loaded} onCheckedChange={(v) => { setExplain(!!v); void save({ "explain-failures": !!v }); }} /> Explain a failed run when I open it (one short agent call, only when Chief does not know the cause itself)</label>
      <p className="mt-2 text-xs text-slate-500">Chief never writes MCP configuration itself: the servers are the CLI's, and its own settings decide which of them the bot may call.</p>
    </Card>
  );
}

/** Agent CLI cards (15.14). A switched-off CLI is offered by no agent picker. */
/** 18.11: a step's tools and permissions are the agent CLI's; this only says whether Chief gives every approval up front. */
function AgentPermissions() {
  const [mode, setMode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    get<Record<string, unknown>>("/api/settings").then((s) => setMode(s["agent-permissions"] === "agent" ? "agent" : "full")).catch((e) => setError(e.message));
  }, []);
  const change = async (value: string) => {
    setMode(value);
    setError(null);
    try { await api("PUT", "/api/settings", { "agent-permissions": value }); } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="mb-3 rounded border border-slate-200 bg-slate-50 p-3" data-testid="agent-permissions">
      <label className="block min-w-0">
        <span className="label">Agent permissions<Help id="setting-agent-permissions" /></span>
        <Select data-testid="setting-agent-permissions" value={mode ?? "full"} disabled={mode === null} onChange={(e) => void change(e.target.value)}>
          <option value="full">Full autonomy — every approval given (default)</option>
          <option value="agent">The agent's own rules — anything that would ask is refused</option>
        </Select>
      </label>
      <span className="mt-1 block text-sm text-slate-600" data-testid="agent-permissions-hint">
        {mode === "agent"
          ? "Steps run with each CLI's own permission rules. Allow in the CLI what your steps need; a step that is refused fails and names the tool."
          : "Steps can do whatever the agent CLI can — edit files, run commands, use the web — with nobody asked. Its tools are set up in the CLI itself, not here."}
      </span>
      <ErrorBox error={error} testid="agent-permissions-error" />
    </div>
  );
}

/** 18.4: whether steps and Chief bot load the user's own Claude Code settings file (hooks, permissions, env). */
function ClaudeUserSettings() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    get<Record<string, unknown>>("/api/settings").then((s) => setOn(s["claude-code.user-settings"] !== false)).catch((e) => setError(e.message));
  }, []);
  const change = async (value: boolean) => {
    setOn(value);
    setError(null);
    try { await api("PUT", "/api/settings", { "claude-code.user-settings": value }); } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="mt-3" data-testid="claude-user-settings">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox data-testid="setting-claude-code-user-settings" disabled={on === null} checked={!!on} onCheckedChange={(v) => void change(!!v)} />
        Use my Claude Code user settings in steps<Help id="setting-claude-code-user-settings" />
      </label>
      <span className="mt-1 block text-sm text-slate-600">
        On: the hooks, permission rules and environment in your own <span className="mono">~/.claude/settings.json</span> apply inside every step and in Chief bot. Off: only the project's and the folder's settings, so a step runs the same on any machine.
      </span>
      <ErrorBox error={error} testid="claude-user-settings-error" />
    </div>
  );
}

/** Shape of `GET /api/keep-awake` (the web app may not import the engine). */
interface KeepAwakeState { on: boolean; holding: boolean; pid: number | null; available: boolean; reason: string | null }

/** 21.6: Keep computer awake, off by default. The server holds the assertion, so the browser and the desktop app share it. */
function KeepAwake() {
  const [state, setState] = useState<KeepAwakeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => get<KeepAwakeState>("/api/keep-awake").then(setState).catch((e) => setError(e.message));
  useEffect(() => { void load(); }, []);
  const change = async (on: boolean) => {
    setState((s) => s && { ...s, on });
    setError(null);
    try { await api("PUT", "/api/settings", { "keep-awake": on }); } catch (e: any) { setError(e.message); }
    await load();
  };
  const status = !state ? null
    : state.holding ? "Keeping this Mac awake now."
    : state.on ? `On, but not keeping this Mac awake: ${state.reason ?? "starting"}.`
    : state.available ? "Off: your Mac sleeps as its own settings say." : `Not available here: ${state.reason}.`;
  return (
    <div className="mb-4" data-testid="keep-awake">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox data-testid="setting-keep-awake" disabled={!state || (!state.available && !state.on)} checked={!!state?.on} onCheckedChange={(v) => void change(!!v)} />
        Keep computer awake
      </label>
      <span className="ml-6 mt-1 block text-sm text-slate-600" data-testid="keep-awake-hint">
        While Chief is running, your Mac does not go to sleep when idle, so schedules start on time and long runs finish. The screen can still turn off. Closing a laptop's lid still puts it to sleep: a schedule with <strong>Catch up if missed</strong> then runs once when it wakes.
      </span>
      {status && <span className={`ml-6 mt-1 block text-sm ${state?.holding ? "text-green-800" : "text-slate-500"}`} data-testid="keep-awake-status" data-holding={!!state?.holding}>{status}</span>}
      <ErrorBox error={error} testid="keep-awake-error" />
    </div>
  );
}

/** 20.9: where each CLI's own tools and permission rules are changed; Chief only shows them. */
const TOOLS_HOME: Record<string, string> = {
  "claude-code": "in Claude Code itself: /permissions, or the permissions in ~/.claude/settings.json",
};

/** 20.9: the tools and permission mode the CLI reported when a step last started on it. Read-only. */
function ReportedTools({ adapter }: { adapter: string }) {
  const [seen, setSeen] = useState<{ tools: string[]; permission_mode: string | null; run_id: number; at: string } | null | undefined>(undefined);
  useEffect(() => {
    setSeen(undefined);
    get<Record<string, any>>("/api/settings").then((s) => setSeen(s[`tools.${adapter}`] ?? null)).catch(() => setSeen(null));
  }, [adapter]);
  if (seen === undefined) return null;
  return (
    <div className="mt-3" data-testid={`reported-tools-${adapter}`}>
      <span className="label">Its tools<Help id="setting-reported-tools" /></span>
      {seen ? (
        <>
          <p className="text-sm text-slate-600" data-testid="reported-tools-when">
            As it reported when a step of <a className="text-primary underline" href={`#/runs/${seen.run_id}`}>run #{seen.run_id}</a> started{seen.permission_mode ? <>, in permission mode <span className="mono">{seen.permission_mode}</span></> : null}:
          </p>
          <div className="mt-1 flex flex-wrap gap-1" data-testid="reported-tools-list">
            {seen.tools.map((t) => <span key={t} className="mono rounded bg-slate-100 px-1.5 py-0.5 text-2xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">{t}</span>)}
          </div>
        </>
      ) : (
        <p className="text-sm text-slate-600" data-testid="reported-tools-none">
          {TOOLS_HOME[adapter] ? "Not seen yet: they are listed after a step runs on this CLI." : "This CLI does not say which tools it has when it starts; its own documentation lists them."}
        </p>
      )}
      <p className="mt-1 text-sm text-slate-600">Chief does not manage them{TOOLS_HOME[adapter] ? <>: change them {TOOLS_HOME[adapter]}</> : null}. Whether steps may use them without asking is Agent permissions, above.</p>
    </div>
  );
}

function Providers({ providers, loading, defaultAdapter, onChange }: { providers: ProviderState[] | null; loading: boolean; defaultAdapter: string; onChange: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [paths, setPaths] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!providers) return;
    setOpen((cur) => cur ?? providers.find((p) => p.found)?.name ?? providers[0]?.name ?? null);
    // Seed each path once: re-seeding on refresh would overwrite typing.
    setPaths((cur) => {
      const next = { ...cur };
      for (const p of providers) if (next[p.name] === undefined) next[p.name] = p.path ?? "";
      return next;
    });
  }, [providers]);

  const toggle = async (p: ProviderState, on: boolean) => {
    setError(null);
    try {
      if (!on && p.name === defaultAdapter) {
        setError(`${AGENT_LABEL[p.name] ?? p.name} is the default agent CLI. Choose another default below before switching it off.`);
        return;
      }
      // `.chosen` stops detection from overriding the person's choice.
      await api("PUT", "/api/settings", { [`${p.name}.enabled`]: on, [`${p.name}.chosen`]: true });
      onChange();
    } catch (e: any) { setError(e.message); }
  };

  const pathTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const typePath = (name: string, value: string) => {
    setPaths((cur) => ({ ...cur, [name]: value }));
    clearTimeout(pathTimers.current[name]);
    pathTimers.current[name] = setTimeout(() => void savePath(name, value), 400);
  };
  const savePath = async (name: string, typed = paths[name] ?? "") => {
    const value = typed.trim();
    setError(null);
    try {
      await api("PUT", "/api/settings", { [`${name}.path`]: value || null });
      onChange();
    } catch (e: any) { setError(e.message); }
  };

  const checkAgain = async () => {
    setChecking(true);
    setError(null);
    try { onChange(); } finally { setChecking(false); }
  };

  const chosen = providers?.find((p) => p.name === open) ?? null;
  return (
    <Card className="mb-5" data-testid="providers">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Agent CLIs</h2>
        <AsyncButton data-testid="providers-check" variant="outline" busy={checking || loading} onClick={checkAgain}>Check again</AsyncButton>
      </div>
      <p className="mb-3 text-sm text-slate-600">Chief looks for each of these on your machine and fills in its path. Switch on the ones you want to use; a switched-off CLI is not offered in the designer or as a default.</p>
      <ErrorBox error={error} testid="providers-error" />
      <AgentPermissions />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="provider-cards">
        {(providers ?? []).map((p) => (
          <div key={p.name} data-testid={`provider-${p.name}`} data-found={p.found} data-enabled={p.enabled}
            className={`flex cursor-pointer items-center justify-between gap-3 rounded border px-3 py-2 ${open === p.name ? "border-primary ring-1 ring-ring" : "border-slate-200 hover:bg-slate-50"}`}
            onClick={() => setOpen(p.name)}>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{AGENT_LABEL[p.name] ?? p.name}</div>
              <div data-testid={`provider-status-${p.name}`} className={`truncate text-sm ${p.found ? "text-green-800" : "text-red-700"}`}>
                {p.found ? `CLI detected${p.version ? ` · ${p.version}` : ""}` : "CLI not detected"}
              </div>
            </div>
            <Button variant="ghost" type="button" role="switch" aria-checked={p.enabled} aria-label={`Use ${AGENT_LABEL[p.name] ?? p.name}`} data-testid={`provider-switch-${p.name}`} disabled={!p.found} title={p.found ? (p.enabled ? "Stop offering this CLI" : "Offer this CLI again") : "Not found: set its path below, or install it"} onClick={(e) => { e.stopPropagation(); void toggle(p, !p.enabled); }}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${p.enabled ? "bg-primary" : "bg-slate-300"}`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-all ${p.enabled ? "left-[1.375rem]" : "left-0.5"}`} />
            </Button>
          </div>
        ))}
      </div>
      {loading && <p className="mt-3 text-sm text-slate-500">Looking for the CLIs…</p>}
      {chosen && (
        <div className="mt-4" data-testid="provider-settings">
          <h3 className="mb-2 text-sm font-semibold">{AGENT_LABEL[chosen.name] ?? chosen.name} settings</h3>
          <div className="rounded border border-slate-200 bg-slate-50 p-3">
            <label className="block min-w-0">
              <span className="label">{AGENT_LABEL[chosen.name] ?? chosen.name} path<Help id={`setting-path-${chosen.name}`} /></span>
              <Input className="mono" data-testid={`setting-${chosen.name}-path`}  value={paths[chosen.name] ?? ""}
                placeholder={chosen.found ? undefined : "Not found — the path to the program, if you have it"}
                onChange={(e) => typePath(chosen.name, e.target.value)}
                onBlur={(e) => void savePath(chosen.name, e.target.value)} />
              <span className="mt-1 block text-sm text-slate-600" data-testid={`provider-path-hint-${chosen.name}`}>
                {chosen.found
                  ? "Found on your machine; Chief uses this path. Change it only if it is the wrong program."
                  : "Chief could not find this CLI. Install it (a one-time command in its own documentation), or paste the path to the program here."}
              </span>
            </label>
            {chosen.found && chosen.version && <p className="mt-2 text-sm text-slate-600">Version {chosen.version}{chosen.ok ? "" : ` · ${chosen.note ?? "needs a newer version"}`}</p>}
            {chosen.name === "claude-code" && <ClaudeUserSettings />}
            {chosen.found && <ReportedTools adapter={chosen.name} />}
            {!chosen.found && <p className="mt-2 text-sm text-slate-600">Until it is found the switch stays off, so no step can ask for it.</p>}
          </div>
        </div>
      )}
    </Card>
  );
}

/**
 * 21.3: the person's own notification command, under the same Notify me switch. It saves with the other fields; the
 * approval of a widened command is its own explicit click, and Test notification sends a `test` event and says what
 * happened.
 */
function NotifyCommand({ f, setValue }: { f: Record<string, any>; setValue: (k: string, v: unknown) => void }) {
  const [state, setState] = useState<{ widened: boolean; approved: boolean; folder: string } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => get("/api/notify").then(setState).catch(() => {});
  useEffect(() => {
    void load();
    const on = () => { setResult(null); void load(); };
    window.addEventListener("chief:notify-settings", on);
    return () => window.removeEventListener("chief:notify-settings", on);
  }, []);
  const command = String(f.notifyCommand ?? "");
  const test = async () => {
    setResult(null);
    try {
      const r = await api("POST", "/api/notify/test");
      setResult(r.ok ? { ok: true, text: `Delivered: the command exited 0.${r.output ? ` It printed: ${r.output}` : ""}` } : { ok: false, text: `Not delivered: ${r.error}` });
    } catch (e: any) { setResult({ ok: false, text: e.message }); }
  };
  const approve = async () => { setState(await api("POST", "/api/notify/approve")); setResult(null); };
  return (
    <div className="mb-4 ml-6" data-testid="notify-command">
      <Field label="Also run a command (optional)" help="setting-notify-command" hint={`It gets each event as JSON on stdin, in the check sandbox, in ${state?.folder ?? "a folder of its own"}. Name a script by its full path.`}>
        <Input className="mono" data-testid="setting-notify-command" placeholder="sh ~/bin/notify-slack.sh" value={command} onChange={(e) => setValue("notifyCommand", e.target.value)} />
      </Field>
      {command.trim() && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><Checkbox data-testid="setting-notify-network" checked={!!f.notifyNetwork} onCheckedChange={(v) => setValue("notifyNetwork", !!v)} /> The command may use the network</label>
          <Field label="Environment variables it may read" hint="Names only, separated by commas: their values stay in your environment">
            <Input className="mono" data-testid="setting-notify-env" placeholder="SLACK_WEBHOOK_URL" value={String(f.notifyEnv ?? "")} onChange={(e) => setValue("notifyEnv", e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm"><Checkbox data-testid="setting-notify-summary" checked={!!f.notifySummary} onCheckedChange={(v) => setValue("notifySummary", !!v)} /> Include the gate's question or the run's error (it goes wherever the command sends it)</label>
          {state?.widened && !state.approved && (
            <div className="flex flex-wrap items-center gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="notify-unapproved">
              <span>It asks for more than the default sandbox, so it does not run until you approve it. Read the command and any script it runs first.</span>
              <AsyncButton data-testid="notify-approve" variant="outline" onClick={approve}>Approve this command</AsyncButton>
            </div>
          )}
          {state?.widened && state.approved && <div className="text-xs text-green-800" data-testid="notify-approved">Approved as it is now: changing the command, a file it runs or these settings asks again.</div>}
          <div className="flex flex-wrap items-center gap-2">
            <AsyncButton data-testid="notify-test" variant="outline" onClick={test}>Test notification</AsyncButton>
            {result && <span data-testid="notify-test-result" className={`text-sm ${result.ok ? "text-green-800" : "text-destructive"}`}>{result.text}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
