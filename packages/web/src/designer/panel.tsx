import { useEffect, useState, type ReactNode } from "react";
import { agentName, api, get, usd } from "../api";
import { SHOW_COST } from "../features";
import { AsyncButton, Field, Help, JsonField, TrashButton, useDraft } from "../ui";
import type { NodeDef } from "./model";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { Checkbox } from "../components/ui/checkbox";

/** Where each agent CLI configures its MCP servers (15.12). */
const ADD_SERVERS: Record<string, string> = {
  "claude-code": "claude mcp",
  codex: "the [mcp_servers.*] tables in ~/.codex/config.toml",
  "grok-build": "the [mcp_servers.*] tables in ~/.grok/config.toml (grok mcp)",
  antigravity: "~/.gemini/config/mcp_config.json",
  opencode: "its own configuration (opencode debug config shows what it resolved)",
};
export const addServersHint = (adapter: string) => ADD_SERVERS[adapter] ?? "the CLI's own configuration";

type Change = (patch: Record<string, any>) => void;

/** `id` keys the draft that keeps the author's own text. */
interface RefineSpec { kind: "agent" | "gate"; adapter: string; model?: string; id: string }

function Txt({ label, value, onChange, testid, area, hint, placeholder, help, refine }: { label: string; value: any; onChange: (v: string) => void; testid: string; area?: number; hint?: string; placeholder?: string; help?: string; refine?: RefineSpec }) {
  return (
    <>
      <Field label={label} hint={refine ? undefined : hint} help={help}>
        {area
          ? <Textarea data-testid={testid} rows={area} className="mono text-xs" placeholder={placeholder} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
          : <Input data-testid={testid}  placeholder={placeholder} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />}
      </Field>
      {refine && <Refine key={refine.id} spec={refine} testid={testid} value={value ?? ""} onChange={onChange} hint={hint} />}
    </>
  );
}

/** The rewrite replaces the prompt at once; the original is kept as a draft until reverted or kept. */
function Refine({ spec, testid, value, onChange, hint }: { spec: RefineSpec; testid: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const [mine, setMine, clearMine] = useDraft<{ text: string; refined: string; cost: number } | null>(`refine:${spec.id}:${testid}`, null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    try {
      const r = await api("POST", "/api/prompts/refine", { text: value, kind: spec.kind, adapter: spec.adapter, model: spec.model });
      setMine({ text: mine && mine.refined === value ? mine.text : value, refined: r.text, cost: r.cost_usd });
      onChange(r.text);
    } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="-mt-2 mb-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <AsyncButton data-testid={`${testid}-refine`} variant="outline" size="sm" disabled={!value.trim()} onClick={run}
          title={value.trim() ? `Ask ${spec.adapter} to rewrite this text so that it is clear and complete. You can go back to your own text.` : "Type what the step should do first"}>
          <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5 shrink-0">
            <path d="M8 1.5l1.4 3.9 3.9 1.4-3.9 1.4L8 12.1 6.6 8.2 2.7 6.8l3.9-1.4z" fill="currentColor" />
            <path d="M12.6 10.4l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="currentColor" />
          </svg>
          Refine with {spec.adapter}
        </AsyncButton>
        {mine && (
          <span data-testid={`${testid}-refined`} className="flex flex-wrap items-center gap-2 text-slate-600">
            <span>Rewritten by {spec.adapter}{SHOW_COST ? ` (${usd(mine.cost)})` : ""}.</span>
            <Button variant="outline" size="sm" type="button" data-testid={`${testid}-refine-undo`}  onClick={() => { onChange(mine.text); clearMine(); }}>Back to my text</Button>
            <Button variant="link" className="h-auto px-0 underline" type="button" data-testid={`${testid}-refine-keep`} onClick={clearMine}>Keep it</Button>
          </span>
        )}
      </div>
      {error && <div data-testid={`${testid}-refine-error`} className="mt-1 text-red-700">{error}</div>}
      {hint && <div className="mt-1 text-slate-500">{hint}</div>}
    </div>
  );
}

const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

/**
 * A person sees the extra settings closed (23.2). Playwright leaves them open: the cases that already
 * edit a model or a server find the field. Set `sessionStorage['chief-step-fold']='closed'` to see the
 * person's view under Playwright (E23.2-1).
 */
function moreStartsOpen(): boolean {
  try { if (sessionStorage.getItem("chief-step-fold") === "closed") return false; } catch { /* storage off */ }
  return typeof navigator !== "undefined" && navigator.webdriver;
}

function Fold({ title, testid, children }: { title: string; testid: string; children: ReactNode }) {
  const [open, setOpen] = useState(moreStartsOpen);
  return (
    <div data-testid={testid} data-open={open ? "true" : "false"} className="mb-3 border-t border-slate-200 pt-2">
      <Button variant="ghost" type="button" data-testid={`${testid}-toggle`} aria-expanded={open}
        className="h-8 w-full justify-between px-1 text-xs font-semibold text-slate-700" onClick={() => setOpen((v) => !v)}>
        <span>{title}</span>
        <svg viewBox="0 0 12 12" aria-hidden="true" className={`h-3 w-3 shrink-0 ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 2l4 4-4 4" /></svg>
      </Button>
      {open && <div className="pt-2">{children}</div>}
    </div>
  );
}

function WhenField({ node, change, testid }: { node: any; change: Change; testid: string }) {
  return (
    <Txt label="Only run when (optional)" help="when" testid={testid} value={node.when} onChange={(v) => change({ when: v })} placeholder="{{nodes.plan.output.deploy}}"
      hint="Leave empty to always run. With a value, the step is skipped unless that value is true, and the steps after it go on." />
  );
}

function Irreversible({ node, change, p }: { node: any; change: Change; p: string }) {
  return (
    <div className="mb-3 text-sm">
      <label className="flex items-center gap-2"><Checkbox data-testid={`${p}irreversible`} checked={!!node.irreversible} onCheckedChange={(v) => change({ irreversible: v || undefined, confirm: undefined })} /> Performs something that cannot be undone<Help id="irreversible" /></label>
      {node.irreversible && <label className="ml-6 mt-1 flex items-center gap-2"><Checkbox data-testid={`${p}confirm`} checked={node.confirm !== false} onCheckedChange={(v) => change({ confirm: v ? undefined : false })} /> Ask me before it runs</label>}
      {/* 20.3: run only within these days and hours; outside them the run waits. */}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label><span className="label">Only on these days<Help id="window" /></span><Input className="mono" data-testid={`${p}window-days`} placeholder="mon-fri" value={node.window?.days ?? ""}
          onChange={(e) => { const w = { ...(node.window ?? {}), days: e.target.value || undefined }; change({ window: w.days || w.hours ? w : undefined }); }} /></label>
        <label><span className="label">Between these hours</span><Input className="mono" data-testid={`${p}window-hours`} placeholder="09:00-17:00" value={node.window?.hours ?? ""}
          onChange={(e) => { const w = { ...(node.window ?? {}), hours: e.target.value || undefined }; change({ window: w.days || w.hours ? w : undefined }); }} /></label>
      </div>
    </div>
  );
}

interface ModelChoice { value: string; label: string; description?: string }
const modelCache = new Map<string, Promise<{ models: ModelChoice[]; note?: string }>>();

/** 18.12: what "tools off" comes to on each agent CLI: the strictest each one offers. */
const TOOLS_OFF: Record<string, string> = {
  "claude-code": "Claude Code: off. Every built-in tool is denied; only the MCP servers above are left.",
  antigravity: "Antigravity: read only. It plans and reads, and makes no edits and runs no commands.",
  codex: "Codex: read only. Its read-only sandbox: it can read, and cannot write.",
  opencode: "OpenCode: read only. Its plan agent: it can read, and cannot edit.",
  "grok-build": "Grok Build: nothing approved. Its tool calls are not approved, so they do not run.",
  default: "The strictest mode this agent CLI offers.",
};

/** Models offered by the node's agent CLI, via /api/models. */
export function ModelSelect({ adapter, value, onChange, testid, saySource = true }: {
  adapter: string; value: string | undefined; onChange: (v: string) => void; testid: string;
  /** Off where the caller already names the CLI. */
  saySource?: boolean;
}) {
  const [list, setList] = useState<{ models: ModelChoice[]; note?: string; signIn?: boolean; failed?: boolean } | null>(null);
  // Non-zero forces `refresh=1` past the server's 10-minute cache (failures are not cached).
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setList(null);
    const url = `/api/models?adapter=${encodeURIComponent(adapter)}${tries ? "&refresh=1" : ""}`;
    if (tries) modelCache.set(adapter, get(url));
    else if (!modelCache.has(adapter)) modelCache.set(adapter, get(url));
    modelCache.get(adapter)!.then((r) => live && setList(r)).catch((e) => {
      modelCache.delete(adapter);
      if (live) setList({ models: [], failed: true, note: `The model list could not be read from the Chief server (${e?.message ?? "no answer"}). If the server was started before this page was built, restart chief serve.` });
    });
    return () => { live = false; };
  }, [adapter, tries]);
  // The CLI's own "default" entry means "do not pass a model"; it labels the empty choice.
  const cliDefault = list?.models.find((m) => m.value === "default");
  const choices = (list?.models ?? []).filter((m) => m.value !== "default");
  const unknown = !!value && list !== null && !choices.some((m) => m.value === value);
  const refresh = () => { modelCache.delete(adapter); setTries((t) => t + 1); };
  return (
    <Field label="Model" help="model" hint={list?.failed || list?.signIn ? undefined : (list?.note ?? (saySource && list?.models.length ? `from ${agentName(adapter)}` : undefined))}>
      {list?.failed && <span data-testid={`${testid}-error`} className="mb-1 block text-xs text-red-700">{list.note}</span>}
      {list?.signIn && (
        <span data-testid={`${testid}-signin`} className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-800">
          <span>{list.note}</span>
          <Button variant="outline" className="border-amber-300 text-amber-900" type="button" data-testid={`${testid}-refresh`} onClick={refresh}>Check again</Button>
        </span>
      )}
      <Select data-testid={testid} data-adapter={adapter} data-loaded={list !== null} data-count={choices.length}  value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{cliDefault ? cliDefault.label : "CLI default"}</option>
        {choices.map((m) => <option key={m.value} value={m.value} title={m.description}>{m.label}</option>)}
        {unknown && <option value={value}>{value} (not offered by {adapter})</option>}
        {value && list === null && <option value={value}>{value}</option>}
      </Select>
    </Field>
  );
}

function AgentFields({ node, change, servers: byAgent, p, adapter, adapters }: { node: any; change: Change; servers: Record<string, string[]> | null; p: string; adapter: string; adapters: string[] }) {
  // `null` until the agent CLIs' server lists have arrived: "reports no servers" is said only once they have.
  const loading = byAgent === null;
  const servers = byAgent?.[node.agent ?? adapter] ?? [];
  // No `mcp` list means every connected server; an empty list means none.
  const unrestricted = !Array.isArray(node.mcp);
  const mcp: string[] = node.mcp ?? [];
  const all = [...new Set([...servers, ...mcp])];
  const ownStep = p === "node-" || p === "loop-step-";
  return (
    <>
      {p === "node-" && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">An agent is given this prompt and answers once. Later steps read what it returns.</p>}
      <Txt label="Prompt" help="prompt" testid={`${p}prompt`} area={7} value={node.prompt} onChange={(v) => change({ prompt: v })} placeholder="Read the notes in the folder and return a short summary." hint="Placeholders use two braces: {{inputs.x}}, {{nodes.id.output.path}}, {{item}}"
        refine={{ kind: "agent", adapter: node.agent ?? adapter, model: node.model, id: node.id }} />
      <Fold title="How far it may reach" testid={`${p}reach`}>
      <Field label={`MCP servers this node may use (from ${node.agent ?? adapter})`} help="mcp">
        <label className="mb-1 flex items-center gap-2 text-sm font-medium">
          <Checkbox data-testid={`${p}mcp-all`} checked={unrestricted} onCheckedChange={(v) => change({ mcp: v ? undefined : [] })} />
          All connected servers (the agent decides which to use)
        </label>
        {!unrestricted && (
          <div data-testid={`${p}mcp`} className="max-h-36 overflow-auto rounded border border-slate-200 bg-surface p-2 text-sm">
            <div className="mb-1 text-xs text-slate-500">{mcp.length ? "Only the ticked servers:" : "No server ticked: this node uses no MCP server. Tick the ones it may use:"}</div>
            {loading && all.length === 0 && <span className="text-slate-500" data-testid={`${p}mcp-loading`}>Asking {node.agent ?? adapter} which MCP servers it has…</span>}
            {!loading && all.length === 0 && <span className="text-slate-500" data-testid={`${p}mcp-none`}>This step's agent CLI ({node.agent ?? adapter}) reports no MCP servers. Add them where that CLI keeps them: {addServersHint(node.agent ?? adapter)}.</span>}
            {all.map((s) => (
              <label key={s} className="flex items-center gap-2"><Checkbox data-testid={`${p}mcp-${s}`} checked={mcp.includes(s)} onCheckedChange={(v) => change({ mcp: v ? [...mcp, s] : mcp.filter((x) => x !== s) })} /> {s}</label>
            ))}
          </div>
        )}
      </Field>
      {/* One-word labels keep the grid's selects aligned. */}
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <Field label="Context" help="context">
          <Select data-testid={`${p}context`}  value={node.context ?? "previous"} onChange={(e) => change({ context: e.target.value === "previous" ? undefined : e.target.value })}>
            <option value="previous">the step before</option>
            <option value="all">every earlier step</option>
            <option value="none">nothing, just the prompt</option>
          </Select>
        </Field>
        <Field label="Agent CLI" help="agent" hint={node.agent && !adapters.includes(node.agent) ? `${node.agent} is not installed, or is switched off in Settings, so a run that uses this step cannot start. Choose another CLI, or set it up.` : undefined}>
          <Select data-testid={`${p}agent`}  value={node.agent ?? ""} onChange={(e) => change({ agent: e.target.value || undefined, model: undefined })}>
            <option value="">workflow’s ({adapter})</option>
            {/* Keep an unavailable stored choice visible, or it would read as "workflow's" (15.14). */}
            {node.agent && !adapters.includes(node.agent) && <option value={node.agent}>{node.agent} (not available)</option>}
            {adapters.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
        </Field>
        <ModelSelect testid={`${p}model`} adapter={node.agent ?? adapter} value={node.model} onChange={(v) => change({ model: v || undefined })} />
        <Field label="Tools" help="tools">
          {/* 18.11: a step's tools and permissions are the agent CLI's own. 18.12: one switch turns them off for this step. */}
          <p className="text-sm text-slate-600" data-testid={`${p}tools`}>
            The agent CLI's own, as it is configured. Chief runs it with or without approvals: Settings › Agent CLIs.
          </p>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <Checkbox data-testid={`${p}tools-off`} checked={node.tools === "none"}
              onCheckedChange={(v) => change({ tools: v ? "none" : undefined })} />
            Turn off the agent's built-in tools for this step
          </label>
          {node.tools === "none" && (
            <p className="mt-1 text-xs text-slate-600" data-testid={`${p}tools-off-means`}>{TOOLS_OFF[node.agent ?? adapter] ?? TOOLS_OFF.default}</p>
          )}
          {["tools", "allowed-tools", "disallowed-tools", "permission-mode"].some((k) => node[k] !== undefined && !(k === "tools" && node[k] === "none")) && (
            <p className="mt-1 text-xs text-amber-800" data-testid={`${p}tools-old`}>
              This step still sets {["tools", "allowed-tools", "disallowed-tools", "permission-mode"].filter((k) => node[k] !== undefined && !(k === "tools" && node[k] === "none")).join(", ")}, which does nothing now.{" "}
              <Button variant="link" size="sm" className="h-auto px-0 text-xs" type="button" data-testid={`${p}tools-old-remove`}
                onClick={() => change({ tools: undefined, "allowed-tools": undefined, "disallowed-tools": undefined, "permission-mode": undefined })}>Remove it</Button>
            </p>
          )}
        </Field>
      </div>
      <Field label="Output schema (JSON shorthand)" help="output-schema" hint='e.g. {"summary": "string", "items": [{"title": "string"}]}'>
        <JsonField testid={`${p}output-schema`} value={node["output-schema"]} onChange={(v) => change({ "output-schema": v })} />
      </Field>
      </Fold>
      <Fold title="When it runs" testid={`${p}when-fold`}>
        <Irreversible node={node} change={change} p={p} />
        {ownStep && <WhenField node={node} change={change} testid={p === "node-" ? "node-when" : "loop-step-when"} />}
      </Fold>
    </>
  );
}

function ScriptFields({ node, change, p }: { node: any; change: Change; p: string }) {
  const sb = node.sandbox ?? {};
  const setSb = (patch: Record<string, any>) => change({ sandbox: { network: !!sb.network, write: sb.write ?? [], env: sb.env ?? [], ...patch } });
  return (
    <>
      {p === "node-" && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">A script runs this file in the sandbox. JSON goes in on stdin and comes out on stdout.</p>}
      <Txt label="Script path" help="run" testid={`${p}run`} value={node.run} onChange={(v) => change({ run: v })} placeholder="scripts/dedupe.py" hint="Relative to the workflow's base directory. JSON in on stdin, JSON out on stdout." />
      <Fold title="How far it may reach" testid={`${p}reach`}>
      <div className="grid grid-cols-2 gap-2">
        <Txt label="Interpreter" help="interpreter" testid={`${p}interpreter`} value={node.interpreter} onChange={(v) => change({ interpreter: v })} placeholder="by extension" />
        <Txt label="Timeout" help="timeout" testid={`${p}timeout`} value={node.timeout} onChange={(v) => change({ timeout: v })} placeholder="5m" />
      </div>
      <Field label="Input (JSON, templates allowed in strings)" help="input"><JsonField testid={`${p}input`} value={node.input} onChange={(v) => change({ input: v })} /></Field>
      <div data-testid={`${p}sandbox`} className="mb-3 rounded border border-slate-300 bg-slate-50 p-3">
        <div className="mb-1 text-sm font-semibold">Sandbox</div>
        <p className="mb-2 text-xs text-slate-600">Scripts always run sandboxed: no network, files writable only in the working directory and a scratch directory, secrets unreadable. You can widen it below; widening needs your approval when you save.</p>
        <label className="mb-2 flex items-center gap-2 text-sm"><Checkbox data-testid={`${p}sandbox-network`} checked={!!sb.network} onCheckedChange={(v) => setSb({ network: !!v })} /> Allow network access<Help id="sandbox-network" /></label>
        <Txt label="Extra writable paths (one per line)" help="sandbox-write" testid={`${p}sandbox-write`} area={2} value={(sb.write ?? []).join("\n")} onChange={(v) => setSb({ write: lines(v) })} hint="Protected paths can never be granted." />
        <Txt label="Environment variables to pass through" help="sandbox-env" testid={`${p}sandbox-env`} value={(sb.env ?? []).join(", ")} onChange={(v) => setSb({ env: lines(v) })} placeholder="GITHUB_TOKEN" />
      </div>
      </Fold>
      <Fold title="When it runs" testid={`${p}when-fold`}>
        <Irreversible node={node} change={change} p={p} />
        {(p === "node-" || p === "loop-step-") && <WhenField node={node} change={change} testid={p === "node-" ? "node-when" : "loop-step-when"} />}
      </Fold>
    </>
  );
}

/** 19.3, 20.10: a command in the sandbox; its exit code is the result, and JSON it prints is `value`. */
function CheckFields({ node, change, p }: { node: any; change: Change; p: string }) {
  const sb = node.sandbox ?? {};
  const setSb = (patch: Record<string, any>) => change({ sandbox: { network: !!sb.network, write: sb.write ?? [], env: sb.env ?? [], ...patch } });
  return (
    <>
      {p === "node-" && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">A check runs this command. Whether it passes is the command's exit code, not someone's reading of the output.</p>}
      <Txt label="Command" help="check-command" testid={`${p}command`} value={node.command} onChange={(v) => change({ command: v })} placeholder="npm test"
        hint="Runs in the step's folder. Its exit code is the result: {{…output.passed}} is true for 0, and JSON it prints is {{…output.value}}. The command is fixed text; data arrives on stdin, as JSON." />
      <Fold title="How far it may reach" testid={`${p}reach`}>
      <div className="grid grid-cols-2 gap-2">
        <Txt label="Timeout" help="timeout" testid={`${p}timeout`} value={node.timeout} onChange={(v) => change({ timeout: v })} placeholder="10m" />
      </div>
      <Field label="Input (JSON on stdin, templates allowed in strings)" help="input"><JsonField testid={`${p}input`} value={node.input} onChange={(v) => change({ input: v })} /></Field>
      <div data-testid={`${p}sandbox`} className="mb-3 rounded border border-slate-300 bg-slate-50 p-3">
        <div className="mb-1 text-sm font-semibold">Sandbox</div>
        <p className="mb-2 text-xs text-slate-600">A check always runs sandboxed: no network, files writable only in its folder and a scratch directory, secrets unreadable. You can widen it below; widening needs your approval when you save, and again whenever the command or a file it runs changes.</p>
        <label className="mb-2 flex items-center gap-2 text-sm"><Checkbox data-testid={`${p}sandbox-network`} checked={!!sb.network} onCheckedChange={(v) => setSb({ network: !!v })} /> Allow network access<Help id="sandbox-network" /></label>
        <Txt label="Extra writable paths (one per line)" help="sandbox-write" testid={`${p}sandbox-write`} area={2} value={(sb.write ?? []).join("\n")} onChange={(v) => setSb({ write: lines(v) })} hint="Protected paths can never be granted." />
        <Txt label="Environment variables to pass through" help="sandbox-env" testid={`${p}sandbox-env`} value={(sb.env ?? []).join(", ")} onChange={(v) => setSb({ env: lines(v) })} placeholder="GITHUB_TOKEN" />
      </div>
      </Fold>
      <Fold title="When it runs" testid={`${p}when-fold`}>
        <Irreversible node={node} change={change} p={p} />
        {(p === "node-" || p === "loop-step-") && <WhenField node={node} change={change} testid={p === "node-" ? "node-when" : "loop-step-when"} />}
      </Fold>
    </>
  );
}

const GATE_OUTPUT: Record<string, { shape: string; fields: [string, string][]; note?: string }> = {
  input: { shape: '{ "text": "…", "option": "…" }', fields: [["option", "the option you picked (one of the Options below; empty when there are none)"], ["text", "what you typed"]] },
  approve: { shape: '{ "approved": true, "value": …, "text": "…" }', fields: [["value", "the value shown, as you left it (edited or not)"], ["text", "your note"], ["approved", "always true: a rejection cancels the run"]] },
  select: { shape: '{ "selected": […], "unselected": […], "mode": "…" }', fields: [["selected", "the items you ticked"], ["unselected", "the items you left out"], ["mode", "how you asked for them to be handled"]] },
  ask: { shape: '{ "selected": […], "unselected": […], "summary": "…", … }', fields: [["selected", "what you picked, when the form has a list to pick from"], ["unselected", "what you left out"], ["summary", "a one-line summary of your answers"]], note: "The form is worked out when the run gets here, so other questions add fields of their own. When a later step needs an exact field name, use one of the fixed forms." },
};

function GateOutput({ node }: { node: any }) {
  const out = GATE_OUTPUT[node.kind];
  if (!out) return null;
  const id = node.id || "<gate id>";
  return (
    <div data-testid="gate-output" data-kind={node.kind} className="mb-3 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
      <div className="mb-1 font-semibold uppercase tracking-wide text-slate-500">Output of this gate<Help id="gate-output" /></div>
      <code className="mono mb-1 block whitespace-pre-wrap rounded bg-surface p-1.5 text-slate-800" data-testid="gate-output-shape">{out.shape}</code>
      <ul className="space-y-0.5">
        {out.fields.map(([f, what]) => <li key={f}><code className="mono text-sky-800" data-testid={`gate-output-ref-${f}`}>{`{{nodes.${id}.output.${f}}}`}</code> <span className="text-slate-600">{what}</span></li>)}
      </ul>
      {out.note && <p className="mt-1 text-slate-600">{out.note}</p>}
    </div>
  );
}

function GateFields({ node, change, adapter, nested = false }: { node: any; change: Change; adapter: string; nested?: boolean }) {
  const modes: string[] = node.modes ?? ["all", "by-priority", "one-by-one"];
  return (
    <>
      {!nested && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">A gate stops the run and asks a person. The run continues when they answer.</p>}
      <Field label="Kind" help="kind">
        <Select data-testid="node-kind"  value={node.kind} onChange={(e) => change({ kind: e.target.value })}>
          <option value="ask">ask: describe what to ask, in plain words</option>
          <option value="select">select: pick from a list (fixed form)</option>
          <option value="approve">approve: yes / no / edit (fixed form)</option>
          <option value="input">input: free text (fixed form)</option>
        </Select>
      </Field>
      <GateOutput node={node} />
      {node.kind === "ask" ? (
        <>
          <Txt label="What should you be asked?" help="gate-prompt" testid="node-gate-prompt" area={6} value={node.prompt} onChange={(v) => change({ prompt: v })} refine={{ kind: "gate", adapter: node.agent ?? adapter, id: node.id }}
            placeholder="Show me the list from the previous step and let me pick which ones to handle. Also ask for an optional note."
            hint="An instruction, in plain words. When the run gets here, an agent turns it and the previous step's result into a form for you." />
          <Fold title="How far it may reach" testid={nested ? "loop-gate-reach" : "node-reach"}>
            <ModelSelect testid="node-gate-model" adapter={node.agent ?? adapter} value={node.model} onChange={(v) => change({ model: v || undefined })} />
          </Fold>
        </>
      ) : (
        <Txt label="Text shown to you (not an instruction)" help="message" testid="node-message" value={node.message} onChange={(v) => change({ message: v })}
          hint="This is only displayed above the form. To describe what should be asked, choose the kind “ask”." />
      )}
      {node.kind === "select" && (
        <>
          <Txt label="Items to choose from" help="from" testid="node-from" value={typeof node.from === "string" ? node.from : JSON.stringify(node.from ?? "")} onChange={(v) => change({ from: v })} placeholder="{{nodes.plan.output.items}}" />
          <Field label="Modes offered" help="modes">
            <div className="flex gap-3 text-sm">{["all", "by-priority", "one-by-one"].map((m) => (
              <label key={m} className="flex items-center gap-1"><Checkbox data-testid={`node-mode-${m}`} checked={modes.includes(m)} onCheckedChange={(v) => change({ modes: v ? [...modes, m] : modes.filter((x) => x !== m) })} /> {m}</label>
            ))}</div>
          </Field>
        </>
      )}
      {node.kind === "approve" && <Txt label="Value to approve" help="value" testid="node-value" area={3} value={typeof node.value === "string" ? node.value : node.value == null ? "" : JSON.stringify(node.value)} onChange={(v) => change({ value: v })} placeholder="{{nodes.draft.output.text}}" />}
      {node.kind === "input" && (
        <>
          <Txt label="Summary shown above the text box" help="summary" testid="node-summary" value={typeof node.summary === "string" ? node.summary : node.summary == null ? "" : JSON.stringify(node.summary)} onChange={(v) => change({ summary: v })} placeholder="{{nodes.act.output}}" />
          <Txt label="Options (comma separated)" help="options" testid="node-options" value={(node.options ?? []).join(", ")} onChange={(v) => change({ options: lines(v) })} placeholder="done, restart" />
        </>
      )}
      <Fold title="When it runs" testid={nested ? "loop-gate-when-fold" : "node-when-fold"}>
        <WhenField node={node} change={change} testid={nested ? "loop-gate-when" : "node-when"} />
      </Fold>
    </>
  );
}

/** Wait step (17.1). */
function WaitFields({ node, change, servers, scriptsEnabled, adapter, adapters, p }: { node: any; change: Change; servers: Record<string, string[]> | null; scriptsEnabled: boolean; adapter: string; adapters: string[]; p: string }) {
  const check = node.check ?? { type: "agent", prompt: "" };
  const changeCheck: Change = (patch) => change({ check: { ...check, ...patch } });
  return (
    <>
      {p === "node-" && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">A wait checks until something outside Chief has happened, then the run goes on.</p>}
      <div className="grid grid-cols-2 gap-2">
        <Txt label="Check every" help="every" testid={`${p}every`} value={node.every} onChange={(v) => change({ every: v })} placeholder="15m" />
        <Txt label="Stop waiting after" help="deadline" testid={`${p}deadline`} value={node.deadline} onChange={(v) => change({ deadline: v })} placeholder="3d" />
      </div>
      <Txt label="It has happened when" help="wait-until" testid={`${p}until`} value={node.until} onChange={(v) => change({ until: v })} placeholder="{{check.output.done}}"
        hint="One value from the check's result. The run goes on when it is true; otherwise Chief checks again later." />
      <div className="mb-2 mt-2 border-t border-slate-200 pt-3 text-sm font-semibold">The check (it runs each time, and starts clean each time)</div>
      <Field label="Checked by" help="check">
        <Select data-testid={`${p}check-type`} value={check.type ?? "agent"}
          onChange={(e) => change({ check: e.target.value === "script" ? { type: "script", run: "" } : e.target.value === "check" ? { type: "check", command: "" } : { type: "agent", prompt: "" } })}>
          <option value="agent">an agent</option>
          {check.type === "script" && <option value="script">a script (the older form of a command)</option>}
          <option value="check" disabled={!scriptsEnabled}>a command{scriptsEnabled ? "" : " (disabled: no sandbox)"}</option>
        </Select>
      </Field>
      {check.type === "check" ? <CheckFields node={check} change={changeCheck} p={`${p}check-`} /> : check.type === "script" ? <ScriptFields node={check} change={changeCheck} p={`${p}check-`} /> : <AgentFields node={check} change={changeCheck} servers={servers} p={`${p}check-`} adapter={adapter} adapters={adapters} />}
    </>
  );
}

/** A step that runs another workflow (17.2). */
function CallFields({ node, change, p }: { node: any; change: Change; p: string }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => { get("/api/workflows").then((r: any) => setNames((Array.isArray(r) ? r : r?.workflows ?? []).map((w: any) => w.name))).catch(() => { /* the field is still a text box */ }); }, []);
  return (
    <>
      {p === "node-" && <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">This step runs another workflow, and its result is that run's result.</p>}
      <Field label="Workflow to run" help="call-workflow">
        <Select data-testid={`${p}workflow`} value={node.workflow ?? ""} onChange={(e) => change({ workflow: e.target.value })}>
          <option value="">choose a workflow…</option>
          {[...new Set([...(node.workflow ? [node.workflow] : []), ...names])].map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </Field>
      <Field label="Its inputs" help="call-inputs">
        <JsonField testid={`${p}inputs`} value={node.inputs ?? {}} onChange={(v) => change({ inputs: v })} rows={4} placeholder={'{ "ticket": "{{item.key}}" }'} />
      </Field>
      <label className="mb-2 flex items-center gap-2 text-sm">
        <Checkbox data-testid={`${p}detach`} checked={!!node.detach} onCheckedChange={(v) => change({ detach: !!v, ...(v ? {} : { key: undefined }) })} />
        Start it and go on without waiting for it <Help id="detach" />
      </label>
      {node.detach && <Txt label="Start it only once per" help="call-key" testid={`${p}key`} value={node.key} onChange={(v) => change({ key: v })} placeholder="review-{{item.key}}"
        hint="A name for this piece of work. If a run was already started under the same name, no second one is started." />}
      {(p === "node-" || p === "loop-step-") && (
        <Fold title="When it runs" testid={`${p}when-fold`}>
          <WhenField node={node} change={change} testid={p === "node-" ? "node-when" : "loop-step-when"} />
        </Fold>
      )}
    </>
  );
}

/** Loop (16.9): an ordered list of steps, one open at a time. */
function LoopFields({ node, change, servers, scriptsEnabled, adapter, adapters }: { node: any; change: Change; servers: Record<string, string[]> | null; scriptsEnabled: boolean; adapter: string; adapters: string[] }) {
  const steps: any[] = node.nodes ?? [];
  const [open, setOpen] = useState(0);
  const setSteps = (next: any[]) => change({ nodes: next });
  const patch = (i: number): Change => (p) => setSteps(steps.map((s, k) => (k === i ? { ...s, ...p } : s)));
  const taken = new Set(steps.map((s) => s.id));
  const add = (type: "agent" | "gate" | "script" | "check" | "wait" | "workflow") => {
    let id: string = type === "gate" ? "verdict" : type === "agent" ? "step" : type === "wait" ? "wait" : type === "workflow" ? "run" : "check", k = 2;
    while (taken.has(id)) id = `${id.replace(/-\d+$/, "")}-${k++}`;
    const made = type === "agent" ? { id, type, prompt: "" } : type === "script" ? { id, type, run: "" } : type === "check" ? { id, type, command: "" }
      : type === "wait" ? { id, type, every: "15m", deadline: "3d", until: "{{check.output.done}}", check: { type: "agent", prompt: "" } }
      : type === "workflow" ? { id, type, workflow: "", inputs: {} } : { id, type, kind: "approve", value: steps.length ? `{{round.${steps[steps.length - 1].id}.output}}` : "" };
    setSteps([...steps, made]);
    setOpen(steps.length);
  };
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setSteps(next);
    setOpen(i + by);
  };
  const first = steps[0]?.id ?? "<step>";
  return (
    <>
      <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">A loop repeats these steps until the value you name is true.</p>
      <Txt label="Done when" help="until" testid="node-until" value={node.until} onChange={(v) => change({ until: v })} placeholder="{{round.verdict.output.approved}}"
        hint="One value from this round. The loop ends when it is true; otherwise the steps run again." />
      <Fold title="When it runs" testid="node-when-fold">
        <Field label="At most this many rounds" help="max-rounds">
          <Input type="number" min={1} max={50} data-testid="node-max-rounds" value={node["max-rounds"] ?? 5} onChange={(e) => change({ "max-rounds": Math.max(1, Number(e.target.value) || 1) })} />
        </Field>
        <WhenField node={node} change={change} testid="node-when" />
      </Fold>
      <div className="mb-2 mt-2 border-t border-slate-200 pt-3 text-sm font-semibold">Steps of one round, in order</div>
      <p className="mb-2 text-xs text-slate-600">
        A step reads this round with {`{{round.${first}.output}}`} and the round before with {`{{previous.${first}.output}}`} — which is empty in round 1.
      </p>
      <ol className="space-y-2" data-testid="loop-steps">
        {steps.map((s, i) => (
          <li key={i} className="rounded border border-slate-300" data-testid={`loop-step-${i}`}>
            <div className="flex items-center gap-1 px-2 py-1.5">
              <Button variant="ghost" size="sm" className="h-7 min-w-0 flex-1 justify-start gap-2 px-1" data-testid={`loop-step-open-${i}`} aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
                <span className="text-slate-500">{i + 1}.</span>
                <span className="truncate font-medium">{s.id || "(no id)"}</span>
                <span className="rounded bg-slate-200 px-1.5 text-2xs font-semibold uppercase text-slate-800">{s.type === "gate" ? `${s.kind} gate` : s.type}</span>
              </Button>
              <Button variant="ghost" size="icon-sm" data-testid={`loop-step-up-${i}`} aria-label={`Move ${s.id} earlier`} title="Move earlier" disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
              <Button variant="ghost" size="icon-sm" data-testid={`loop-step-down-${i}`} aria-label={`Move ${s.id} later`} title="Move later" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>↓</Button>
              <TrashButton testid={`loop-step-remove-${i}`} size="sm" label={`Remove step ${s.id} from the loop`} disabled={steps.length === 1} title={steps.length === 1 ? "A loop needs at least one step" : `Remove “${s.id}” from the loop`}
                onClick={() => { setSteps(steps.filter((_, k) => k !== i)); setOpen(-1); }} />
            </div>
            {open === i && (
              <div className="border-t border-slate-200 px-2 pb-2 pt-3">
                <Txt label="Id (lower-case kebab-case)" testid="loop-step-id" value={s.id} onChange={(v) => patch(i)({ id: v })}
                  hint={`Read in this loop as {{round.${s.id || "<id>"}.output}}; after the loop as {{nodes.${node.id}.output.last.${s.id || "<id>"}}}.`} />
                {s.type === "agent" && (
                  <>
                    <AgentFields node={s} change={patch(i)} servers={servers} p="loop-step-" adapter={adapter} adapters={adapters} />
                    <Field label="From round 2 on" help="session">
                      <Select data-testid="loop-step-session" value={s.session ?? "continue"} onChange={(e) => patch(i)({ session: e.target.value })}>
                        <option value="continue">continue its own conversation (it remembers its last answer)</option>
                        <option value="fresh">start clean each round (an independent second look)</option>
                      </Select>
                    </Field>
                  </>
                )}
                {s.type === "script" && <ScriptFields node={s} change={patch(i)} p="loop-step-" />}
                {s.type === "check" && <CheckFields node={s} change={patch(i)} p="loop-step-" />}
                {s.type === "wait" && <WaitFields node={s} change={patch(i)} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} p="loop-step-" />}
                {s.type === "workflow" && <CallFields node={s} change={patch(i)} p="loop-step-" />}
                {s.type === "gate" && (
                  <>
                    <GateFields node={s} change={patch(i)} adapter={adapter} nested />
                    {s.kind === "approve" && <p className="text-xs text-slate-600" data-testid="loop-gate-note">In a loop this gate has a third answer, <b>Ask for changes</b>: what you write goes to the next round as {`{{previous.${s.id}.output.text}}`}, and <code>approved</code> is false.</p>}
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" data-testid="loop-add-agent" onClick={() => add("agent")}>Add an agent step</Button>
        <Button variant="outline" size="sm" data-testid="loop-add-gate" onClick={() => add("gate")}>Add a gate</Button>
        {scriptsEnabled && <Button variant="outline" size="sm" data-testid="loop-add-check" onClick={() => add("check")}>Add a check</Button>}
        <Button variant="outline" size="sm" data-testid="loop-add-wait" onClick={() => add("wait")}>Add a wait</Button>
        <Button variant="outline" size="sm" data-testid="loop-add-workflow" onClick={() => add("workflow")}>Run a workflow</Button>
      </div>
    </>
  );
}

export function NodePanel({ node, change, onDelete, servers, scriptsEnabled, adapter, adapters }: { node: NodeDef; change: Change; onDelete: () => void; servers: Record<string, string[]> | null; scriptsEnabled: boolean; adapter: string; adapters: string[] }) {
  const inner = node.node ?? {};
  const changeInner: Change = (patch) => change({ node: { ...inner, ...patch } });
  return (
    <div data-testid="node-panel" data-node-type={node.type}>
      <div className="mb-3 flex items-center justify-between">
        <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold uppercase text-slate-800">{node.type}</span>
        <TrashButton testid="node-delete" label={`Delete step ${node.id}`} title={`Delete step “${node.id}” and its arrows`} onClick={onDelete} />
      </div>
      <Txt label="Id (lower-case kebab-case)" testid="node-id" value={node.id} onChange={(v) => change({ id: v })}
        hint={`Lower-case letters, digits and dashes. Other steps read its result as {{nodes.${node.id || "<id>"}.output}}, or one field as {{nodes.${node.id || "<id>"}.output.<field>}}.`} />
      {node.type === "agent" && <AgentFields node={node} change={change} servers={servers} p="node-" adapter={adapter} adapters={adapters} />}
      {node.type === "script" && <ScriptFields node={node} change={change} p="node-" />}
      {node.type === "check" && <CheckFields node={node} change={change} p="node-" />}
      {node.type === "gate" && <GateFields node={node} change={change} adapter={adapter} />}
      {node.type === "wait" && <WaitFields node={node} change={change} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} p="node-" />}
      {node.type === "workflow" && <CallFields node={node} change={change} p="node-" />}
      {node.type === "loop" && <LoopFields node={node} change={change} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} />}
      {node.type === "for-each" && (
        <>
          <p data-testid="step-blurb" className="mb-2 text-xs text-slate-600">For each item of a list, this runs one step. The step reads the item as {"{{item}}"}.</p>
          <Txt label="Over (the list to go through)" help="over" testid="node-over" value={typeof node.over === "string" ? node.over : JSON.stringify(node.over ?? "")} onChange={(v) => change({ over: v })} placeholder="{{nodes.choose.output.selected}}" />
          <div className="grid grid-cols-3 gap-2">
            <Txt label="Mode" help="mode" testid="node-mode" value={node.mode} onChange={(v) => change({ mode: v })} placeholder="sequential" hint="sequential, parallel or a template" />
            <Field label="Max parallel" help="max-parallel"><Input type="number" min={1} data-testid="node-max-parallel"  value={node["max-parallel"] ?? 3} onChange={(e) => change({ "max-parallel": Number(e.target.value) || 1 })} /></Field>
            <Field label="On error" help="on-error">
              <Select data-testid="node-on-error"  value={node["on-error"] ?? "fail"} onChange={(e) => change({ "on-error": e.target.value })}><option value="fail">fail</option><option value="continue">continue</option></Select>
            </Field>
          </div>
          <div className="mb-2 mt-2 border-t border-slate-200 pt-3 text-sm font-semibold">The step that runs once per item (it reads the item as {"{{item}}"})</div>
          <Field label="Inner node type" help="inner-type">
            <Select data-testid="inner-type"  value={inner.type ?? "agent"}
              onChange={(e) => change({ node: e.target.value === "script" ? { type: "script", run: "" } : e.target.value === "check" ? { type: "check", command: "" } : e.target.value === "workflow" ? { type: "workflow", workflow: "", inputs: {} } : { type: "agent", prompt: "", mcp: [] } })}>
              <option value="agent">agent</option>
              {inner.type === "script" && <option value="script">script (the older form of a check)</option>}
              <option value="check" disabled={!scriptsEnabled}>check (a command){scriptsEnabled ? "" : " (disabled: no sandbox)"}</option>
              <option value="workflow">run a workflow</option>
            </Select>
          </Field>
          {inner.type === "workflow" ? <CallFields node={inner} change={changeInner} p="inner-" /> : inner.type === "check" ? <CheckFields node={inner} change={changeInner} p="inner-" /> : inner.type === "script" ? <ScriptFields node={inner} change={changeInner} p="inner-" /> : <AgentFields node={inner} change={changeInner} servers={servers} p="inner-" adapter={adapter} adapters={adapters} />}
          <Fold title="When it runs" testid="node-when-fold">
            <WhenField node={node} change={change} testid="node-when" />
          </Fold>
        </>
      )}
      {/* Wait's own "only when" — the check inside it has its own. */}
      {node.type === "wait" && (
        <Fold title="When it runs" testid="node-when-fold">
          <WhenField node={node} change={change} testid="node-when" />
        </Fold>
      )}
    </div>
  );
}
