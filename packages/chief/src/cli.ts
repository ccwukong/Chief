#!/usr/bin/env node
// Must be the first import: it filters the `node:sqlite` warning before the store loads.
import { approveNotify, flushNotifyCommands, notifyState, PROTECTED_SETTINGS, testNotify } from "./notify-command.ts";
import { listPresets, presetFor } from "./mcp-presets.ts";
import "./node-warnings.ts";
import { writeFileSync } from "node:fs";
import { checkTrigger } from "./triggers.ts";
import { installService, serviceStatus, uninstallService } from "./service.ts";
import { workflowFromSession } from "./from-session.ts";
import { checkRouted } from "./routed.ts";
import { answerGate, driveRun, EngineError, recover, requestCancel, requestPause, rerunRun, resumeRun, settleCleanups, startRun } from "./engine/engine.ts";
import { QueryError, queryReadonly } from "./store/query.ts";
import { defaultWorkspace, expandDir } from "./paths.ts";
import { addSchedule, setSchedule, approveWorkflow, changeStep, cloneWorkflow, deleteRuns, setStepModel, doctor, ensureMcp, importFile, importUrl, isUrl, listModels, refreshMcp, runDetail, validateFull, workflowCost, openRunFolder } from "./ops.ts";
import { askAboutRun } from "./ask.ts";
import { Store } from "./store/store.ts";
import { TERMINAL_RUN, type RunRow, type Usage } from "./store/types.ts";
import { parseText, toYaml, validateWorkflow } from "./workflow/load.ts";
import { setInputPath } from "./workflow/inputs.ts";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const HELP = `chief — local workflow orchestrator for agent CLIs

Usage: chief <command> [options]        (add --json to any command for machine-readable output)

  doctor                                  check CLIs, database and sandbox
  mcp list [--workflow <name>] [--cached]  the MCP servers your agent CLI has right now, in this folder or the workflow's (chief configures none)
  mcp presets [--adapter <cli>]            recommended MCP servers: the CLI's own command or config snippet for each, printed for you to run (chief runs nothing)
  workflow import <file|https-link> [--approve-sandbox] | export <name> [--format yaml|json] [-o file]
           validate <file|name> | list | approve <name> | rm <name>
           clone <name> [<new-name>]      copy a workflow (not its runs, schedules or approvals)
           cost <name>                    what it costs per run and per step, from its own completed runs
           archive <name> | unarchive <name>   take it out of every list, keep its runs; rm needs no runs
           from-session <session.jsonl> [--import]   Chief bot proposes a workflow from a Claude Code session
  run <workflow> [--input k=v | --input a.b=v]... [--inputs-json <json>] [--warn-usd n] [--max-usd n]
  trigger <workflow>                       check its trigger once and start a run for each new item
  service install | uninstall | status     keep chief serve running at login (a launchd agent)
  runs list [--workflow <name>] [--limit n] [--offset n] | show <id> | tail <id> [--follow]
  runs rerun <id> [--from <step>]         run a run again: a new run of its workflow with the inputs it ran with,
                                          or from a step on, keeping the earlier results of the steps before it
  runs rm <id...>                         delete finished runs and everything recorded for them
  runs open <id>                          open the run's copy of the repository in your editor (setting editor-command)
  runs set-model <run> <step> <model|default>  change a step's model for this run while it is stopped, then resume
  runs set-prompt <run> <step> <text|file>     change a step's prompt for this run while it is stopped, then resume
  runs replay <id> [--node <id>] [--full]  play back everything recorded for a run (prompts, replies, tool calls, errors)
  runs ask <id> "<question>" [--model m]  ask an agent about a run: what went wrong, a summary, what to do next (from the run's record)
  models [--adapter a]                    the models the agent CLI offers
  pause <id> | resume <id> | cancel <id>
  gate list [--all] | show <id> | answer <id> <json> | approve <id> [--value <json>] [--text t] | reject <id> [--text t] | check <id>
  schedule add <workflow> "<cron>" [--inputs-json <json>] [--missed skip|catch-up] | list | set <id> --missed skip|catch-up | rm <id> | enable <id> | disable <id>
  settings get [key] | set <key> <json-value>
  notify [status] | approve | test             the notification command (setting notify-command): approve it once read, send a test event
  db "<sql>" [<database>]                  run one read-only query against chief.db, or another database file inside Chief's directory
  serve [--port n] [--no-open]            start the HTTP server, web UI and scheduler (default port 8080) and open the web UI in your browser
`;

// ── argument parsing ──────────────────────────────────────────────────────

interface Args { _: string[]; flags: Record<string, string | boolean>; multi: Record<string, string[]> }
const BOOLEAN_FLAGS = new Set(["no-load", "import", "json", "follow", "all", "approve-sandbox", "help", "no-open", "cached", "full"]);

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o") { out.flags.out = argv[++i]; continue; }
    if (a === "-h") { out.flags.help = true; continue; }
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
    let val: string | boolean;
    if (eq > 0) val = a.slice(eq + 1);
    else if (BOOLEAN_FLAGS.has(key)) val = true;
    else { val = argv[++i]; if (val === undefined) throw new EngineError(`option --${key} needs a value`); }
    out.flags[key] = val;
    if (typeof val === "string") (out.multi[key] ??= []).push(val);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const asJson = !!args.flags.json;
const out = (text: string) => process.stdout.write(text + "\n");
const emit = (data: unknown, text: () => string) => out(asJson ? JSON.stringify(data, null, 2) : text());

function need(value: string | undefined, what: string): string {
  if (!value) throw new EngineError(`missing ${what}\n\n${HELP}`);
  return value;
}
const num = (value: string | undefined, what: string) => {
  const n = Number(need(value, what));
  if (!Number.isFinite(n)) throw new EngineError(`${what} must be a number`);
  return n;
};
function json(value: string | boolean | undefined, what: string): any {
  if (typeof value !== "string") throw new EngineError(`${what} must be JSON`);
  try { return JSON.parse(value); } catch { throw new EngineError(`${what} is not valid JSON: ${value}`); }
}

function table(rows: (string | number | null | undefined)[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, String(c ?? "").length)));
  return rows.map((r) => r.map((c, i) => String(c ?? "").padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

const usd = (n: number) => `$${n.toFixed(4)}`;

// ── printing ──────────────────────────────────────────────────────────────

function printRun(store: Store, runId: number) {
  const d = runDetail(store, runId);
  emit(d, () => {
    const { run } = d;
    const lines = [
      `run ${run.id}  ${run.workflow_name} v${run.workflow_version}  ${run.status}${run.error ? `  (${run.error})` : ""}`,
      `tokens in ${run.tokens_in}  out ${run.tokens_out}  cost ${usd(run.cost_usd)}${d.budget["max-usd"] ? `  budget ${usd(d.budget["max-usd"])}` : ""}`,
      `${d.messages} messages recorded  (chief runs replay ${run.id})`,
      "",
      table([
        ["NODE", "TYPE", "STATUS", "TRY", "TOKENS IN", "OUT", "COST", "PROMPT~TOK"],
        ...d.node_runs.map((n) => {
          const u = n.usage as Usage | null;
          return [
            `${n.parent_node_run_id && n.phase === "forward" ? "  " : ""}${n.node_id}${n.item_index != null ? `[${n.item_index}]` : ""}${n.phase === "compensate" ? " (compensate)" : ""}`,
            n.node_type, n.status, n.attempt,
            u ? u.input_tokens + u.cache_read_tokens + u.cache_write_tokens : "", u ? u.output_tokens : "", u ? usd(u.cost_usd) : "", n.input?.est_tokens ?? "",
          ];
        }),
      ]),
    ];
    const failed = d.node_runs.filter((n) => n.status === "failed");
    for (const f of failed) lines.push("", `error in ${f.node_id}: ${f.error}`);
    if (failed.length) lines.push(`  ask about it: chief runs ask ${run.id} "what went wrong?"`);
    const waiting = d.gates.filter((g) => g.status === "waiting");
    if (waiting.length) {
      lines.push("", "Waiting gates:");
      for (const g of waiting) lines.push(`  gate ${g.id}  ${g.kind}${g.reason !== "node" ? ` (${g.reason})` : ""}  ${g.node_id ?? ""}  — ${g.payload?.message ?? ""}`, `    answer with: chief gate answer ${g.id} '<json>'   (chief gate show ${g.id} for details)`);
    }
    if (d.side_effects.length) {
      lines.push("", "Side effects:");
      for (const e of d.side_effects) lines.push(`  ${e.kind}  ${e.ref ?? ""}  ${e.url ?? ""}${e.irreversible ? "  [irreversible]" : ""}${e.reverted_at ? "  [reverted]" : ""}`);
    }
    return lines.join("\n");
  });
}

function exitCodeFor(run: RunRow): number {
  return run.status === "failed" ? 1 : run.status === "cancelled" ? 2 : 0;
}

async function waitWhile(store: Store, runId: number, cond: (r: RunRow) => boolean, timeoutMs = 60_000) {
  const t0 = Date.now();
  while (cond(store.getRun(runId)!) && Date.now() - t0 < timeoutMs) await sleep(200);
}

// ── commands ──────────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const [cmd, sub, ...rest] = args._;
  if (!cmd || args.flags.help || cmd === "help") { out(HELP); return 0; }
  const store = new Store();
  recover(store);

  switch (cmd) {
    case "doctor": {
      const d = await doctor(store);
      emit(d, () => [
        `Chief home   ${d.home}`,
        `database     ${d.db.path}  (ok, ${d.db.migrations} migration${d.db.migrations === 1 ? "" : "s"}, latest ${d.db.latest})`,
        `schemas      ${Object.entries(d.db.schemas).map(([s, t]) => `${s} (${(t as any[]).length})`).join(", ")}  — one SQLite file, one schema per feature`,
        `sandbox      ${d.sandbox.available ? `ok (${d.sandbox.backend})` : `unavailable: ${d.sandbox.reason}`}  → check steps ${d.sandbox.script_nodes}`,
        `mcp servers  ${d.mcp_servers} reported by the agent CLIs when last asked (chief mcp list asks again)`,
        "",
        table([["ADAPTER", "FOUND", "VERSION", "MIN", "STATUS"], ...d.adapters.map((a: any) => [a.name + (a.name === d.default_adapter ? " *" : ""), a.found ? "yes" : "no", a.version ?? "-", a.minVersion ?? "-", a.ok ? "ok" : a.note ?? "not ok"])]),
        "",
        d.ok ? "All good." : "Problems:\n" + d.problems.map((p) => `- ${p}`).join("\n"),
      ].join("\n"));
      return d.ok ? 0 : 1;
    }

    case "mcp": {
      if (sub === "list" || !sub) {
        // Servers depend on the folder: cwd, or the --workflow's folder. `--cached` skips re-reading.
        const wf = typeof args.flags.workflow === "string" ? store.getWorkflow(args.flags.workflow) : null;
        if (typeof args.flags.workflow === "string" && !wf) throw new EngineError(`workflow "${args.flags.workflow}" not found`);
        const folder = resolve(wf?.base_dir ?? process.cwd());
        const refreshed = args.flags.cached ? null : await refreshMcp(store, undefined, [folder]);
        const rows = store.mcpServers(undefined, folder);
        emit(rows, () => {
          const lines = [`MCP servers for ${folder}${wf ? ` (the folder of workflow ${wf.name})` : ""}:`, ""];
          lines.push(rows.length
            ? table([["NAME", "ADAPTER", "STATUS", "NAME IN THE CLI"], ...rows.map((s) => [s.name, s.adapter, s.config?.status ?? "", s.config?.cli_name ?? ""])])
            : "The agent CLIs report no MCP servers here.");
          for (const [a, r] of Object.entries(refreshed ?? {})) if (r.error && r.error !== "CLI not installed") lines.push(`${a}: ${r.error}`);
          lines.push("", "These are the servers your agent CLI has. Chief does not configure MCP servers: add, remove or sign in to them in the CLI (for Claude Code: `claude mcp` or the claude.ai connector settings).");
          return lines.join("\n");
        });
        return 0;
      }
      if (sub === "presets") {
        // 21.4: printed, never run: `chief mcp add` stays absent (E0.6-2). The app's Settings › MCP servers adds one.
        const adapter = typeof args.flags.adapter === "string" ? args.flags.adapter : store.getSetting<string>("default-adapter", "claude-code");
        const list = (await listPresets()).map((p) => presetFor(store, adapter, p, process.cwd()));
        emit({ adapter, presets: list }, () => [
          `Recommended MCP servers, for ${adapter}. Chief runs nothing here: ${list.some((p) => p.runnable) ? "run the command yourself, or add one in the app's Settings › MCP servers" : "paste the snippet into the CLI's own configuration"}.`,
          ...list.flatMap((p) => ["", `${p.id} — ${p.name}: ${p.description}`, ...(p.requires ? [`  needs: ${p.requires}`] : []), ...(p.values.length ? [`  you fill in: ${p.values.map((v) => v.label).join(", ")}`] : []),
            ...(p.runnable ? [`  ${p.command}`] : p.snippet!.split("\n").map((l) => `  ${l}`))]),
        ].join("\n"));
        return 0;
      }
      break;
    }

    case "workflow": {
      if (sub === "import") {
        // A link (15.133) or a path on disk.
        const source = need(rest[0], "file or link");
        const approve = !!args.flags["approve-sandbox"];
        const ws = () => expandDir(store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace(), process.cwd());
        const r = isUrl(source) ? await importUrl(store, source, (name) => join(ws(), name), { approve }) : importFile(store, source, { approve });
        emit({ name: r.workflow.name, version: r.workflow.version, warnings: r.warnings, approvals: r.approvals }, () => {
          const lines = [`imported ${r.workflow.name} (version ${r.workflow.version})`, ...r.warnings.map((w) => `warning: ${w}`)];
          const pending = r.approvals.filter((a) => !a.approved);
          if (pending.length) {
            lines.push("", "These steps widen the sandbox and need your approval before the workflow can run:");
            for (const a of pending) lines.push(`  ${a.node_id}: ${a.script}  → ${a.widening}`);
            lines.push(`Review the commands and the scripts they run, then run: chief workflow approve ${r.workflow.name}`);
          }
          return lines.join("\n");
        });
        return 0;
      }
      if (sub === "from-session") {
        // 20.5: a Claude Code session, proposed as a workflow by Chief bot; printed, imported only with --import.
        const ws = () => expandDir(store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace(), process.cwd());
        const r = await workflowFromSession(store, need(rest[0], "session file (.jsonl)"), { import: !!args.flags.import, model: typeof args.flags.model === "string" ? args.flags.model : undefined, baseDirFor: (name) => join(ws(), name) });
        emit(r, () => [
          r.answer,
          ...(r.yaml ? ["", "```yaml", r.yaml.trimEnd(), "```"] : []),
          ...(r.error ? ["", `not proposed: ${r.error}`] : []),
          ...(r.imported ? ["", `imported ${r.imported.workflow.name} (version ${r.imported.workflow.version})`, ...r.imported.warnings.map((w) => `warning: ${w}`)] : r.proposal ? ["", "Not imported: run again with --import, or save the YAML and run chief workflow import."] : []),
        ].join("\n"));
        return r.proposal ? 0 : 1;
      }
      if (sub === "approve") {
        const r = approveWorkflow(store, need(rest[0], "workflow name"));
        emit(r, () => r.length ? r.map((a) => `approved ${a.node_id}: ${a.script}  → ${a.widening}`).join("\n") : "nothing to approve");
        return 0;
      }
      if (sub === "list") {
        // Archived ones are listed with a marker, not hidden: they still own their name (15.2).
        const rows = store.listWorkflows();
        const state = (w: (typeof rows)[number]) => (w.archived_at ? "archived" : "live");
        emit(rows.map((w) => ({ name: w.name, version: w.version, nodes: w.definition.nodes.length, updated_at: w.updated_at, archived: w.archived_at != null })), () =>
          rows.length ? table([["NAME", "VERSION", "NODES", "STATE", "UPDATED"], ...rows.map((w) => [w.name, w.version, w.definition.nodes.length, state(w), w.updated_at])]) : "No workflows. Import one: chief workflow import <file>");
        return 0;
      }
      if (sub === "archive" || sub === "unarchive") {
        const wf = store.getWorkflow(need(rest[0], "workflow name"));
        if (!wf) throw new EngineError(`workflow "${rest[0]}" not found`);
        const on = sub === "archive";
        store.setWorkflowArchived(wf.id, on);
        emit({ name: wf.name, archived: on }, () => on
          ? `archived ${wf.name}: out of every list, its schedules stopped, ${store.countWorkflowRuns(wf.id)} run(s) kept`
          : `unarchived ${wf.name}: it is offered again and its schedules fire again`);
        return 0;
      }
      if (sub === "export") {
        const wf = store.getWorkflow(need(rest[0], "workflow name"));
        if (!wf) throw new EngineError(`workflow "${rest[0]}" not found`);
        const text = args.flags.format === "json" ? JSON.stringify(wf.definition, null, 2) + "\n" : toYaml(wf.definition);
        if (typeof args.flags.out === "string") { writeFileSync(args.flags.out, text); out(`wrote ${args.flags.out}`); } else process.stdout.write(text);
        return 0;
      }
      if (sub === "validate") {
        const target = need(rest[0], "file or workflow name");
        const stored = existsSync(target) ? null : store.getWorkflow(target);
        if (!existsSync(target) && !stored) throw new EngineError(`no file or workflow named "${target}"`);
        let raw: unknown;
        try { raw = stored ? stored.definition : parseText(readFileSync(target, "utf8")); } catch (e: any) { throw new EngineError(`cannot parse ${target}: ${e.message}`); }
        const baseDir = stored ? stored.base_dir ?? process.cwd() : dirname(resolve(target));
        const name = (raw as any)?.name;
        const parsed = validateWorkflow(raw);
        if (parsed.ok) await ensureMcp(store, parsed.workflow!, baseDir, 30_000);
        const v = validateFull(store, raw, baseDir, stored?.id ?? (typeof name === "string" ? store.getWorkflow(name)?.id ?? null : null));
        emit({ ok: v.ok, errors: v.errors, warnings: v.warnings, environment: v.environment, estimates: v.estimates }, () => [
          v.ok ? "valid" : "invalid",
          ...v.errors.map((e) => `error: ${e}`), ...v.warnings.map((w) => `warning: ${w}`),
          ...v.environment.map((e) => `environment: ${e}`),
          ...(v.estimates.length ? ["", "Prompt size estimates (before template expansion):", table([["NODE", "CHARS", "~TOKENS"], ...v.estimates.map((e) => [e.node_id, e.chars, e.est_tokens])])] : []),
        ].join("\n"));
        return v.ok ? 0 : 1;
      }
      if (sub === "cost") {
        // 19.7: from the workflow's own completed runs; nothing is invented for a step that never ran.
        const c = workflowCost(store, need(rest[0], "workflow name"));
        const usd = (n: number) => (c.cost_reported ? "$" + n.toFixed(4) : "—");
        emit(c, () => {
          if (!c.runs) return `${c.workflow} has no completed run yet, so there is nothing to estimate from.`;
          const lines = [`${c.workflow}: ${c.runs} completed run${c.runs === 1 ? "" : "s"}${c.cost_reported ? "" : " (its agent CLI reports tokens, not cost)"}`,
            `per run   median ${usd(c.run!.median_usd)}  range ${usd(c.run!.min_usd)}–${usd(c.run!.max_usd)}  ~${c.run!.median_tokens} tokens`, "", "STEP  RUNS  MEDIAN  RANGE  TOKENS"];
          for (const [id, s] of Object.entries(c.steps)) lines.push(`${id}  ${s.runs}  ${usd(s.median_usd)}  ${usd(s.min_usd)}–${usd(s.max_usd)}  ~${s.median_tokens}`);
          if (c.never_ran.length) lines.push("", `never completed (no figure): ${c.never_ran.join(", ")}`);
          return lines.join("\n");
        });
        return 0;
      }
      if (sub === "clone") {
        const ws = expandDir(store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace(), process.cwd());
        const r = cloneWorkflow(store, need(rest[0], "workflow name"), { name: rest[1], workspace: ws });
        emit({ name: r.workflow.name, version: r.workflow.version, base_dir: r.workflow.base_dir, from: r.from, approvals: r.approvals }, () => [
          `cloned ${r.from} as ${r.workflow.name} (v${r.workflow.version}), working directory ${r.workflow.base_dir}`,
          ...(r.approvals.some((a) => !a.approved) ? [`scripts that widen the sandbox need approving again: chief workflow approve ${r.workflow.name}`] : []),
        ].join("\n"));
        return 0;
      }
      if (sub === "rm") {
        const wf = store.getWorkflow(need(rest[0], "workflow name"));
        if (!wf) throw new EngineError(`workflow "${rest[0]}" not found`);
        if (store.workflowHasRuns(wf.id)) throw new EngineError(`workflow "${wf.name}" has runs, and a run is kept in full: archive it instead (chief workflow archive ${wf.name})`);
        store.deleteWorkflow(wf.id);
        emit({ ok: true }, () => `removed ${wf.name}`);
        return 0;
      }
      break;
    }

    case "service": {
      // 20.4: keep `chief serve` running at login, for schedules, triggers, waits and routed gates.
      const load = !args.flags["no-load"];
      if (sub === "install") {
        const r = await installService({ load });
        emit(r, () => [`installed ${r.file}`, ...r.ran, "chief serve now starts at login and restarts if it stops; do not run the desktop app's server at the same time."].join("\n"));
        return 0;
      }
      if (sub === "uninstall") {
        const r = await uninstallService({ load });
        emit(r, () => [r.removed ? `removed ${r.file}` : `${r.file} was not installed`, ...r.ran].join("\n"));
        return 0;
      }
      if (sub === "status" || !sub) {
        const r = serviceStatus();
        emit(r, () => r.installed ? `installed: ${r.file}` : `not installed (would be ${r.file})`);
        return 0;
      }
      throw new EngineError(`unknown service command: ${sub} (install, uninstall or status)`);
    }

    case "trigger": {
      // 20.1: check a workflow's trigger once, start a run for each new item, and drive them.
      const r = await checkTrigger(store, need(sub, "workflow name"));
      for (const id of r.started) await driveRun(store, id);
      emit(r, () => [
        `${r.workflow}: ${r.items} item${r.items === 1 ? "" : "s"}, ${r.started.length} new${r.started.length ? ` (runs ${r.started.join(", ")})` : ""}, ${r.already} already started`,
        ...(r.error ? [`error: ${r.error}`] : []),
      ].join("\n"));
      return r.error && !r.started.length ? 1 : 0;
    }

    case "run": {
      const inputs: Record<string, unknown> = args.flags["inputs-json"] ? json(args.flags["inputs-json"], "--inputs-json") : {};
      for (const kv of args.multi.input ?? []) {
        const i = kv.indexOf("=");
        if (i < 1) throw new EngineError(`--input expects key=value, got "${kv}"`);
        const raw = kv.slice(i + 1);
        let value: unknown;
        try { value = JSON.parse(raw); } catch { value = raw; }
        // A dotted name sets a nested value: --input params.prlink=https://…
        setInputPath(inputs, kv.slice(0, i), value);
      }
      const budget: any = {};
      if (args.flags["warn-usd"]) budget["warn-usd"] = num(String(args.flags["warn-usd"]), "--warn-usd");
      if (args.flags["max-usd"]) budget["max-usd"] = num(String(args.flags["max-usd"]), "--max-usd");
      const target = store.getWorkflow(need(sub, "workflow name"));
      if (target?.base_dir) { try { mkdirSync(target.base_dir, { recursive: true }); } catch { /* reported by the run if it matters */ } }
      if (target) await ensureMcp(store, target.definition, target.base_dir ?? process.cwd());
      // 21.2: past the workflow's `max-concurrent`, wait here for a slot (a run waiting at a gate keeps its slot).
      const limit = Number((target?.definition as any)?.["max-concurrent"]) || 0;
      if (target && limit > 0) {
        let told = false;
        for (let open = store.openRuns(target.id); open.length >= limit; open = store.openRuns(target.id)) {
          if (!told && !asJson) out(`waiting for a slot: ${target.name} allows ${limit} run${limit === 1 ? "" : "s"} at a time, and ${open.map((i) => `run #${i}`).join(", ")} ${open.length === 1 ? "is" : "are"} still open`);
          told = true;
          await new Promise((r) => setTimeout(r, Number(process.env.CHIEF_SLOT_POLL_MS) || 1000));
        }
      }
      const run = startRun(store, need(sub, "workflow name"), inputs, budget);
      if (!asJson) out(`started run ${run.id}`);
      const done = await driveRun(store, run.id);
      printRun(store, run.id);
      return exitCodeFor(done);
    }

    case "runs": {
      if (sub === "list" || !sub) {
        const only = typeof args.flags.workflow === "string" ? store.getWorkflow(args.flags.workflow) : null;
        if (typeof args.flags.workflow === "string" && !only) throw new EngineError(`workflow "${args.flags.workflow}" not found`);
        const limit = typeof args.flags.limit === "string" ? num(args.flags.limit, "--limit") : 50;
        const offset = typeof args.flags.offset === "string" ? num(args.flags.offset, "--offset") : 0;
        const rows = store.listRuns(limit, only?.id, offset);
        const total = store.countRuns(only?.id);
        const range = rows.length ? `Runs ${offset + 1}–${offset + rows.length} of ${total}.` : `No runs here: there are ${total} in all.`;
        emit(rows.map(({ definition: _d, ...r }) => r), () => !total ? "No runs yet." : rows.length
          ? `${table([["ID", "WORKFLOW", "STATUS", "COST", "CREATED"], ...rows.map((r) => [r.id, r.workflow_name, r.status, usd(r.cost_usd), r.created_at])])}\n\n${range}${offset + rows.length < total ? ` Next: --offset ${offset + rows.length}` : ""}`
          : range);
        return 0;
      }
      if (sub === "set-model") {
        const runId = num(rest[0], "run id");
        const model = need(rest[2], "model (or default)");
        const r = setStepModel(store, runId, need(rest[1], "step id"), model === "default" ? null : model);
        emit({ node_id: r.node_id, from: r.from, to: r.to, changed: r.changed }, () => r.changed
          ? `run ${runId}: step ${r.node_id} now uses ${r.to ?? "the CLI's default model"} (was ${r.from ?? "the CLI's default"}). Continue with: chief resume ${runId}`
          : `run ${runId}: step ${r.node_id} already uses ${r.to ?? "the CLI's default model"}`);
        return 0;
      }
      if (sub === "ask") {
        const runId = num(rest[0], "run id");
        const question = need(rest.slice(1).join(" ").trim(), 'question: chief runs ask <id> "what went wrong?"');
        const r = await askAboutRun(store, runId, { question, model: typeof args.flags.model === "string" ? args.flags.model : undefined });
        emit(r, () => `${r.answer}\n\n(${r.adapter}${r.model ? ` · ${r.model}` : ""} · ${usd(r.cost_usd)}${r.resumed ? " · the conversation continued" : ""})`);
        return 0;
      }
      if (sub === "rerun") {
        const old = store.getRun(num(rest[0], "run id"));
        if (!old) throw new EngineError(`run ${rest[0]} not found`);
        const target = store.getWorkflow(old.workflow_id);
        if (target?.base_dir) { try { mkdirSync(target.base_dir, { recursive: true }); } catch { /* reported by the run if it matters */ } }
        if (target) await ensureMcp(store, target.definition, target.base_dir ?? process.cwd());
        // `--from <step>` (15.117) arrives in `flags`, never in `rest`.
        const from = typeof args.flags.from === "string" ? args.flags.from.trim() || null : null;
        const run = rerunRun(store, old.id, from);
        if (!asJson) out(from ? `started run ${run.id} (run ${old.id} again, from step "${from}")` : `started run ${run.id} (run ${old.id} again)`);
        const done = await driveRun(store, run.id);
        printRun(store, run.id);
        return exitCodeFor(done);
      }
      if (sub === "set-prompt") {
        const runId = num(rest[0], "run id");
        const given = need(rest[2], "prompt (text, or a file holding it)");
        const text = existsSync(given) ? readFileSync(given, "utf8") : given;
        const r = changeStep(store, runId, need(rest[1], "step id"), { prompt: text });
        emit({ node_id: r.node_id, changed: r.changed, restarted: r.restarted }, () => r.changed
          ? `run ${runId}: step ${r.node_id} has a new prompt (${text.length} characters)${r.restarted ? "; it starts again from the beginning" : ""}. Continue with: chief resume ${runId}`
          : `run ${runId}: step ${r.node_id} already has this prompt`);
        return 0;
      }
      if (sub === "open") {
        // 20.6: open the run's copy of the repository in the editor; what is changed there is told to the step on resume.
        const r = await openRunFolder(store, num(need(rest[0], "run id"), "run id"));
        emit(r, () => `opened ${r.dir} with ${r.with}; change what you need, then: chief resume ${rest[0]}`);
        return 0;
      }
      if (sub === "rm") {
        if (!rest.length) throw new EngineError("give the ids of the runs to delete: chief runs rm <id...>");
        const r = deleteRuns(store, rest.map((x) => num(x, "run id")));
        emit(r, () => `deleted run${r.deleted.length === 1 ? "" : "s"} ${r.deleted.join(", ")} and everything recorded for ${r.deleted.length === 1 ? "it" : "them"}`);
        return 0;
      }
      if (sub === "show") { printRun(store, num(rest[0], "run id")); return 0; }
      if (sub === "replay") {
        // Plays back the stored record; nothing is executed.
        const id = num(rest[0], "run id");
        const run = store.getRun(id);
        if (!run) throw new EngineError(`run ${id} not found`);
        const msgs = store.messages(id, { nodeId: typeof args.flags.node === "string" ? args.flags.node : undefined });
        const limit = args.flags.full ? Infinity : 4000;
        const who: Record<string, string> = { in: "→ to worker", out: "← from worker", user: "● you", system: "· Chief" };
        emit(msgs, () => {
          const wf = store.getWorkflow(run.workflow_id);
          const lines = [`Replay of run ${id} (${wf?.name ?? "?"} v${run.workflow_version}, ${run.status}): ${msgs.length} recorded messages${args.flags.node ? ` for node ${args.flags.node}` : ""}`];
          for (const m of msgs) {
            const head = `#${m.id}  ${m.ts.slice(11, 19)}  ${who[m.direction] ?? m.direction}  ${m.kind}${m.node_id ? `  [${m.node_id}${m.node_run_id ? ` #${m.node_run_id}` : ""}]` : ""}${m.meta?.name ? `  ${m.meta.name}` : ""}${m.meta?.is_error ? "  (error)" : ""}`;
            lines.push("", `── ${head} ${"─".repeat(Math.max(3, 96 - head.length))}`);
            if (m.content) lines.push(m.content.length > limit ? `${m.content.slice(0, limit)}\n… [${m.content.length - limit} more characters; add --full]` : m.content);
          }
          return lines.join("\n");
        });
        return 0;
      }
      if (sub === "tail") {
        const id = num(rest[0], "run id");
        if (!store.getRun(id)) throw new EngineError(`run ${id} not found`);
        let after = 0;
        for (;;) {
          const evs = store.events(id, after);
          for (const e of evs) { after = e.id; out(asJson ? JSON.stringify(e) : `${e.ts}  ${e.type}  ${JSON.stringify(e.payload)}`); }
          if (!args.flags.follow) break;
          const run = store.getRun(id)!;
          if (!evs.length && (TERMINAL_RUN.includes(run.status) || ["waiting_gate", "paused", "interrupted"].includes(run.status))) break;
          await sleep(300);
        }
        return 0;
      }
      break;
    }

    case "pause": {
      const id = num(sub, "run id");
      requestPause(store, id);
      await waitWhile(store, id, (r) => r.status === "running");
      const run = store.getRun(id)!;
      emit({ id, status: run.status }, () => `run ${id} is ${run.status}`);
      return 0;
    }

    case "resume": {
      const id = num(sub, "run id");
      // Read the servers again: a resume often follows a fixed connection.
      const before = store.getRun(id);
      if (before) await ensureMcp(store, before.definition, before.base_dir ?? process.cwd());
      const { retryFailed } = resumeRun(store, id);
      const done = await driveRun(store, id, { retryFailed });
      printRun(store, id);
      return exitCodeFor(done);
    }

    case "cancel": {
      const id = num(sub, "run id");
      requestCancel(store, id);
      await waitWhile(store, id, (r) => r.status === "running");
      // Cancelling a parked run starts its worktree removal here; the process must not exit before it is done (18.8).
      await settleCleanups();
      const run = store.getRun(id)!;
      emit({ id, status: run.status }, () => `run ${id} is ${run.status}`);
      return 0;
    }

    case "gate": {
      if (sub === "list" || !sub) {
        const rows = store.gates(args.flags.all ? {} : { status: "waiting" });
        emit(rows, () => rows.length ? table([["ID", "RUN", "NODE", "KIND", "REASON", "STATUS", "MESSAGE"], ...rows.map((g) => [g.id, g.run_id, g.node_id, g.kind, g.reason, g.status, String(g.payload?.message ?? "").slice(0, 70)])]) : "No gates waiting.");
        return 0;
      }
      const id = num(rest[0], "gate id");
      if (sub === "check") {
        // 20.2: look once whether a gate answered elsewhere has its approvers' decision.
        const r = await checkRouted(store, id);
        const g = store.getGate(id)!;
        if (r.drive) await driveRun(store, g.run_id);
        emit({ ...r, gate: id, status: store.getGate(id)!.status }, () => r.answered ? `gate ${id} answered: ${g.answer?.decision ?? store.getGate(id)!.answer?.decision} by ${store.getGate(id)!.answer?.by ?? "?"}` : `gate ${id}: no decision yet${r.approved.length ? ` (approved so far: ${r.approved.join(", ")})` : ""}${r.error ? `\nerror: ${r.error}` : ""}`);
        return 0;
      }
      if (sub === "show") {
        const g = store.getGate(id);
        if (!g) throw new EngineError(`gate ${id} not found`);
        emit(g, () => {
          const lines = [`gate ${g.id}  run ${g.run_id}  ${g.kind} (${g.reason})  ${g.status}`, g.payload?.message ?? ""];
          if (g.kind === "ask") {
            if (g.payload.description) lines.push(g.payload.description);
            const example: Record<string, unknown> = {};
            for (const f of g.payload.fields) {
              lines.push("", `${f.id}${f.required ? " (required)" : ""}: ${f.label}  [${f.type}]`);
              (f.options ?? []).forEach((o: any, i: number) => lines.push(`  [${i}] ${o.label}${o.detail ? `  — ${o.detail}` : ""}`));
              example[f.id] = f.type === "choose-many" ? [0] : f.type === "choose-one" ? 0 : f.type === "yes-no" ? true : "...";
            }
            lines.push("", `answer: chief gate answer ${g.id} '${JSON.stringify({ values: example })}'   (options are given by their number)`);
          } else if (g.kind === "select") {
            lines.push("", ...g.payload.items.map((it: any, i: number) => `  [${i}] ${it?.priority ? it.priority + " " : ""}${it?.title ?? JSON.stringify(it)}${it?.kind ? `  (${it.kind})` : ""}`), "",
              `modes: ${g.payload.modes.join(", ")}`,
              `answer: chief gate answer ${g.id} '{"mode":"one-by-one","selected":[0]}'   or '{"mode":"all"}'   or '{"mode":"by-priority","priority":"P1"}'`);
          } else if (g.kind === "approve") {
            lines.push("", typeof g.payload.value === "string" ? g.payload.value : JSON.stringify(g.payload.value, null, 2), "", `answer: chief gate approve ${g.id} [--value '<edited json>'] [--text "..."]   or   chief gate reject ${g.id}`);
          } else {
            lines.push("", typeof g.payload.summary === "string" ? g.payload.summary : JSON.stringify(g.payload.summary, null, 2), "",
              `answer: chief gate answer ${g.id} '{"text":"...",${g.payload.options?.length ? `"option":"${g.payload.options[0]}"` : ""}}'${g.payload.options?.length ? `   options: ${g.payload.options.join(", ")}` : ""}`);
          }
          return lines.join("\n");
        });
        return 0;
      }
      let answer: any;
      if (sub === "answer") answer = json(rest[1], "answer");
      else if (sub === "approve" || sub === "reject") {
        answer = { decision: sub };
        if (args.flags.value !== undefined) { try { answer.value = JSON.parse(String(args.flags.value)); } catch { answer.value = String(args.flags.value); } }
        if (typeof args.flags.text === "string") answer.text = args.flags.text;
      } else break;
      const { gate, drive } = answerGate(store, id, answer);
      if (!asJson) out(`gate ${id} answered`);
      if (drive) await driveRun(store, gate.run_id);
      else await sleep(100);
      printRun(store, gate.run_id);
      return exitCodeFor(store.getRun(gate.run_id)!);
    }

    case "models": {
      const adapter = typeof args.flags.adapter === "string" ? args.flags.adapter : store.getSetting<string>("default-adapter", "claude-code");
      const r = await listModels(store, adapter, true);
      emit(r, () => [
        r.models.length ? table([["MODEL", "NAME", "DESCRIPTION"], ...r.models.map((m) => [m.value, m.label, m.description ?? ""])]) : `${adapter} offers no models to choose from.`,
        ...(r.note ? ["", r.note] : []),
      ].join("\n"));
      return 0;
    }

    case "schedule": {
      if (sub === "list" || !sub) {
        const rows = store.schedules();
        emit(rows, () => rows.length ? table([["ID", "WORKFLOW", "CRON", "ENABLED", "MISSED", "LAST RUN"], ...rows.map((s) => [s.id, s.workflow_name, s.cron, s.enabled ? "yes" : "no", s.missed, s.last_run_at ?? "never"])]) + "\n\nSchedules fire only while `chief serve` is running. One with `missed: catch-up` runs once, when it is back, for the latest time it missed." : "No schedules.");
        return 0;
      }
      if (sub === "add") {
        const row = addSchedule(store, need(rest[0], "workflow name"), need(rest[1], "cron expression"), args.flags["inputs-json"] ? json(args.flags["inputs-json"], "--inputs-json") : {}, args.flags.missed);
        emit(row, () => `schedule ${row.id} added: ${rest[0]} at "${row.cron}" (fires while \`chief serve\` is running)`);
        return 0;
      }
      if (sub === "rm") {
        const sid = num(rest[0], "schedule id");
        if (!store.removeSchedule(sid)) throw new EngineError(`schedule ${sid} not found`);
        emit({ ok: true }, () => `schedule ${sid} removed`);
        return 0;
      }
      if (sub === "set") {
        // 21.1: only `--missed` for now; cron and inputs change in Schedules or through the API.
        const sid = num(rest[0], "schedule id");
        if (args.flags.missed === undefined) throw new EngineError("say what to change: --missed skip|catch-up");
        const row = setSchedule(store, sid, { missed: args.flags.missed });
        emit(row, () => `schedule ${sid}: missed ${row.missed}`);
        return 0;
      }
      if (sub === "enable" || sub === "disable") {
        const sid = num(rest[0], "schedule id");
        store.setScheduleEnabled(sid, sub === "enable");
        emit({ ok: true }, () => `schedule ${sid} ${sub}d`);
        return 0;
      }
      break;
    }

    case "notify": {
      // 21.3: the notification command's state, its approval, and a test event.
      if (sub === "status" || !sub) {
        const st = notifyState(store);
        emit(st, () => st.command
          ? [`notify-command: ${st.command}`, `runs in: ${st.folder}`, `sandbox: ${st.network ? "network" : "no network"}${st.env.length ? `, env ${st.env.join(", ")}` : ""}`, `summary: ${st.summary ? "sent" : "not sent"}`, st.widened ? (st.approved ? "approved" : "not approved: it widens the sandbox; run `chief notify approve` once you have read it") : "default sandbox: no approval needed"].join("\n")
          : "No notify-command. Set one with: chief settings set notify-command '<command>'");
        return 0;
      }
      if (sub === "approve") {
        const st = approveNotify(store);
        emit(st, () => `approved: ${st.command}`);
        return 0;
      }
      if (sub === "test") {
        const r = await testNotify(store);
        emit(r, () => r.ok ? `delivered: the command exited 0${r.output ? `\n${r.output}` : ""}` : `not delivered: ${r.error}`);
        return r.ok ? 0 : 1;
      }
      break;
    }

    case "db": {
      const sql = need(sub, 'SQL: chief db "<sql>" [<database>]');
      try {
        const result = queryReadonly(sql, rest[0]);
        emit(result, () => {
          if (!result.rows.length) return result.columns.length ? `(no rows)\n${result.columns.join("  ")}` : "(no rows)";
          const shown = table([result.columns, ...result.rows.map((r) => result.columns.map((c) => r[c] ?? ""))]);
          return result.truncated ? `${shown}\n… only the first ${result.rows.length} rows are shown` : shown;
        });
      } catch (e) {
        throw new EngineError(e instanceof QueryError ? e.message : e instanceof Error ? e.message : String(e));
      }
      return 0;
    }

    case "settings": {
      if (sub === "get" || !sub) {
        const data = rest[0] ? store.getSetting(rest[0], null) : store.allSettings();
        emit(data, () => JSON.stringify(data, null, 2));
        return 0;
      }
      if (sub === "set") {
        const key = need(rest[0], "key");
        if (PROTECTED_SETTINGS.has(key)) throw new EngineError(`${key} is set only by approving: run \`chief notify approve\` after reading the command`);
        let value: unknown = need(rest[1], "value");
        try { value = JSON.parse(String(value)); } catch { /* keep as string */ }
        store.setSetting(key, value);
        emit({ [key]: value }, () => `${key} = ${JSON.stringify(value)}`);
        return 0;
      }
      break;
    }
  }
  if (cmd === "serve") {
    const { serve } = await import("./server/serve.ts");
    await serve(store, args.flags.port !== undefined ? num(String(args.flags.port), "--port") : 8080, { open: !args.flags["no-open"] });
    await new Promise(() => {}); // until interrupted
  }
  throw new EngineError(`unknown command: ${args._.join(" ")}\n\n${HELP}`);
}

/**
 * 18.15: exit only once what was printed has reached the pipe. `process.exit` drops whatever a pipe has not taken yet,
 * so `chief runs show <id> --json | …` was cut at 64 KiB for a long run. Writes are ordered: an empty write's callback
 * runs after everything written before it.
 */
function exitAfterFlush(code: number): void {
  let pending = 2;
  const done = () => { if (--pending === 0) process.exit(code); };
  process.stdout.write("", done);
  process.stderr.write("", done);
}

main().then(
  // 21.3: a notification a run sent is let finish (each has its own time-out) before the process goes.
  async (code) => { await flushNotifyCommands(); exitAfterFlush(code); },
  (e) => {
    const message = e instanceof EngineError ? e.message : e?.stack ?? String(e);
    if (asJson) process.stdout.write(JSON.stringify({ error: e?.message ?? String(e) }) + "\n");
    else process.stderr.write(`chief: ${message}\n`);
    exitAfterFlush(e instanceof EngineError ? 1 : 70);
  },
);
