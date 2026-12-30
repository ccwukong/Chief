/**
 * Settings › MCP servers per agent CLI. chief holds no MCP configuration of its own (AGENTS.md): changes go through
 * the CLI's own `mcp` command, or a paste-in snippet where the CLI has none.
 */
import { useEffect, useMemo, useState } from "react";
import { api, get } from "../api";
import { usePolling } from "../polling";
import { AsyncButton, ErrorBox, PanelResizeHandle, useRightPanelResize } from "../ui";
import { Select } from "../components/ui/select";
import { MCP_GUIDE } from "../mcp-guide";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Card } from "../components/ui/card";

interface Row { name: string; adapter: string; folder: string; source: string; config: any }
interface Provider { name: string; enabled: boolean; found: boolean }
const LABEL: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", antigravity: "Antigravity", opencode: "OpenCode" };

const usable = (status: unknown) => status === "connected" || status === "configured";
// `needs-auth` is this connection's authentication with its service, not an account sign-in.
const statusText = (s: string) => s === "needs-auth" ? "needs authentication" : s === "failed" ? "could not connect" : s;

function Snippet({ text, testid, onUse, useLabel = "Use this" }: { text: string; testid: string; onUse?: () => void; useLabel?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-1">
      <pre className="mono overflow-x-auto rounded border border-slate-200 bg-slate-50 px-2 py-1.5 pr-2 text-sm leading-relaxed text-slate-800" data-testid={testid}>{text}</pre>
      <div className="mt-1 flex gap-1.5">
        {onUse && <Button variant="outline" className="px-1.5 py-0.5 text-sm" type="button" data-testid={`${testid}-use`}  onClick={onUse}>{useLabel}</Button>}
        <Button variant="outline" className="border border-slate-300" type="button" data-testid={`${testid}-copy`} title="Copy this line, then run it in a terminal" onClick={() => { navigator.clipboard?.writeText(text).then(() => { setCopied(true); }, () => {}); }}>{copied ? "Copied" : "Copy"}</Button>
      </div>
    </div>
  );
}

function Output({ run }: { run: { status: string; lines: string[]; exitCode: number | null } | null }) {
  if (!run) return null;
  const last = run.lines[run.lines.length - 1] ?? "";
  return (
    <div className="mt-1.5" data-testid="mcp-output" data-status={run.status}>
      <pre className="mono max-h-56 overflow-auto rounded border border-slate-300 bg-slate-900 px-2 py-1.5 text-sm leading-relaxed text-slate-100">
        {run.lines.length ? run.lines.join("\n") : run.status === "running" ? "running…" : "(it printed nothing)"}
      </pre>
      <div className="mt-1 flex items-center gap-2 text-sm">
        {run.status === "running" && <span className="text-slate-500">running…</span>}
        {run.status === "done" && <span className="text-green-800" data-testid="mcp-output-ok">finished, exit {run.exitCode}</span>}
        {run.status === "failed" && <span className="text-red-800" data-testid="mcp-output-failed">failed{run.exitCode != null ? `, exit ${run.exitCode}` : ""} — the last line says why</span>}
        {run.status === "cancelled" && <span className="text-slate-500">cancelled</span>}
        {last && run.status === "failed" && <span className="truncate text-slate-500">{last}</span>}
      </div>
    </div>
  );
}

/** The CLI's own command, editable, with its output underneath. */
function CommandBox({ agent, onDone }: { agent: string; onDone: () => Promise<void> | void }) {
  const [text, setText] = useState("");
  const [run, setRun] = useState<{ id: string; status: string; lines: string[]; exitCode: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    get(`/api/mcp/command/template?adapter=${encodeURIComponent(agent)}`).then((r) => setText((cur) => cur || String(r.template))).catch(() => {});
  }, [agent]);
  usePolling(() => {
    if (!run || run.status !== "running") return;
    get(`/api/mcp/command/${run.id}`).then(async (r) => {
      setRun(r);
      if (r.status !== "running" && r.status === "done") await onDone();
    }).catch((e) => setError(e.message));
  }, run?.status === "running" ? 700 : null, [run?.id, run?.status]);

  const start = async () => {
    setError(null);
    try { setRun(await api("POST", "/api/mcp/command", { adapter: agent, command: text })); }
    catch (e: any) { setError(e.message); }
  };
  const stop = async () => { if (run) { try { setRun(await api("DELETE", `/api/mcp/command/${run.id}`)); } catch (e: any) { setError(e.message); } } };
  const running = run?.status === "running";

  return (
    <div className="mt-2 rounded border border-border bg-accent/40 px-2.5 py-2" data-testid={`settings-mcp-command-${agent}`}>
      <div className="mb-1 text-sm">
        <span className="font-semibold text-slate-800">Run a command</span>
        <span className="text-slate-500"> — this CLI's own <code className="mono">mcp</code> command, in the folder it belongs to</span>
      </div>
      <Textarea data-testid={`mcp-command-line-${agent}`} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} rows={2}
        aria-label={`The ${LABEL[agent] ?? agent} command to run`}
        className="mono input h-auto w-full resize-y py-1.5 text-sm" />
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <AsyncButton data-testid={`mcp-command-run-${agent}`} variant="default" className="text-sm" busy={false} disabled={!text.trim() || running} onClick={start}>
          {running ? "Running…" : "Run"}
        </AsyncButton>
        {running && <Button variant="outline" className="text-sm" type="button" data-testid={`mcp-command-cancel-${agent}`}  onClick={stop}>Cancel</Button>}
        <span className="text-sm text-slate-500">Quotes group a value; nothing else is interpreted — no shell, no variables, no pipes.</span>
      </div>
      <ErrorBox error={error} testid={`mcp-command-error-${agent}`} />
      <Output run={run} />
    </div>
  );
}

/**
 * Authenticates one MCP connection via the CLI's login command: the CLI prints an auth URL, and the URL the browser
 * lands on is posted back to the waiting CLI. The redirect is not stored.
 */
function McpAuth({ agent, name, action, onDone }: { agent: string; name: string; action: "login" | "logout"; onDone: () => Promise<void> | void }) {
  const [flow, setFlow] = useState<{ id: string; status: string; url: string | null; mode: string; error: string | null; command?: string } | null>(null);
  const [redirect, setRedirect] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  usePolling(() => {
    if (!flow || flow.status === "done" || flow.status === "failed" || flow.status === "cancelled") return;
    get(`/api/mcp/auth/${flow.id}`).then((f) => { setFlow(f); if (f.status === "done") void onDone(); }).catch((e) => setError(e.message));
  }, flow && !["done", "failed", "cancelled"].includes(flow.status) ? 1200 : null, [flow?.id, flow?.status]);

  const start = async () => {
    setError(null); setBusy(true);
    try { setFlow(await api("POST", "/api/mcp/auth", { adapter: agent, action, name })); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const answer = async () => {
    if (!flow) return;
    setBusy(true); setError(null);
    try { setFlow(await api("POST", `/api/mcp/auth/${flow.id}`, { redirect })); setRedirect(""); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const stop = async () => {
    if (!flow) return;
    try { setFlow(await api("DELETE", `/api/mcp/auth/${flow.id}`)); } catch (e: any) { setError(e.message); }
  };

  const open = !!flow && !["done", "failed", "cancelled"].includes(flow.status);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1.5" data-testid={`mcp-auth-${agent}-${name}`}>
      {!flow && <Button variant="link" className="h-auto px-0 underline" type="button" disabled={busy} data-testid={`mcp-auth-start-${agent}-${name}`} onClick={start}>{action === "login" ? "Authenticate" : "Sign out"}</Button>}
      {open && <span className="text-sm text-slate-500" data-testid={`mcp-auth-waiting-${agent}-${name}`}>{flow!.mode === "url" ? "waiting for the browser" : "a browser window should have opened"}…</span>}
      {open && flow!.command && <code className="mono mt-0.5 block w-full break-all text-sm text-slate-500" data-testid={`mcp-auth-cmd-${agent}-${name}`}>{flow!.command}</code>}
      {open && <Button variant="link" className="h-auto px-0 underline" type="button" data-testid={`mcp-auth-cancel-${agent}-${name}`} onClick={stop}>Cancel</Button>}
      {flow && ["done", "failed", "cancelled"].includes(flow.status) && (
        <span data-testid={`mcp-auth-result-${agent}-${name}`} data-status={flow.status}
          className={`text-sm ${flow.status === "done" ? "text-green-800" : flow.status === "cancelled" ? "text-slate-500" : "text-red-800"}`}>
          {flow.status === "done" ? (action === "login" ? "authenticated" : "signed out") : flow.status === "cancelled" ? "cancelled" : `failed: ${flow.error ?? "the CLI gave no reason"}`}
        </span>
      )}
      {flow?.url && open && (
        <span className="mt-1 block w-full">
          <a href={flow.url} target="_blank" rel="noreferrer" data-testid={`mcp-auth-link-${agent}-${name}`} className="break-all text-sm text-primary underline">{flow.url}</a>
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <Input className="mt-0 w-72 text-sm" data-testid={`mcp-auth-redirect-${agent}-${name}`}  value={redirect} placeholder="paste the URL the browser landed on" onChange={(e) => setRedirect(e.target.value)} />
            <Button variant="outline" className="text-sm" type="button" disabled={busy || !redirect.trim()} data-testid={`mcp-auth-answer-${agent}-${name}`}  onClick={answer}>Finish</Button>
          </span>
          <span className="mt-1 block text-sm text-slate-500">The code in that URL goes straight to {LABEL[agent] ?? agent}; Chief does not keep it.</span>
        </span>
      )}
      <ErrorBox error={error} testid={`mcp-auth-error-${agent}-${name}`} />
    </span>
  );
}

export function McpServers({ providers, writable, authable, logoutable, onRefreshed }: { providers: Provider[]; writable: string[]; authable: string[]; logoutable: string[]; onRefreshed?: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => get("/api/mcp").then((r) => { setRows(r); setError(null); }).catch((e) => setError(e.message));
  useEffect(() => { void load(); }, []);

  const refresh = async () => {
    setError(null); setNote("Asking the agent CLIs for their MCP servers…");
    try {
      const r = (await api("POST", "/api/mcp/refresh")).result;
      setNote(Object.entries(r).map(([a, v]: any) => `${a}: ${v.error ? `skipped (${v.error})` : `${v.count} servers`}`).join(" · "));
      await load();
      onRefreshed?.();
    } catch (e: any) { setNote(null); setError(e.message); }
  };

  const byAgent = useMemo(() => {
    const out: Record<string, Row[]> = {};
    for (const r of rows ?? []) (out[r.adapter] ??= []).push(r);
    for (const list of Object.values(out)) list.sort((a, b) => Number(usable(b.config?.status)) - Number(usable(a.config?.status)) || a.name.localeCompare(b.name));
    return out;
  }, [rows]);
  const folder = rows?.find((r) => r.folder)?.folder ?? "";
  const found = useMemo(() => Object.fromEntries(providers.map((p) => [p.name, p])), [providers]);
  const order = ["claude-code", "codex", "grok-build", "antigravity", "opencode"];

  return (
    <Card asChild className="mt-5 mb-5"><section data-testid="settings-mcp">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">MCP servers</h2>
        <span className="text-sm text-slate-500">Chief reads these; adding one runs the CLI's own command</span>
        <AsyncButton data-testid="btn-discover" variant="outline" className="ml-auto" onClick={refresh}>Refresh MCP servers</AsyncButton>
      </div>
      <ErrorBox error={error} testid="settings-mcp-error" />
      {note && <div data-testid="settings-note" className="mb-2 rounded border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">{note}</div>}
      {rows !== null && (
        <p className="mb-2 text-sm text-slate-500">
          The servers depend on the folder the agent runs in, and these are the ones for
          {folder ? <> <span className="mono break-all" data-testid="settings-mcp-folder">{folder}</span></> : " this workspace"}.
          A workflow that runs elsewhere may see a different list.
        </p>
      )}

      <McpPresets order={order} found={found} writable={writable} onAdded={load} />

      {rows === null && <div className="text-sm text-slate-500">Reading the agent CLIs…</div>}
      {rows?.length === 0 && <div className="mb-2 text-sm text-slate-600" data-testid="settings-mcp-empty">No agent CLI reports an MCP server here yet. The command below adds one.</div>}

      <div className="space-y-3">
        {order.map((agent) => {
          const list = byAgent[agent] ?? [];
          const p = found[agent];
          const why = p && !p.found ? "not installed" : p && !p.enabled ? "switched off" : null;
          const guide = MCP_GUIDE[agent];
          const on = list.filter((r) => usable(r.config?.status)).length;
          // Connectors belong to the account, not the CLI: no command reaches them.
          const connectors = list.filter((r) => r.config?.scope === "connector").length;
          return (
            <div key={agent} data-testid={`settings-mcp-agent-${agent}`} data-count={list.length} data-why={why ?? undefined} data-connectors={connectors}
              className="rounded border border-slate-200 px-3 py-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold text-slate-800" data-testid={`settings-mcp-name-${agent}`}>{LABEL[agent] ?? agent}</span>
                <span className="text-sm text-slate-500" data-testid={`settings-mcp-count-${agent}`}>
                  {why ?? (list.length ? `${on} of ${list.length} usable` : "no servers")}
                </span>
              </div>
              {connectors > 0 && (
                <p className="mt-1 text-sm text-slate-500" data-testid={`settings-mcp-connectors-${agent}`}>
                  {connectors === list.length ? "These" : `${connectors} of these`} are MCP connections your {LABEL[agent] ?? agent} account provides, not servers in the CLI's own configuration.
                  {" "}Each one is authenticated separately, with the service it belongs to — {LABEL[agent] ?? agent} cannot do that for one of them.{" "}
                  {agent === "claude-code" ? (
                    <a data-testid={`settings-mcp-connectors-link-${agent}`} href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer"
                      className="font-medium text-primary underline hover:no-underline"
                      title="Open the connector settings in a new tab: each connection is authenticated there">
                      Authenticate them at claude.ai
                    </a>
                  ) : (
                    <span>Authenticate them in {LABEL[agent] ?? agent} itself.</span>
                  )}
                </p>
              )}

              {list.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {list.map((r) => {
                    const status = String(r.config?.status ?? "unknown");
                    const target = r.config?.target ? String(r.config.target) : "";
                    return (
                      <li key={r.name} data-testid={`settings-mcp-server-${agent}-${r.name}`} data-status={status} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${usable(status) ? "bg-green-600" : "bg-slate-400"}`} />
                        <span className="font-medium text-slate-800">{r.name}</span>
                        {/* Never show headers or env values: they may hold tokens. */}
                        {target && <span className="mono truncate text-slate-500" title={target}>{target}</span>}
                        <span className="ml-auto shrink-0 text-slate-500">{statusText(status)}</span>
                        {r.config?.scope === "connector"
                          ? null
                          : status === "connected"
                            ? (logoutable.includes(agent) ? <McpAuth agent={agent} name={r.name} action="logout" onDone={load} /> : null)
                            : status === "disabled"
                              ? null
                              : (authable.includes(agent) ? <McpAuth agent={agent} name={r.name} action="login" onDone={load} /> : null)}
                      </li>
                    );
                  })}
                </ul>
              )}

              {writable.includes(agent) && <CommandBox agent={agent} onDone={load} />}
              {guide && (
                <details data-testid={`settings-mcp-how-${agent}`} className="mt-2">
                  <summary className="cursor-pointer text-sm font-medium text-primary hover:underline" data-testid={`settings-mcp-how-summary-${agent}`}>
                    {guide.add.length ? `Other ways to add one to ${LABEL[agent] ?? agent}` : `Where ${LABEL[agent] ?? agent} reads its servers`}
                  </summary>
                  <div className="mt-1.5 space-y-1.5 text-sm text-slate-600">
                    <p data-testid={`settings-mcp-where-${agent}`}>{guide.where}</p>
                    {guide.add.map((line, i) => <Snippet key={i} text={line} testid={`settings-mcp-add-${agent}-${i}`} />)}
                    {guide.snippet && <Snippet text={guide.snippet} testid={`settings-mcp-add-${agent}-snippet`} />}
                    {guide.note && <p className="text-slate-500" data-testid={`settings-mcp-note-${agent}`}>{guide.note}</p>}
                    {guide.remove && <p className="text-slate-500">Remove one with <code className="mono rounded bg-slate-100 px-1 py-0.5">{guide.remove}</code>.</p>}
                    <p className="text-slate-500">Then press <b>Refresh</b> above, and the list here follows.</p>
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </section></Card>
  );
}

interface PresetValue { name: string; label: string; kind: "env" | "header"; secret: boolean; help?: string }
interface PresetView { id: string; name: string; description: string; homepage?: string; requires?: string; values: PresetValue[]; runnable: boolean; command?: string; snippet?: string }

/**
 * 21.4: recommended servers, from the templates repository. Picking one opens the right side-panel: its values in masked
 * fields, the exact command (the same plan Add runs, secrets as dots), and Add — or, for a CLI with no `mcp add`, the
 * snippet for its own configuration file. Chief runs only the CLI's own command and stores none of the values.
 */
function McpPresets({ order, found, writable, onAdded }: { order: string[]; found: Record<string, Provider>; writable: string[]; onAdded: () => Promise<void> | void }) {
  const installed = order.filter((a) => found[a]?.found !== false);
  const [presets, setPresets] = useState<PresetView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Read from the templates repository when asked for, not on every visit to Settings.
  const [shown, setShown] = useState(false);
  const show = () => { setShown(true); setError(null); get("/api/mcp/presets").then((r) => setPresets(r.presets)).catch((e) => setError(e.message)); };
  return (
    <div className="mb-3" data-testid="mcp-presets">
      <div className="mb-1 flex items-center gap-2">
        <span className="text-sm font-semibold text-slate-700">Recommended servers</span>
        {!shown && <Button variant="link" size="sm" className="h-auto px-0" type="button" data-testid="mcp-presets-show" onClick={show}>Show them</Button>}
      </div>
      {error && <p className="text-sm text-slate-500" data-testid="mcp-presets-error">The list of recommended servers could not be read: {error}</p>}
      {shown && !presets && !error && <p className="text-sm text-slate-500" data-testid="mcp-presets-loading">Reading the list…</p>}
      {presets && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {presets.map((p) => (
            <li key={p.id} data-testid={`mcp-preset-${p.id}`} className="flex items-start gap-2 rounded border border-slate-200 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-800">{p.name}</div>
                <div className="text-xs text-slate-500">{p.description}{p.requires ? ` Needs ${p.requires}.` : ""}</div>
              </div>
              <Button variant="outline" size="sm" data-testid={`mcp-preset-open-${p.id}`} onClick={() => setOpen(p.id)}>Add…</Button>
            </li>
          ))}
        </ul>
      )}
      {open && presets && <McpPresetPanel preset={presets.find((p) => p.id === open)!} agents={installed.length ? installed : order} writable={writable} onClose={() => setOpen(null)} onAdded={onAdded} />}
    </div>
  );
}

function McpPresetPanel({ preset, agents, writable, onClose, onAdded }: { preset: PresetView; agents: string[]; writable: string[]; onClose: () => void; onAdded: () => Promise<void> | void }) {
  const resize = useRightPanelResize({ draftKey: "ui:mcp-preset-panel-width", defaultWidth: 480, minWidth: 360 });
  const [agent, setAgent] = useState(agents.find((a) => writable.includes(a)) ?? agents[0] ?? "claude-code");
  const [name, setName] = useState(preset.id);
  // The values live only here, in memory: never in a draft, the database or the log.
  const [values, setValues] = useState<Record<string, string>>({});
  const [view, setView] = useState<PresetView | null>(null);
  const [preview, setPreview] = useState<{ command?: string; error?: string } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; command: string; output: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runnable = writable.includes(agent);
  useEffect(() => { get(`/api/mcp/presets?adapter=${encodeURIComponent(agent)}`).then((r) => setView(r.presets.find((p: PresetView) => p.id === preset.id) ?? null)).catch((e) => setError(e.message)); setResult(null); }, [agent, preset.id]);
  useEffect(() => {
    if (!runnable) return setPreview(null);
    const t = setTimeout(() => {
      api("POST", `/api/mcp/presets/${preset.id}/apply`, { adapter: agent, name, values, dryRun: true })
        .then((r) => setPreview({ command: r.command })).catch((e) => setPreview({ error: e.message }));
    }, 250);
    return () => clearTimeout(t);
  }, [agent, name, values, runnable, preset.id]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const missing = preset.values.filter((v) => !values[v.name]?.trim());
  const add = async () => {
    setError(null);
    try {
      const r = await api("POST", `/api/mcp/presets/${preset.id}/apply`, { adapter: agent, name, values });
      setResult({ ok: !!r.ok, command: r.command, output: [r.stdout, r.stderr].filter(Boolean).join("\n") });
      setValues({});
      await onAdded();
    } catch (e: any) { setError(e.message); }
  };
  return (
    <>
      <div data-testid="mcp-preset-backdrop" className="fixed inset-0 z-40 bg-black/20" onClick={onClose} />
      <aside data-testid="mcp-preset-panel" role="dialog" aria-modal="true" aria-label={`Add ${preset.name}`}
        className="slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl" style={{ width: resize.width }}>
        <PanelResizeHandle testid="mcp-preset-panel-resize" label="Resize the MCP server panel" resize={resize} />
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-base font-semibold">Add {preset.name}</h2>
          <Button variant="ghost" size="icon-sm" className="ml-auto text-slate-500" type="button" data-testid="mcp-preset-close" aria-label="Close" title="Close (Escape)" onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          <p className="text-slate-600">{preset.description}{preset.homepage && <> <a className="text-primary underline hover:no-underline" href={preset.homepage} target="_blank" rel="noreferrer">More about it</a>.</>}</p>
          {preset.requires && <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-900" data-testid="mcp-preset-requires">Needs {preset.requires} on this Mac.</p>}
          <label className="block"><span className="label">Agent CLI</span>
            <Select data-testid="mcp-preset-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
              {agents.map((a) => <option key={a} value={a}>{LABEL[a] ?? a}</option>)}
            </Select>
          </label>
          {runnable ? (
            <>
              <label className="block"><span className="label">Server name</span>
                <Input className="mono" data-testid="mcp-preset-name" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              {agent === "claude-code" && <p className="text-xs text-slate-500" data-testid="mcp-preset-scope">It is added for your account on this Mac, so every workflow can use it, whatever folder it runs in.</p>}
              {preset.values.map((v) => (
                <label key={v.name} className="block"><span className="label">{v.label}</span>
                  <Input className="mono" data-testid={`mcp-preset-value-${v.name}`} type={v.secret ? "password" : "text"} autoComplete="off" spellCheck={false}
                    value={values[v.name] ?? ""} onChange={(e) => setValues((cur) => ({ ...cur, [v.name]: e.target.value }))} />
                  <span className="mt-1 block text-xs text-slate-500">{v.help ? `${v.help} ` : ""}{v.secret ? "Passed to the CLI's command only: Chief does not keep it." : ""}</span>
                </label>
              ))}
              <div>
                <div className="label">The command that will run</div>
                {preview?.command && <pre className="mono whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-xs" data-testid="mcp-preset-preview">{preview.command}</pre>}
                {preview?.error && <div className="text-xs text-destructive" data-testid="mcp-preset-preview-error">{preview.error}</div>}
              </div>
              {result && (
                <div data-testid="mcp-preset-result" data-ok={result.ok} className={`rounded border px-2 py-1.5 text-xs ${result.ok ? "border-green-300 bg-green-50 text-green-900" : "border-red-300 bg-red-50 text-red-900"}`}>
                  <div className="font-semibold">{result.ok ? "Added. It is in the list below once the CLI reports it." : "The CLI refused it."}</div>
                  {result.output && <pre className="mono mt-1 whitespace-pre-wrap break-all">{result.output}</pre>}
                </div>
              )}
            </>
          ) : (
            <div data-testid="mcp-preset-snippet-block">
              <p className="mb-1 text-slate-600">{LABEL[agent] ?? agent} has no command Chief can run for this. Paste this into its own configuration ({MCP_GUIDE[agent]?.where ?? "see its documentation"}), with your own values where it says so:</p>
              <pre className="mono whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-xs" data-testid="mcp-preset-snippet">{view?.snippet ?? "…"}</pre>
            </div>
          )}
          <ErrorBox error={error} testid="mcp-preset-error" />
        </div>
        {runnable && (
          <div className="flex shrink-0 items-center gap-2 border-t border-slate-200 px-4 py-2.5">
            <AsyncButton data-testid="mcp-preset-add" variant="default" disabled={missing.length > 0 || !name.trim() || !!preview?.error} onClick={add}>Add</AsyncButton>
            {missing.length > 0 && <span className="text-xs text-slate-500">Still needed: {missing.map((v) => v.label).join(", ")}</span>}
          </div>
        )}
      </aside>
    </>
  );
}
