import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { adapterBin, availableAdapters, getAdapter, unknownAdapter } from "./adapters/index.ts";
import { detectProviders, enabledProviders, providerLocated } from "./providers.ts";
import { concurrencyBlock, describeWidening, EngineError, preflight, workFolder } from "./engine/engine.ts";
import { allowedFor, allowFor, offerFor, refusalText, switchFor, WORDS } from "./access.ts";
import { agentLabel, fixFor, signInCommand, type Fix, type StepFailure } from "./agent-errors.ts";
import { BACKUP_MODEL, defaultModel, modelFor, movedTo, recentModels, type ModelRef } from "./model-checks.ts";
import { removeWorktree } from "./worktree.ts";
import { widenedScripts } from "./engine/runners.ts";
import { effectiveBudget } from "./engine/context.ts";
import { log } from "./log.ts";
import { agentFolder, chiefHome, dbPath, defaultWorkspace } from "./paths.ts";
import { sandboxStatus } from "./sandbox/sandbox.ts";
import type { ModelChoice } from "./adapters/types.ts";
import type { Store } from "./store/store.ts";
import { TERMINAL_RUN, type WorkflowRow } from "./store/types.ts";
import { executableNodes, leafSteps, parseText, validateWorkflow } from "./workflow/load.ts";
import type { Workflow } from "./workflow/schema.ts";
import { estimateTokens } from "./workflow/template.ts";
import { mergeInputs, missingInputs, missingInputsMessage, missingRequired, requiredFieldsMessage, describeInputs, inputAnswered, unansweredInputs } from "./workflow/inputs.ts";
import { parseCron } from "./util/cron.ts";

/** Operations shared by the CLI and the HTTP server. */

export interface PendingApproval { key: string; node_id: string; script: string; widening: string; approved: boolean; missing: boolean }

export function pendingApprovals(store: Store, wf: WorkflowRow): PendingApproval[] {
  return widenedScripts(wf.definition, wf.base_dir ?? process.cwd()).map((w) => ({
    key: w.key, node_id: w.nodeId, script: w.path, widening: describeWidening(w.sandbox),
    approved: !!w.hash && store.getApproval(wf.id, w.key) === w.hash, missing: !w.hash,
  }));
}

/** Approval is tied to the script's hash. */
export function approveWorkflow(store: Store, name: string): PendingApproval[] {
  const wf = store.getWorkflow(name);
  if (!wf) throw new EngineError(`workflow "${name}" not found`);
  for (const w of widenedScripts(wf.definition, wf.base_dir ?? process.cwd())) {
    if (!w.hash) throw new EngineError(`node "${w.nodeId}": script not found: ${w.path}`);
    store.setApproval(wf.id, w.key, w.hash);
  }
  return pendingApprovals(store, wf);
}

export interface SaveResult { workflow: WorkflowRow; warnings: string[]; approvals: PendingApproval[] }

/** Throws an EngineError listing every problem when invalid. */
export function saveDefinition(store: Store, raw: unknown, baseDir: string | null, opts: { approve?: boolean; autosave?: boolean; renameFrom?: string } = {}): SaveResult {
  const v = validateWorkflow(raw);
  if (!v.ok) throw new EngineError(`invalid workflow:\n- ${v.errors.join("\n- ")}`);
  const name = v.workflow!.name;
  // A rename keeps the workflow's identity (runs, schedules, approvals).
  if (opts.renameFrom && opts.renameFrom !== name) {
    const from = store.getWorkflow(opts.renameFrom);
    if (from) {
      if (store.getWorkflow(name)) throw new EngineError(`a workflow named "${name}" already exists; choose another name`);
      store.renameWorkflow(from.id, name);
    }
  }
  const existing = store.getWorkflow(name);
  const workflow = store.saveWorkflow(name, v.workflow, baseDir ?? existing?.base_dir ?? null, opts.autosave ? "autosave" : "version");
  if (opts.approve) approveWorkflow(store, workflow.name);
  return { workflow, warnings: v.warnings, approvals: pendingApprovals(store, workflow) };
}

/**
 * Copies as a new workflow at version 1, without runs, schedules or script approvals. A workflow in its default folder
 * gives the copy its own default folder; one with a chosen folder keeps it (its scripts and local MCP servers are there).
 */
export function cloneWorkflow(store: Store, source: string, opts: { name?: string; workspace: string }): SaveResult & { from: string } {
  const src = store.getWorkflow(source);
  if (!src) throw new EngineError(`workflow "${source}" not found`);
  let name = (opts.name ?? "").trim();
  if (name) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new EngineError(`"${name}" is not a valid workflow name: use lower-case letters, digits and dashes`);
    if (store.getWorkflow(name)) throw new ConflictError(`a workflow named "${name}" already exists; choose another name`);
  } else {
    name = `${src.name}-copy`;
    for (let i = 2; store.getWorkflow(name); i++) name = `${src.name}-copy-${i}`;
  }
  const workspace = resolve(opts.workspace);
  const ownFolder = !!src.base_dir && resolve(src.base_dir) !== join(workspace, src.name);
  const baseDir = ownFolder ? src.base_dir! : join(workspace, name);
  const r = saveDefinition(store, { ...src.definition, name }, baseDir);
  return { ...r, from: src.name };
}

/** The predefined workflow templates (15.133). */
export const TEMPLATES_REPO = "https://github.com/ccwukong/chief-workflow-templates";
const MAX_WORKFLOW_BYTES = 1024 * 1024;

export const isUrl = (source: string) => /^https?:\/\//i.test(source.trim());

/**
 * A workflow file behind a link (15.133); a GitHub blob link is turned into its raw file. https only (http on loopback),
 * at most 1 MB, 15 s. Returns the text without saving it.
 */
export async function fetchWorkflowText(source: string): Promise<{ text: string; url: string }> {
  let url: URL;
  try { url = new URL(source.trim()); } catch { throw new EngineError(`not a link: ${source}`); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new EngineError("only https links can be imported");
  const blob = url.hostname === "github.com" ? url.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/) : null;
  if (blob) url = new URL(`https://raw.githubusercontent.com/${blob[1]}/${blob[2]}/${blob[3]}`);
  let res: Response;
  try { res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) }); } catch (e: any) {
    throw new EngineError(`cannot fetch ${url.href}: ${e?.name === "TimeoutError" ? "no answer within 15 s" : e?.cause?.message ?? e?.message ?? e}`);
  }
  if (!res.ok) throw new EngineError(`cannot fetch ${url.href}: HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_WORKFLOW_BYTES) throw new EngineError(`${url.href} is larger than 1 MB: not a workflow file`);
  const text = await res.text();
  if (text.length > MAX_WORKFLOW_BYTES) throw new EngineError(`${url.href} is larger than 1 MB: not a workflow file`);
  if (/^\s*<(!doctype|html)/i.test(text)) throw new EngineError(`${url.href} is a web page, not a workflow file: use the file's raw link`);
  return { text, url: url.href };
}

/** `<Category>/<name>` from the folder or any GitHub link into it: tree, blob or raw (15.135). */
export function templateFolder(input: string): string {
  let s = input.trim().replace(/[?#].*$/, "");
  const link = s.match(/^https?:\/\/(?:github\.com\/ccwukong\/chief-workflow-templates\/(?:tree|blob)\/[^/]+|raw\.githubusercontent\.com\/ccwukong\/chief-workflow-templates\/[^/]+)\/(.*)$/i);
  if (link) s = link[1];
  s = s.replace(/^\/+|\/+$/g, "").replace(/\/([^/]+)\/\1\.ya?ml$/i, "/$1");
  if (!/^[A-Za-z][A-Za-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(s)) throw new EngineError(`"${input.trim()}" is not a template folder: write it as <Category>/<template>, for example Education/study-plan`);
  return s;
}

/** Read from the repo's `main` branch; `CHIEF_TEMPLATES_RAW` points elsewhere (a local copy, the e2e file server). */
export async function fetchTemplate(input: string): Promise<{ text: string; url: string; folder: string }> {
  const folder = templateFolder(input);
  const base = (process.env.CHIEF_TEMPLATES_RAW || "https://raw.githubusercontent.com/ccwukong/chief-workflow-templates/main").replace(/\/+$/, "");
  const name = folder.split("/")[1];
  try { return { ...(await fetchWorkflowText(`${base}/${folder}/${name}.yaml`)), folder }; } catch (e: any) {
    if (/HTTP 404/.test(e?.message ?? "")) throw new EngineError(`there is no template "${folder}" in the templates repository: check the category and the folder name`);
    throw e;
  }
}

export interface TemplateEntry { category: string; name: string; folder: string; description: string }
let templateList: { at: number; base: string; list: TemplateEntry[] } | null = null;

/**
 * Templates by category (17.14), from the repo's generated `index.json` via the raw address (no GitHub API, no token),
 * cached five minutes. A repo without an index is read from its README table instead.
 */
export async function listTemplates(): Promise<TemplateEntry[]> {
  const base = (process.env.CHIEF_TEMPLATES_RAW || "https://raw.githubusercontent.com/ccwukong/chief-workflow-templates/main").replace(/\/+$/, "");
  if (templateList && templateList.base === base && Date.now() - templateList.at < 5 * 60_000) return templateList.list;
  const list: TemplateEntry[] = [];
  const ok = (name: unknown, folder: unknown) => typeof name === "string" && typeof folder === "string" && /^[A-Za-z][A-Za-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(folder) && folder.endsWith(`/${name}`);
  let indexed = false;
  try {
    const index = JSON.parse((await fetchWorkflowText(`${base}/index.json`)).text);
    for (const c of Array.isArray(index?.categories) ? index.categories : []) {
      for (const t of Array.isArray(c?.templates) ? c.templates : []) {
        if (ok(t?.name, t?.folder)) list.push({ category: String(c.name ?? t.folder.split("/")[0]), name: t.name, folder: t.folder, description: String(t.description ?? "") });
      }
    }
    indexed = true;
  } catch (e: any) {
    if (!/HTTP 404/.test(e?.message ?? "")) throw e instanceof SyntaxError ? new EngineError("the templates repository's index.json is not valid JSON") : e;
  }
  if (!indexed) {
    const { text } = await fetchWorkflowText(`${base}/README.md`);
    for (const line of text.split("\n")) {
      const m = line.match(/^\|\s*([^|]+?)\s*\|\s*\[([a-z0-9][a-z0-9-]*)\]\(([A-Za-z][A-Za-z0-9-]*\/[a-z0-9][a-z0-9-]*)\/?\)\s*\|\s*(.*?)\s*\|\s*$/);
      if (m && ok(m[2], m[3])) list.push({ category: m[1], name: m[2], folder: m[3], description: m[4] });
    }
  }
  if (!list.length) throw new EngineError("the templates repository lists no templates");
  templateList = { at: Date.now(), base, list };
  return list;
}

/** Like `importFile`, from a link; the folder is the workspace's. */
export async function importUrl(store: Store, source: string, baseDirFor: (name: string) => string, opts: { approve?: boolean } = {}): Promise<SaveResult> {
  const { text, url } = await fetchWorkflowText(source);
  let raw: unknown;
  try { raw = parseText(text); } catch (e: any) { throw new EngineError(`cannot parse ${url}: ${e.message}`); }
  const name = (raw as any)?.name;
  const existing = typeof name === "string" ? store.getWorkflow(name) : null;
  return saveDefinition(store, raw, existing?.base_dir ?? (typeof name === "string" ? baseDirFor(name) : null), opts);
}

export function importFile(store: Store, file: string, opts: { approve?: boolean } = {}): SaveResult {
  const path = resolve(file);
  if (!existsSync(path)) throw new EngineError(`file not found: ${path}`);
  let raw: unknown;
  try { raw = parseText(readFileSync(path, "utf8")); } catch (e: any) { throw new EngineError(`cannot parse ${file}: ${e.message}`); }
  return saveDefinition(store, raw, dirname(path), opts);
}

/** Static prompt-size estimate per agent node (templates unexpanded), shown before a run. */
export function promptEstimates(wf: Workflow): { node_id: string; chars: number; est_tokens: number }[] {
  return executableNodes(wf).filter((x) => x.node.type === "agent").map(({ top, node }) => ({ node_id: top.id, chars: node.prompt.length, est_tokens: estimateTokens(node.prompt) }));
}

export function validateFull(store: Store, raw: unknown, baseDir: string, workflowId: number | null) {
  const v = validateWorkflow(raw);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings, environment: [] as string[], estimates: [] as ReturnType<typeof promptEstimates> };
  const pre = preflight(store, v.workflow!, baseDir, workflowId);
  return { ok: true, errors: [] as string[], warnings: v.warnings, environment: pre.errors, estimates: promptEstimates(v.workflow!), workflow: v.workflow };
}

/** That folder, or the nearest existing one above it (nothing is created). */
function existingDir(dir: string): string {
  let d = resolve(dir);
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  return d;
}

/**
 * Caches what each CLI reports, per folder: a CLI's servers depend on where it runs (local scope, `.mcp.json`).
 * chief has no MCP configuration of its own.
 */
export async function refreshMcp(store: Store, adapters: string[] = availableAdapters(), folders: string[] = [process.cwd()]) {
  const result: Record<string, { count: number; error?: string; folders: Record<string, number> }> = {};
  const where = [...new Set(folders.map((f) => resolve(f)))];
  for (const name of adapters) {
    const r: { count: number; error?: string; folders: Record<string, number> } = (result[name] = { count: 0, folders: {} });
    try {
      const adapter = getAdapter(store, name);
      const info = await adapter.info();
      if (!info.found) { for (const f of where) store.replaceMcpServers(name, f, []); r.error = "CLI not installed"; continue; }
      const names = new Set<string>();
      for (const f of where) {
        const t0 = Date.now();
        const servers = await adapter.discoverMcp(existingDir(f));
        store.replaceMcpServers(name, f, servers);
        r.folders[f] = servers.length;
        for (const s of servers) names.add(s.name);
        const off = servers.filter((s) => s.config?.status && s.config.status !== "connected").length;
        log(`MCP servers of ${name} in ${f}: ${servers.length}${off ? ` (${off} not connected)` : ""} (${Date.now() - t0} ms)`);
      }
      r.count = names.size;
    } catch (e: any) {
      r.error = e.message;
      log(`could not read the MCP servers of ${name}: ${e.message}`);
    }
  }
  return result;
}

/** Per adapter, the folders a workflow's agent steps and ask gates run in, called workflows included. */
export function agentFolders(store: Store, wf: Workflow, ownDir: string, seen: Set<string> = new Set()): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (adapter: string, folder: string) => { if (availableAdapters().includes(adapter)) (out.get(adapter) ?? out.set(adapter, new Set()).get(adapter)!).add(folder); };
  // A `repo:` workflow runs in a copy of that repository (17.4).
  const baseDir = workFolder(wf, ownDir);
  seen.add(wf.name);
  for (const { node } of leafSteps(wf)) {
    if (node.type === "agent" || node.compensate?.prompt) add(modelFor(store, wf, node).agent, agentFolder(node, baseDir));
    if (node.type === "gate" && node.kind === "ask") add(modelFor(store, wf, node).agent, resolve(baseDir));
    // Called workflows are checked when their runs start, so their servers must be known by then (17.2).
    if (node.type === "workflow" && !node.workflow.includes("{{") && !seen.has(node.workflow)) {
      const target = store.getWorkflow(node.workflow);
      if (target) for (const [adapter, folders] of agentFolders(store, target.definition, target.base_dir ?? ownDir, seen)) for (const f of folders) add(adapter, f);
    }
  }
  return out;
}

/** Refreshes the server lists before a check, run or resume; `maxAgeMs` lets interactive checks reuse a recent read. */
export async function ensureMcp(store: Store, wf: Workflow, baseDir: string, maxAgeMs = 0): Promise<void> {
  for (const [adapter, folders] of agentFolders(store, wf, baseDir)) {
    const stale = [...folders].filter((f) => !maxAgeMs || Date.now() - store.mcpReadAt(adapter, f) >= maxAgeMs);
    if (!stale.length) continue;
    const r = (await refreshMcp(store, [adapter], stale))[adapter];
    if (r.error && r.error !== "CLI not installed") throw new EngineError(`could not read the MCP servers of ${adapter}: ${r.error}`);
  }
}

/** The folders whose servers are worth showing: the default workspace and every workflow's agent folders. */
export function knownFolders(store: Store, defaultFolder: string): string[] {
  const out = new Set<string>([resolve(defaultFolder)]);
  for (const w of store.listWorkflows()) for (const fs of agentFolders(store, w.definition, w.base_dir ?? defaultFolder).values()) for (const f of fs) out.add(f);
  return [...out];
}

export async function doctor(store: Store) {
  // Detection here is what fills the Settings paths (15.14).
  const providers = await detectProviders(store);
  const adapters = providers.map((p) => ({ name: p.name, found: p.found, path: p.path, version: p.version, ok: p.ok, note: p.note, enabled: p.enabled }));
  const sandbox = sandboxStatus();
  const migrations = store.appliedMigrations();
  const defaultAdapter = store.getSetting<string>("default-adapter", "claude-code");
  const problems: string[] = [];
  const def = adapters.find((a) => a.name === defaultAdapter);
  // A provider turned off on purpose is not a problem; one that is on but unusable is.
  if (def?.enabled && !def.ok) problems.push(`default adapter ${defaultAdapter}: ${def.note ?? "not usable"}`);
  if (def && !def.enabled) problems.push(`default adapter ${defaultAdapter} is turned off in Settings (Providers)`);
  if (!sandbox.available) problems.push(`check steps disabled: ${sandbox.reason}`);
  return {
    ok: problems.length === 0, problems,
    home: chiefHome(), db: { path: dbPath(), ok: true, migrations: migrations.length, latest: migrations.at(-1)?.name ?? null, schemas: store.schemas() },
    adapters, providers, default_adapter: defaultAdapter,
    sandbox: { ...sandbox, script_nodes: sandbox.available ? "enabled" : "disabled" },
    mcp_servers: new Set(store.mcpServers().map((s) => `${s.adapter}/${s.name}`)).size, platform: process.platform, node: process.version,
  };
}

/** Asked from the CLI and cached for ten minutes; `refresh` asks again now. */
export async function listModels(store: Store, adapter: string, refresh = false): Promise<{ adapter: string; models: ModelChoice[]; note?: string; signIn?: boolean }> {
  if (!availableAdapters().includes(adapter)) throw new EngineError(unknownAdapter(adapter));
  const cached = store.getSetting<any>(`models.${adapter}`, null);
  if (!refresh && cached && Date.now() - cached.at < 10 * 60_000) return { adapter, models: cached.models, note: cached.note };
  const impl = getAdapter(store, adapter);
  const info = await impl.info();
  if (!info.found) return { adapter, models: [], note: "CLI not installed" };
  const r = await impl.listModels();
  // Not cached: signing in must fix this on the next look.
  const signIn = !r.models.length && /authentication required|not (?:logged|signed) in|unauthorized|\b401\b|\blogin\b/i.test(r.note ?? "");
  if (signIn) {
    log(`models: ${adapter} is installed but not signed in`);
    const bin = adapterBin(store, adapter);
    return { adapter, models: [], signIn: true, note: `${agentLabel(adapter)} is installed but not signed in. Sign in once in a terminal — \`${signInCommand(adapter, bin)}\` — then refresh.` };
  }
  // Failures are not cached either.
  if (r.models.length || !r.note) store.setSetting(`models.${adapter}`, { at: Date.now(), models: r.models, note: r.note });
  return { adapter, ...r };
}

export interface ModelGroup { agent: string; name: string; models: ModelChoice[]; note?: string; signIn?: boolean }

/** 26.6: every model the switched-on CLIs offer here, for the one picker. A CLI that does not answer says so in its group. */
export async function allModels(store: Store, refresh = false): Promise<{ default: ModelRef; recent: ModelRef[]; groups: ModelGroup[] }> {
  const agents = enabledProviders(store).filter((a) => providerLocated(store, a));
  const groups = await Promise.all(agents.map(async (agent): Promise<ModelGroup> => {
    try { const { models, note, signIn } = await listModels(store, agent, refresh); return { agent, name: agentLabel(agent), models, note, signIn }; }
    catch (e: any) { return { agent, name: agentLabel(agent), models: [], note: String(e?.message ?? e) }; }
  }));
  return { default: defaultModel(store), recent: recentModels(store), groups };
}

/** Validates a schedule without writing it; every way a schedule is written goes through this. */
export function checkSchedule(store: Store, workflowName: string, cron: string, inputs: Record<string, unknown> = {}) {
  const wf = store.getWorkflow(workflowName);
  if (!wf) throw new EngineError(`workflow "${workflowName}" not found`);
  try { parseCron(cron); } catch (e: any) { throw new EngineError(`invalid cron expression: ${e.message}`); }
  // Refused now, while someone is there to read it, rather than when it fires.
  const merged = mergeInputs(wf.definition.inputs, inputs);
  const required = missingRequired(wf.definition, merged);
  if (required.length) throw new EngineError(requiredFieldsMessage(`schedule "${wf.name}"`, required));
  const missing = missingInputs(wf.definition, merged);
  if (missing.length) throw new EngineError(missingInputsMessage(`schedule "${wf.name}"`, missing, merged));
  return { wf, cron: cron.trim().split(/\s+/).join(" ") };
}

/** 21.1: `skip` (the default) or `catch-up`. */
export function checkMissed(value: unknown): "skip" | "catch-up" {
  if (value === undefined || value === null || value === "skip") return "skip";
  if (value === "catch-up") return "catch-up";
  throw new EngineError(`missed must be "skip" or "catch-up", not ${JSON.stringify(value)}`);
}

export function addSchedule(store: Store, workflowName: string, cron: string, inputs: Record<string, unknown> = {}, missed: unknown = "catch-up") {
  const checked = checkSchedule(store, workflowName, cron, inputs);
  return store.addSchedule(checked.wf.id, checked.cron, inputs, checkMissed(missed));
}

// ── input data sets (15.122) ──────────────────────────────────────────────

/**
 * Judged on the set's own values only: workflow defaults do not count, and a run started from a set is refused while
 * anything is unanswered.
 */
export function readiness(wf: { definition: any }, values: Record<string, unknown>) {
  const fields = describeInputs(wf.definition);
  const unanswered = unansweredInputs(wf.definition, values);
  const required = unanswered.filter((f) => f.declared && f.required);
  const requiredPaths = new Set(required.map((f) => f.path));
  return {
    ready: unanswered.length === 0,
    missingRequired: required.map((f) => ({ path: f.path, label: f.label })),
    missing: unanswered.filter((f) => !requiredPaths.has(f.path)).map((f) => f.path),
    /** Fields answered by this set itself; workflow defaults are not counted. */
    fields: fields.length,
    filled: fields.filter((f) => inputAnswered(values, f.path)).length,
  };
}

/** Only trimmed: it is a person's words, not an id. */
function inputSetName(name: unknown): string {
  const n = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (n.length > 120) throw new EngineError("an input data set's name is at most 120 characters");
  return n;
}

/** The workflow and the day; made here because only the server sees which names are taken. */
export function defaultInputSetName(store: Store, workflowId: number, workflowName: string): string {
  const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const base = `${workflowName} · ${day}`;
  if (!store.inputSetNamed(workflowId, base)) return base;
  for (let n = 2; n < 1000; n++) if (!store.inputSetNamed(workflowId, `${base} (${n})`)) return `${base} (${n})`;
  throw new EngineError("there are too many input data sets of this workflow named after today; give this one a name of its own");
}

export function addInputSet(store: Store, workflowName: string, name: unknown, values: unknown = {}) {
  const wf = store.getWorkflow(workflowName);
  if (!wf) throw new EngineError(`workflow "${workflowName}" not found`);
  const clean = inputSetName(name);
  // No name given: one is made, so naming never stands between a person and starting a run.
  if (!clean) return store.addInputSet(wf.id, defaultInputSetName(store, wf.id, wf.name), isObject(values) ? values : {});
  if (store.inputSetNamed(wf.id, clean)) throw new EngineError(`"${clean}" is already an input data set of this workflow; give this one another name`);
  return store.addInputSet(wf.id, clean, isObject(values) ? values : {});
}

/** Values are not checked for completeness (a set is prepared over days); only the name's uniqueness is. */
export function setInputSet(store: Store, id: number, patch: { name?: unknown; values?: unknown }) {
  const row = store.inputSetWithWorkflow(id);
  if (!row) throw new EngineError(`input data set ${id} not found`);
  const out: { name?: string; values?: any } = {};
  if (patch.name !== undefined) {
    const clean = inputSetName(patch.name);
    const other = store.inputSetNamed(row.workflow_id, clean);
    if (other && other.id !== id) throw new EngineError(`"${clean}" is already an input data set of this workflow; give this one another name`);
    out.name = clean;
  }
  if (patch.values !== undefined) {
    if (!isObject(patch.values)) throw new EngineError("an input data set's values are one JSON object");
    out.values = patch.values;
  }
  store.updateInputSet(id, out);
  return store.inputSetWithWorkflow(id)!;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The stored values of one, ready to start from. Refuses one of another workflow. */
export function inputSetValues(store: Store, id: number, workflowName: string): { set: any; values: Record<string, unknown> } {
  const row = store.inputSetWithWorkflow(id);
  if (!row) throw new EngineError(`input data set ${id} not found`);
  if (row.workflow_name !== workflowName) throw new EngineError(`input data set ${id} belongs to "${row.workflow_name}", not "${workflowName}"`);
  return { set: row, values: isObject(row.values) ? row.values : {} };
}

/** Checked like a new schedule; only the given fields change. */
export function setSchedule(store: Store, scheduleId: number, patch: { cron?: string; inputs?: Record<string, unknown>; enabled?: boolean; missed?: unknown }) {
  const row = store.schedule(scheduleId);
  if (!row) throw new EngineError(`schedule ${scheduleId} not found`);
  const out: { cron?: string; inputs?: Record<string, unknown>; enabled?: boolean; missed?: "skip" | "catch-up" } = { ...patch, missed: patch.missed !== undefined ? checkMissed(patch.missed) : undefined };
  if (patch.cron !== undefined || patch.inputs !== undefined) {
    const checked = checkSchedule(store, row.workflow_name, patch.cron ?? row.cron, patch.inputs ?? row.inputs ?? {});
    if (patch.cron !== undefined) out.cron = checked.cron;
  }
  store.updateSchedule(scheduleId, out);
  return store.schedule(scheduleId)!;
}

/** How a prompt is rewritten, by the kind of text the person typed. */
const REFINE: Record<string, string> = {
  agent: "The text is the prompt of one step of an automated workflow. An agent carries it out unattended: it cannot ask the author anything while it works, and it is given the results of earlier steps automatically.",
  gate: "The text is an instruction for a checkpoint of an automated workflow. It describes, in plain words, what the person running the workflow should be asked at that point; another agent turns it into a form.",
  /** A message typed into chief bot's chat box: read once by an assistant that acts on it. */
  question: "The text is a message a person typed into Chief's assistant. The assistant reads it on its own and can answer it, build or change a workflow on the canvas, or add or change a schedule — so what the person left implicit has to be written down: which workflow or run, which times, what to do with the answer. Keep it a question if it is a question, and an instruction if it is an instruction.",
};

/** Asks an agent CLI to rewrite a prompt. Nothing is stored; not part of any run. */
export async function refinePrompt(store: Store, v: { text: string; kind?: string; adapter?: string; model?: string }): Promise<{ text: string; adapter: string; cost_usd: number }> {
  const text = String(v.text ?? "").trim();
  if (!text) throw new EngineError("there is nothing to refine yet: type something first");
  const adapterName = v.adapter || store.getSetting<string>("default-adapter", "claude-code");
  const adapter = getAdapter(store, adapterName);
  const prompt = [
    "Rewrite the text between the <prompt> tags so that it is clear, specific and well organised.",
    REFINE[v.kind ?? "agent"] ?? REFINE.agent,
    "Rules:",
    "- Keep the author's intent and every requirement, name, example and URL. Do not add requirements, steps or tools the author did not ask for, and do not carry the task out.",
    "- Keep every template placeholder exactly as written, for example {{inputs.x}}, {{nodes.id.output.path}} and {{item}}.",
    "- Fix grammar and spelling, remove repetition, put the goal first, and use short paragraphs or a list where that helps.",
    "- Do not add instructions about the format of the reply (a JSON block, side effects): the orchestrator appends those itself.",
    // A chat message must stay a question if it is one, and nothing may be invented.
    ...(v.kind === "question"
      ? [
          "- Say what the person means, not more: do not invent a workflow name, a run, a time, a file or a requirement they did not mention. If something is genuinely missing, leave it open rather than choosing for them.",
          "- One message, as short as the meaning allows: this is what the assistant is given, not documentation.",
        ]
      : []),
    "- Write in the language of the original.",
    "Reply with the rewritten text only: no introduction, no explanation, no code fence.",
    "",
    `<prompt>\n${text}\n</prompt>`,
  ].join("\n");
  const cwd = defaultWorkspace();
  mkdirSync(cwd, { recursive: true });
  const res = await adapter.run({ prompt, model: v.model || undefined, servers: [], allServers: [], builtinTools: "none", cwd, timeoutMs: 3 * 60_000 });
  if (res.error || res.interrupted || res.cancelled) throw new EngineError(`${adapterName} could not refine the prompt: ${res.error ?? "it was stopped"}`);
  let out = res.text.trim();
  const fenced = out.match(/^```[a-z]*\n([\s\S]*?)\n```$/);
  if (fenced) out = fenced[1].trim();
  out = out.replace(/^<prompt>\s*/, "").replace(/\s*<\/prompt>$/, "");
  if (!out) throw new EngineError(`${adapterName} returned nothing for the prompt`);
  log(`prompt refined by ${adapterName}: ${text.length} → ${out.length} characters, $${(res.usage?.cost_usd ?? 0).toFixed(4)}`);
  return { text: out, adapter: adapterName, cost_usd: res.usage?.cost_usd ?? 0 };
}

/** Run statuses in which nothing is executing, so a step that has not completed may be changed before the run is resumed. */
export const STOPPED_RUN = ["failed", "paused", "interrupted", "waiting_gate"];

/**
 * A step by id, also inside a loop or a wait (26.14). `top` is the step of the graph it belongs to (itself, when it is
 * one); `agent` is what carries its prompt and model: the step, or the inner step of a for-each. Null when it has none.
 */
export function findStep(def: any, id: string): { top: any; node: any; agent: any } | null {
  const inside = (n: any): any => n?.id === id ? n
    : n?.type === "loop" ? (n.nodes ?? []).map(inside).find(Boolean)
    : n?.type === "wait" ? inside(n.check) : undefined;
  for (const top of def?.nodes ?? []) {
    const node = inside(top);
    if (node) return { top, node, agent: node.type === "agent" ? node : node.type === "for-each" && node.node?.type === "agent" ? node.node : null };
  }
  return null;
}

/**
 * Changes an agent step's model and/or prompt for this run only, while the run is stopped; completed steps are refused.
 * Each change is recorded as `run_step_changed`. A new prompt restarts an interrupted or gate-waiting attempt (its
 * question is withdrawn and the run paused for Resume); a new model alone continues the session. For a for-each, the
 * inner step changes and completed items stay. A step inside a loop may be changed until the loop is done: the rounds
 * still to come use it. `model` null or "" means the CLI's default.
 */
export function changeStep(store: Store, runId: number, nodeId: string, patch: { model?: string | null; prompt?: string }) {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  if (!STOPPED_RUN.includes(run.status)) throw new ConflictError(`run ${runId} is ${run.status}: a step can be changed only while the run is stopped (failed, paused, interrupted or waiting at a gate)`);
  const def: any = structuredClone(run.definition);
  const found = findStep(def, nodeId);
  if (!found) throw new EngineError(`step "${nodeId}" not found in run ${runId}`);
  const { node, agent: target } = found;
  if (!target) throw new EngineError(`step "${nodeId}" is a ${node.type} step${node.type === "for-each" ? " whose inner step is not an agent" : ""}: only agent steps can be changed in a run`);
  if (store.latestNodeRun(runId, found.top.id)?.status === "completed") throw new ConflictError(`step "${nodeId}" of run ${runId} has already completed and its result is kept: only steps that have not completed can be changed`);

  const changes: { field: "model" | "prompt"; from: string | null; to: string | null }[] = [];
  if (patch.model !== undefined) {
    const to = (patch.model ?? "").trim() || null;
    if (to && !/^[A-Za-z0-9._:\/\[\]-]{1,100}$/.test(to)) throw new EngineError(`"${to}" is not a model name`);
    const from = target.model ?? null;
    if (from !== to) { if (to) target.model = to; else delete target.model; changes.push({ field: "model", from, to }); }
  }
  let restart = false;
  if (patch.prompt !== undefined) {
    const to = String(patch.prompt);
    if (!to.trim()) throw new EngineError("the prompt cannot be empty");
    const from = target.prompt ?? "";
    if (from !== to) { target.prompt = to; changes.push({ field: "prompt", from, to }); restart = true; }
  }
  if (!changes.length) return { run, node_id: nodeId, changes, restarted: 0, changed: false };
  const v = validateWorkflow(def);
  if (!v.ok) throw new EngineError(`the step would not be valid:\n- ${v.errors.join("\n- ")}`);
  const missing = missingInputs(def, mergeInputs(def.inputs, run.inputs));
  if (missing.length) throw new EngineError(`the step refers to ${missing.length === 1 ? "an input this run does not have" : "inputs this run does not have"}: ${missing.map((m) => `inputs.${m}`).join(", ")}`);

  // A new prompt cannot continue a session started with the old one.
  let restarted = 0;
  if (restart) {
    const own = latestAttempts(store, runId, nodeId);
    const interrupted = (node.type === "for-each" ? own.flatMap((n) => latestChildren(store, runId, n.id)) : own).filter((c) => c.status === "interrupted" || c.status === "waiting_gate");
    for (const nr of interrupted) {
      if (nr.status === "waiting_gate") { const g = store.latestGateFor(nr.id); if (g?.status === "waiting") store.cancelGate(g.id); }
      store.updateNodeRun(nr.id, { status: "cancelled", error: "the prompt was changed while the run was stopped; the step starts again with the new prompt", finished_at: new Date().toISOString() });
      store.createNodeRun({ run_id: runId, node_id: nr.node_id, node_type: nr.node_type, attempt: nr.attempt + 1, parent_node_run_id: nr.parent_node_run_id, item_index: nr.item_index, input: nr.input?.item !== undefined ? { item: nr.input.item } : undefined });
      restarted++;
    }
  }
  store.updateRunDefinition(runId, def);
  for (const c of changes) store.addEvent(runId, "run_step_changed", { node_id: nodeId, ...c, ...(c.field === "prompt" ? { restarted } : {}) });
  // A run that was only waiting for that question now waits for Resume.
  if (restarted && run.status === "waiting_gate" && !store.gates({ runId }).some((g) => g.status === "waiting")) {
    store.updateRun(runId, { status: "paused", requested_action: null });
    store.addEvent(runId, "run_paused", { reason: `step ${nodeId} was changed instead of answering its question` });
  }
  return { run: store.getRun(runId)!, node_id: nodeId, changes, restarted, changed: true };
}

/** A step's latest attempt; inside a loop, its latest in each round. */
function latestAttempts(store: Store, runId: number, nodeId: string) {
  const latest = new Map<string, ReturnType<Store["nodeRuns"]>[number]>();
  for (const n of store.nodeRuns(runId)) if (n.node_id === nodeId && n.phase === "forward") latest.set(`${n.parent_node_run_id}|${n.item_index}`, n);
  return [...latest.values()];
}

/** The latest attempt of each item of a for-each node run. */
function latestChildren(store: Store, runId: number, parentId: number) {
  const latest = new Map<number, ReturnType<Store["nodeRuns"]>[number]>();
  for (const n of store.nodeRuns(runId)) if (n.parent_node_run_id === parentId) latest.set(n.item_index ?? -1, n);
  return [...latest.values()];
}

/** Change only a step's model (see changeStep). */
export function setStepModel(store: Store, runId: number, nodeId: string, model: string | null) {
  const r = changeStep(store, runId, nodeId, { model });
  const c = r.changes.find((x) => x.field === "model");
  const target: any = findStep(r.run.definition, nodeId)?.agent;
  return { run: r.run, node_id: nodeId, from: c ? c.from : target?.model ?? null, to: c ? c.to : target?.model ?? null, changed: r.changed };
}

/** One model for several steps of a stopped run, all-or-nothing: every step is checked before any is changed. */
export function setModelForSteps(store: Store, runId: number, model: string | null, nodeIds: string[]) {
  const wanted = [...new Set(nodeIds)];
  if (!wanted.length) throw new EngineError("give the steps to change");
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  for (const nodeId of wanted) {
    const last = store.latestNodeRun(runId, nodeId);
    if (last?.status === "completed") throw new ConflictError(`step "${nodeId}" of run ${runId} has already completed and its result is kept: only steps that have not completed can be changed`);
    const node: any = ((run.definition as any).nodes ?? []).find((n: any) => n.id === nodeId);
    const inner = node?.type === "for-each" ? node.node : node;
    if (!node || inner?.type !== "agent") throw new EngineError(`step "${nodeId}" is not an agent step, so it has no model to change`);
  }
  const changed: { node_id: string; from: string | null; to: string | null }[] = [];
  for (const nodeId of wanted) {
    const r = setStepModel(store, runId, nodeId, model);
    if (r.changed) changed.push({ node_id: nodeId, from: r.from, to: r.to });
  }
  return { node_ids: wanted, changed };
}

/** A request that is valid but cannot be done in the current state (HTTP 409). */
export class ConflictError extends EngineError {}

/** All-or-nothing; an active run must be cancelled first, so no process is still writing to it. */
export function deleteRuns(store: Store, ids: number[]): { deleted: number[] } {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new EngineError("no runs given");
  for (const id of unique) {
    const run = store.getRun(id);
    if (!run) throw new EngineError(`run ${id} not found`);
    if (!TERMINAL_RUN.includes(run.status)) throw new ConflictError(`run ${id} is ${run.status}: cancel it before deleting it`);
  }
  // A worktree kept by a failed run goes with its record.
  for (const id of unique) { const wt = store.getRun(id)?.worktree; if (wt) void removeWorktree(wt).catch(() => { /* found by `git worktree prune` */ }); }
  store.deleteRuns(unique);
  // Its scratch folders and the files its steps made (19.5) go with its record.
  for (const id of unique) rmSync(join(chiefHome(), "runs", String(id)), { recursive: true, force: true });
  return { deleted: unique };
}

const doneSteps = (store: Store, runId: number) => new Set(store.nodeRuns(runId).filter((n) => n.status === "completed" && n.parent_node_run_id == null).map((n) => n.node_id));
const switchOf = (store: Store, run: { id: number; workflow_id: number; definition: any }, f: StepFailure) =>
  switchFor(store, run.definition, run.workflow_id, store.getWorkflow(run.workflow_id)?.base_dir ?? process.cwd(), f.agent, f.need!, doneSteps(store, run.id));

/** 26.12: the workflow, and this stopped run's copy of it, on a CLI that can be allowed only what its steps need. Resume is a call of its own. */
export function switchRun(store: Store, runId: number, save: (definition: unknown) => unknown) {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  const f = run.status === "failed" ? store.nodeRuns(runId).findLast((n) => n.status === "failed" && n.state?.failure)?.state.failure as StepFailure | undefined : undefined;
  const to = f?.kind === "permission" ? switchOf(store, run, f) : null;
  if (!to) throw new ConflictError(`run ${runId} has no step that another agent CLI could take over`);
  const wf = store.getWorkflow(run.workflow_id)!;
  save(movedTo(store, wf.definition, f!.agent, to.agent));
  store.updateRunDefinition(runId, movedTo(store, run.definition, f!.agent, to.agent));
  for (const a of to.allow) allowFor(store, wf.id, a);
  store.addEvent(runId, "run_switched", { from: f!.agent, to: to.agent, allowed: to.allow });
  return to;
}

/** 26.3: the one thing to do about a failed run, when Chief knows what stopped it. */
function runFix(store: Store, run: { id: number; workflow_id: number; status: string; definition: any }): (Fix & { step: string }) | null {
  if (run.status !== "failed") return null;
  const nr = store.nodeRuns(run.id).findLast((n) => n.status === "failed" && n.state?.failure);
  if (!nr) return null;
  const f = nr.state.failure as StepFailure;
  if (f.kind === "permission") {
    const step = nr.node_id, need = f.need!, offer = offerFor(f.agent, need, allowedFor(store, run.workflow_id));
    const text = `${refusalText(step, f.agent, need, offer, false)}${store.nodeRuns(run.id).some((n) => n.status === "completed") ? " The steps before it are kept." : ""}`;
    return { step, text, ...(offer ? { label: `Allow ${WORDS[offer]} for this workflow and continue`, action: "allow" as const, allow: offer, other: switchOf(store, run, f) ?? undefined } : { label: "Try again", action: "resume" as const }) };
  }
  return { step: nr.node_id, ...fixFor(f as Parameters<typeof fixFor>[0], nr.node_id, { backup: !!store.getSetting(BACKUP_MODEL, null), bin: adapterBin(store, f.agent), hasInputs: describeInputs(run.definition).length > 0 }) };
}

/** Run detail as shown by `chief runs show` and the web UI. */
export function runDetail(store: Store, runId: number) {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  const wf = store.getWorkflow(run.workflow_id);
  // Only these kinds are read; the full transcript is megabytes (15.23).
  const sent = new Map<number, { kind: string; text: string }>();
  const answers = new Map<number, string>();
  for (const m of store.runInputs(runId)) {
    if (m.node_run_id == null) continue;
    if (["prompt", "stdin", "gate_question"].includes(m.kind) && (!sent.has(m.node_run_id) || m.kind === "gate_question")) sent.set(m.node_run_id, { kind: m.kind, text: m.content });
    if (m.kind === "gate_answer") answers.set(m.node_run_id, m.content);
  }
  return {
    run: { ...run, workflow_name: wf?.name ?? null, workflow_archived: wf?.archived_at != null },
    node_runs: store.nodeRuns(runId).map((n) => ({
      ...n,
      // `appended_at`: where the step's own prompt ends and chief's appended text starts.
      io: { input_kind: sent.get(n.id)?.kind ?? null, input: sent.get(n.id)?.text ?? null, appended_at: typeof n.input?.authored_chars === "number" ? n.input.authored_chars : null, answer: answers.get(n.id) ?? null, reply: typeof n.state?.reply === "string" && n.state.reply ? n.state.reply : null },
    })),
    gates: store.gates({ runId }),
    // The workflow as it is now, if changed since the run started: offered to an unfinished step.
    current: wf && wf.version !== run.workflow_version ? { version: wf.version, nodes: wf.definition.nodes } : null,
    side_effects: store.sideEffects({ runId }),
    // 21.2: why a queued run waits — its workflow's `max-concurrent`, or Settings' Runs at once.
    queued_for: run.queued && run.status === "pending" ? (() => { const b = concurrencyBlock(store, run); return b ? { kind: "max-concurrent", limit: b.limit, open: b.open } : { kind: "max-runs" }; })() : null,
    messages: store.messageCount(runId),
    fix: runFix(store, run),
    budget: effectiveBudget(store, run),
  };
}

/**
 * 19.7: what a workflow costs, from its own completed runs (backlog B.3): per run and per step, the median and the range,
 * over the last `limit` completed runs. A step that has never completed has no figure; nothing is estimated for it.
 */
export function workflowCost(store: Store, name: string, limit = 20): { workflow: string; runs: number; run: CostRange | null; steps: Record<string, CostRange & { runs: number }>; never_ran: string[]; cost_reported: boolean } {
  const wf = store.getWorkflow(name);
  if (!wf) throw new EngineError(`workflow "${name}" not found`);
  const runs = store.finishedRuns(wf.id).filter((r) => r.status === "completed").slice(0, limit);
  const perStep = new Map<string, { cost: number[]; tokens: number[] }>();
  for (const run of runs) {
    for (const nr of store.nodeRuns(run.id)) {
      if (nr.status !== "completed" || !nr.usage) continue;
      const key = nr.node_id;
      const e = perStep.get(key) ?? perStep.set(key, { cost: [], tokens: [] }).get(key)!;
      e.cost.push(Number(nr.usage.cost_usd ?? 0));
      e.tokens.push(Number(nr.usage.input_tokens ?? 0) + Number(nr.usage.output_tokens ?? 0));
    }
  }
  const steps: Record<string, CostRange & { runs: number }> = {};
  for (const [id, e] of perStep) steps[id] = { ...range(e.cost, e.tokens), runs: e.cost.length };
  const ids = (wf.definition.nodes as any[]).map((n) => n.id);
  return {
    workflow: wf.name,
    runs: runs.length,
    run: runs.length ? range(runs.map((r) => Number(r.cost_usd ?? 0)), runs.map((r) => Number(r.tokens_in ?? 0) + Number(r.tokens_out ?? 0))) : null,
    steps,
    never_ran: ids.filter((id) => !runs.some((r) => store.nodeRuns(r.id).some((nr) => nr.node_id === id && nr.status === "completed"))),
    // A CLI that reports tokens only reports no cost: say so rather than show $0 as a price.
    cost_reported: runs.some((r) => Number(r.cost_usd ?? 0) > 0),
  };
}

export interface CostRange { median_usd: number; min_usd: number; max_usd: number; median_tokens: number }

function range(costs: number[], tokens: number[]): CostRange {
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  return { median_usd: med(costs), min_usd: Math.min(...costs), max_usd: Math.max(...costs), median_tokens: Math.round(med(tokens)) };
}

/** Started and left running on its own (an editor outlives Chief); false when the program cannot be started. */
const launchDetached = (argv: string[]) => new Promise<boolean>((res) => {
  try {
    const p = spawn(argv[0], argv.slice(1), { detached: true, stdio: "ignore" });
    p.once("spawn", () => { p.unref(); res(true); });
    p.once("error", () => res(false));
  } catch { res(false); }
});

/**
 * 20.6: a run's copy of the repository in the person's editor (setting `editor-command`, default `code`), else in what
 * the system opens folders with. What they change there before Resume is told to the step that runs again.
 * `CHIEF_OPEN_BIN` replaces the system's opener (tests only).
 */
export async function openRunFolder(store: Store, runId: number): Promise<{ dir: string; with: string }> {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  const dir = run.worktree?.dir;
  if (!dir) throw new EngineError(`run ${runId} has no folder of its own to open: only a run of a workflow with \`repo:\` works in its own copy`);
  if (!existsSync(dir)) throw new EngineError(`run ${runId}'s copy of the repository is no longer there (${dir})`);
  const editor = String(store.getSetting<string>("editor-command", "code") || "code").trim().split(/\s+/);
  const opener = process.env.CHIEF_OPEN_BIN || (process.platform === "darwin" ? "open" : "xdg-open");
  for (const argv of [[...editor, dir], [opener, dir]]) {
    if (await launchDetached(argv)) {
      store.addEvent(runId, "folder_opened", { dir, with: argv[0] });
      return { dir, with: argv[0] };
    }
  }
  throw new EngineError(`neither "${editor[0]}" nor "${opener}" could be started: set your editor's command in Settings › Advanced`);
}
