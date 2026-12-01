import { useEffect, useState } from "react";
import { agentName, api, get, usd } from "../api";
import { SHOW_COST } from "../features";
import { AsyncButton, Field, Help, JsonField, TrashButton, useDraft } from "../ui";
import type { NodeDef } from "./model";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { Checkbox } from "../components/ui/checkbox";

/**
 * Where each agent CLI adds its MCP servers. A step with no servers gets the line for *its own* CLI:
 * the general text used to name Claude Code's `claude mcp` for every CLI (task 15.12).
 */
const ADD_SERVERS: Record<string, string> = {
  "claude-code": "claude mcp",
  codex: "the [mcp_servers.*] tables in ~/.codex/config.toml",
  "grok-build": "the [mcp_servers.*] tables in ~/.grok/config.toml (grok mcp)",
  antigravity: "~/.gemini/config/mcp_config.json",
  opencode: "its own configuration (opencode debug config shows what it resolved)",
  hermes: "the mcp_servers: key in ~/.hermes/config.yaml (hermes mcp)",
};
export const addServersHint = (adapter: string) => ADD_SERVERS[adapter] ?? "the CLI's own configuration";

type Change = (patch: Record<string, any>) => void;

/** What "Refine" needs to know about a prompt field: what the text is for, which agent CLI rewrites it, and a key for keeping the author's own text. */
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

/**
 * "Refine": the node's agent CLI rewrites what was typed so that it is clear and complete. The
 * rewritten text replaces the prompt at once; the author's own text is kept (as a draft, so a
 * refresh does not lose it) until they go back to it or keep the new one.
 */
function Refine({ spec, testid, value, onChange, hint }: { spec: RefineSpec; testid: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const [mine, setMine, clearMine] = useDraft<{ text: string; refined: string; cost: number } | null>(`refine:${spec.id}:${testid}`, null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    try {
      const r = await api("POST", "/api/prompts/refine", { text: value, kind: spec.kind, adapter: spec.adapter, model: spec.model });
      // Refined twice in a row: "my text" stays what the author typed, not the first rewrite.
      setMine({ text: mine && mine.refined === value ? mine.text : value, refined: r.text, cost: r.cost_usd });
      onChange(r.text);
    } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="-mt-2 mb-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <AsyncButton data-testid={`${testid}-refine`} variant="outline" size="sm" disabled={!value.trim()} onClick={run}
          title={value.trim() ? `Ask ${spec.adapter} to rewrite this text so that it is clear and complete. You can go back to your own text.` : "Type what the step should do first"}>
          {/* The sparkle says "an agent writes this", which the words alone do not: it is the shape people
              know from every other AI feature, and it distinguishes this from the buttons that only save or
              send (asked for 2026-11-21). Decorative, so it is hidden from a screen reader. */}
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

function Irreversible({ node, change, p }: { node: any; change: Change; p: string }) {
  return (
    <div className="mb-3 text-sm">
      <label className="flex items-center gap-2"><Checkbox data-testid={`${p}irreversible`} checked={!!node.irreversible} onCheckedChange={(v) => change({ irreversible: v || undefined, confirm: undefined })} /> Performs something that cannot be undone<Help id="irreversible" /></label>
      {node.irreversible && <label className="ml-6 mt-1 flex items-center gap-2"><Checkbox data-testid={`${p}confirm`} checked={node.confirm !== false} onCheckedChange={(v) => change({ confirm: v ? undefined : false })} /> Ask me before it runs</label>}
    </div>
  );
}

interface ModelChoice { value: string; label: string; description?: string }
const modelCache = new Map<string, Promise<{ models: ModelChoice[]; note?: string }>>();

/**
 * The model of an agent node: a dropdown with the models the node's agent CLI offers
 * (asked from the CLI through /api/models), not free text.
 */
export function ModelSelect({ adapter, value, onChange, testid, saySource = true }: {
  adapter: string; value: string | undefined; onChange: (v: string) => void; testid: string;
  /**
   * Whether the field says which CLI the list came from. On by default; off where the caller already says it, because the
   * two would otherwise print the same sentence twice — once with the CLI's own name and once with its label (found on
   * Settings: "from opencode" above "from OpenCode").
   */
  saySource?: boolean;
}) {
  const [list, setList] = useState<{ models: ModelChoice[]; note?: string; signIn?: boolean; failed?: boolean } | null>(null);
  // A counter, so pressing Refresh asks again: the server caches a good list for ten minutes, and a
  // failure is deliberately not cached — signing a CLI in has to show up on the next look.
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
    // Short label, one line, so this field lines up with the three beside it; which CLI the list came from
    // is the "?" and the hint below, not a paragraph in the label (reported 2026-11-21).
    // The label, not the slug: the list comes from "OpenCode", and the app should not call the same CLI two things.
    <Field label="Model" help="model" hint={list?.failed || list?.signIn ? undefined : (list?.note ?? (saySource && list?.models.length ? `from ${agentName(adapter)}` : undefined))}>
      {list?.failed && <span data-testid={`${testid}-error`} className="mb-1 block text-xs text-red-700">{list.note}</span>}
      {list?.signIn && (
        // Not a red error and not a wall of flags: the CLI is fine, it just needs a one-time sign-in, and
        // this line says which command to run and lets the person try again without reloading the page.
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

function AgentFields({ node, change, servers: byAgent, p, adapter, adapters }: { node: any; change: Change; servers: Record<string, string[]>; p: string; adapter: string; adapters: string[] }) {
  // The servers on offer are those of the agent CLI that runs this node.
  const servers = byAgent[node.agent ?? adapter] ?? [];
  // No list at all: the node may use every server the agent CLI is connected to, and the agent decides.
  const unrestricted = !Array.isArray(node.mcp);
  const mcp: string[] = node.mcp ?? [];
  const all = [...new Set([...servers, ...mcp])];
  return (
    <>
      <Txt label="Prompt" help="prompt" testid={`${p}prompt`} area={7} value={node.prompt} onChange={(v) => change({ prompt: v })} hint="Placeholders use two braces: {{inputs.x}}, {{nodes.id.output.path}}, {{item}}"
        refine={{ kind: "agent", adapter: node.agent ?? adapter, model: node.model, id: node.id }} />
      <Field label={`MCP servers this node may use (from ${node.agent ?? adapter})`} help="mcp">
        <label className="mb-1 flex items-center gap-2 text-sm font-medium">
          <Checkbox data-testid={`${p}mcp-all`} checked={unrestricted} onCheckedChange={(v) => change({ mcp: v ? undefined : [] })} />
          All connected servers (the agent decides which to use)
        </label>
        {!unrestricted && (
          <div data-testid={`${p}mcp`} className="max-h-36 overflow-auto rounded border border-slate-200 bg-surface p-2 text-sm">
            <div className="mb-1 text-xs text-slate-500">{mcp.length ? "Only the ticked servers:" : "No server ticked: this node uses no MCP server. Tick the ones it may use:"}</div>
            {all.length === 0 && <span className="text-slate-500" data-testid={`${p}mcp-none`}>This step's agent CLI ({node.agent ?? adapter}) reports no MCP servers. Add them where that CLI keeps them: {addServersHint(node.agent ?? adapter)}.</span>}
            {all.map((s) => (
              <label key={s} className="flex items-center gap-2"><Checkbox data-testid={`${p}mcp-${s}`} checked={mcp.includes(s)} onCheckedChange={(v) => change({ mcp: v ? [...mcp, s] : mcp.filter((x) => x !== s) })} /> {s}</label>
            ))}
          </div>
        )}
      </Field>
      {/* Four short fields in two rows. The labels are one word each on purpose: "Knows about earlier steps"
          wrapped to two lines and pushed its select out of line with the row beside it, which is what made
          the block look clunky (reported 2026-11-21). What the long label said is in the "?" — and in the
          options, which spell the choice out. */}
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
            {/* The step's own choice is shown even when it is not on offer (task 15.14): the picker only
                lists the CLIs switched on, and a stored value that vanished from it would read as
                "the workflow's" — silently changing which CLI the step runs on. */}
            {node.agent && !adapters.includes(node.agent) && <option value={node.agent}>{node.agent} (not available)</option>}
            {adapters.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
        </Field>
        <ModelSelect testid={`${p}model`} adapter={node.agent ?? adapter} value={node.model} onChange={(v) => change({ model: v || undefined })} />
        <Field label="Tools" help="tools">
          <Select data-testid={`${p}tools`}  value={Array.isArray(node.tools) ? "none" : node.tools ?? "none"} onChange={(e) => change({ tools: e.target.value === "none" ? undefined : e.target.value })}>
            <option value="none">none</option><option value="read-only">read-only</option><option value="default">default</option>
          </Select>
        </Field>
      </div>
      <Field label="Output schema (JSON shorthand)" help="output-schema" hint='e.g. {"summary": "string", "items": [{"title": "string"}]}'>
        <JsonField testid={`${p}output-schema`} value={node["output-schema"]} onChange={(v) => change({ "output-schema": v })} />
      </Field>
      <Irreversible node={node} change={change} p={p} />
    </>
  );
}

function ScriptFields({ node, change, p }: { node: any; change: Change; p: string }) {
  const sb = node.sandbox ?? {};
  const setSb = (patch: Record<string, any>) => change({ sandbox: { network: !!sb.network, write: sb.write ?? [], env: sb.env ?? [], ...patch } });
  return (
    <>
      <Txt label="Script path" help="run" testid={`${p}run`} value={node.run} onChange={(v) => change({ run: v })} placeholder="scripts/dedupe.py" hint="Relative to the workflow's base directory. JSON in on stdin, JSON out on stdout." />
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
      <Irreversible node={node} change={change} p={p} />
    </>
  );
}

/** What each kind of gate gives the steps after it: your answer, in a shape fixed by the kind. */
const GATE_OUTPUT: Record<string, { shape: string; fields: [string, string][]; note?: string }> = {
  input: { shape: '{ "text": "…", "option": "…" }', fields: [["option", "the option you picked (one of the Options below; empty when there are none)"], ["text", "what you typed"]] },
  approve: { shape: '{ "approved": true, "value": …, "text": "…" }', fields: [["value", "the value shown, as you left it (edited or not)"], ["text", "your note"], ["approved", "always true: a rejection cancels the run"]] },
  select: { shape: '{ "selected": […], "unselected": […], "mode": "…" }', fields: [["selected", "the items you ticked"], ["unselected", "the items you left out"], ["mode", "how you asked for them to be handled"]] },
  ask: { shape: '{ "selected": […], "unselected": […], "summary": "…", … }', fields: [["selected", "what you picked, when the form has a list to pick from"], ["unselected", "what you left out"], ["summary", "a one-line summary of your answers"]], note: "The form is worked out when the run gets here, so other questions add fields of their own. When a later step needs an exact field name, use one of the fixed forms." },
};

/** Shown under a gate's Kind: the output of that kind, and how a later step's prompt reads it. A gate has no output schema to define. */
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

function GateFields({ node, change, adapter }: { node: any; change: Change; adapter: string }) {
  const modes: string[] = node.modes ?? ["all", "by-priority", "one-by-one"];
  return (
    <>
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
          <ModelSelect testid="node-gate-model" adapter={node.agent ?? adapter} value={node.model} onChange={(v) => change({ model: v || undefined })} />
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
    </>
  );
}

/**
 * A wait step (task 17.1): how often to look, for how long, what "it happened" means, and the one step that looks.
 */
function WaitFields({ node, change, servers, scriptsEnabled, adapter, adapters, p }: { node: any; change: Change; servers: Record<string, string[]>; scriptsEnabled: boolean; adapter: string; adapters: string[]; p: string }) {
  const check = node.check ?? { type: "agent", prompt: "" };
  const changeCheck: Change = (patch) => change({ check: { ...check, ...patch } });
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Txt label="Check every" help="every" testid={`${p}every`} value={node.every} onChange={(v) => change({ every: v })} placeholder="15m" />
        <Txt label="Stop waiting after" help="deadline" testid={`${p}deadline`} value={node.deadline} onChange={(v) => change({ deadline: v })} placeholder="3d" />
      </div>
      <Txt label="It has happened when" help="wait-until" testid={`${p}until`} value={node.until} onChange={(v) => change({ until: v })} placeholder="{{check.output.done}}"
        hint="One value from the check's result. The run goes on when it is true; otherwise Chief checks again later." />
      <div className="mb-2 mt-2 border-t border-slate-200 pt-3 text-sm font-semibold">The check (it runs each time, and starts clean each time)</div>
      <Field label="Checked by" help="check">
        <Select data-testid={`${p}check-type`} value={check.type ?? "agent"}
          onChange={(e) => change({ check: e.target.value === "script" ? { type: "script", run: "" } : { type: "agent", prompt: "" } })}>
          <option value="agent">an agent</option>
          <option value="script" disabled={!scriptsEnabled}>a script{scriptsEnabled ? "" : " (disabled: no sandbox)"}</option>
        </Select>
      </Field>
      {check.type === "script" ? <ScriptFields node={check} change={changeCheck} p={`${p}check-`} /> : <AgentFields node={check} change={changeCheck} servers={servers} p={`${p}check-`} adapter={adapter} adapters={adapters} />}
    </>
  );
}

/** A step that runs another workflow (task 17.2). The names come from the server, so a typo is not a way to fail a run. */
function CallFields({ node, change, p }: { node: any; change: Change; p: string }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => { get("/api/workflows").then((r: any) => setNames((Array.isArray(r) ? r : r?.workflows ?? []).map((w: any) => w.name))).catch(() => { /* the field is still a text box */ }); }, []);
  return (
    <>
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
    </>
  );
}

/**
 * A loop's own fields and its steps (task 16.9). The steps are a short ordered list, not a graph of their own: they run
 * top to bottom, then the loop asks whether it is done. One step is open at a time, so the panel stays a form and not a
 * second canvas.
 */
function LoopFields({ node, change, servers, scriptsEnabled, adapter, adapters }: { node: any; change: Change; servers: Record<string, string[]>; scriptsEnabled: boolean; adapter: string; adapters: string[] }) {
  const steps: any[] = node.nodes ?? [];
  const [open, setOpen] = useState(0);
  const setSteps = (next: any[]) => change({ nodes: next });
  const patch = (i: number): Change => (p) => setSteps(steps.map((s, k) => (k === i ? { ...s, ...p } : s)));
  const taken = new Set(steps.map((s) => s.id));
  const add = (type: "agent" | "gate" | "script" | "wait" | "workflow") => {
    let id: string = type === "gate" ? "verdict" : type === "agent" ? "step" : type === "wait" ? "wait" : type === "workflow" ? "run" : "check", k = 2;
    while (taken.has(id)) id = `${id.replace(/-\d+$/, "")}-${k++}`;
    const made = type === "agent" ? { id, type, prompt: "" } : type === "script" ? { id, type, run: "" }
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
      <Txt label="Done when" help="until" testid="node-until" value={node.until} onChange={(v) => change({ until: v })} placeholder="{{round.verdict.output.approved}}"
        hint="One value from this round. The loop ends when it is true; otherwise the steps run again." />
      <Field label="At most this many rounds" help="max-rounds">
        <Input type="number" min={1} max={50} data-testid="node-max-rounds" value={node["max-rounds"] ?? 5} onChange={(e) => change({ "max-rounds": Math.max(1, Number(e.target.value) || 1) })} />
      </Field>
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
                {s.type === "wait" && <WaitFields node={s} change={patch(i)} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} p="loop-step-" />}
                {s.type === "workflow" && <CallFields node={s} change={patch(i)} p="loop-step-" />}
                {s.type === "gate" && (
                  <>
                    <GateFields node={s} change={patch(i)} adapter={adapter} />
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
        {scriptsEnabled && <Button variant="outline" size="sm" data-testid="loop-add-script" onClick={() => add("script")}>Add a script</Button>}
        <Button variant="outline" size="sm" data-testid="loop-add-wait" onClick={() => add("wait")}>Add a wait</Button>
        <Button variant="outline" size="sm" data-testid="loop-add-workflow" onClick={() => add("workflow")}>Run a workflow</Button>
      </div>
    </>
  );
}

export function NodePanel({ node, change, onDelete, servers, scriptsEnabled, adapter, adapters }: { node: NodeDef; change: Change; onDelete: () => void; servers: Record<string, string[]>; scriptsEnabled: boolean; adapter: string; adapters: string[] }) {
  const inner = node.node ?? {};
  const changeInner: Change = (patch) => change({ node: { ...inner, ...patch } });
  return (
    <div data-testid="node-panel" data-node-type={node.type}>
      <div className="mb-3 flex items-center justify-between">
        <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold uppercase text-slate-800">{node.type}</span>
        {/* A bin, not a filled red bar (asked 2026-11-22: *"let's change all Delete buttons to the Bin icon button"*). The
            same control as every other delete in chief (15.94–15.96): slate at rest, `--destructive` on hover, the name in
            `aria-label` and `title` because a glyph has no text. It names the step, since a bin in a panel has no row to
            lean on. */}
        <TrashButton testid="node-delete" label={`Delete step ${node.id}`} title={`Delete step “${node.id}” and its arrows`} onClick={onDelete} />
      </div>
      <Txt label="Id (lower-case kebab-case)" testid="node-id" value={node.id} onChange={(v) => change({ id: v })}
        hint={`Lower-case letters, digits and dashes. Other steps read its result as {{nodes.${node.id || "<id>"}.output}}, or one field as {{nodes.${node.id || "<id>"}.output.<field>}}.`} />
      {node.type === "agent" && <AgentFields node={node} change={change} servers={servers} p="node-" adapter={adapter} adapters={adapters} />}
      {node.type === "script" && <ScriptFields node={node} change={change} p="node-" />}
      {node.type === "gate" && <GateFields node={node} change={change} adapter={adapter} />}
      {node.type === "wait" && <WaitFields node={node} change={change} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} p="node-" />}
      {node.type === "workflow" && <CallFields node={node} change={change} p="node-" />}
      {node.type === "loop" && <LoopFields node={node} change={change} servers={servers} scriptsEnabled={scriptsEnabled} adapter={adapter} adapters={adapters} />}
      {node.type === "for-each" && (
        <>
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
              onChange={(e) => change({ node: e.target.value === "script" ? { type: "script", run: "" } : e.target.value === "workflow" ? { type: "workflow", workflow: "", inputs: {} } : { type: "agent", prompt: "", mcp: [] } })}>
              <option value="agent">agent</option>
              <option value="script" disabled={!scriptsEnabled}>script{scriptsEnabled ? "" : " (disabled: no sandbox)"}</option>
              <option value="workflow">run a workflow</option>
            </Select>
          </Field>
          {inner.type === "workflow" ? <CallFields node={inner} change={changeInner} p="inner-" /> : inner.type === "script" ? <ScriptFields node={inner} change={changeInner} p="inner-" /> : <AgentFields node={inner} change={changeInner} servers={servers} p="inner-" adapter={adapter} adapters={adapters} />}
        </>
      )}
      {/* Every kind of step can be made optional (task 17.5): one value, and the step is skipped unless it is true. */}
      <Txt label="Only run when (optional)" help="when" testid="node-when" value={node.when} onChange={(v) => change({ when: v })} placeholder="{{nodes.plan.output.deploy}}"
        hint="Leave empty to always run. With a value, the step is skipped unless that value is true, and the steps after it go on." />
    </div>
  );
}
