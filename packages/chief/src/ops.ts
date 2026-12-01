import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { adapterBin, availableAdapters, getAdapter, unknownAdapter } from "./adapters/index.ts";
import { detectProviders } from "./providers.ts";
import { describeWidening, EngineError, preflight, workFolder } from "./engine/engine.ts";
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

/** Approve the current scripts of every node that widens the sandbox. Approval is tied to the script's hash. */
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

/** Validate and store a definition. Throws an EngineError listing every problem when it is invalid. */
export function saveDefinition(store: Store, raw: unknown, baseDir: string | null, opts: { approve?: boolean; autosave?: boolean; renameFrom?: string } = {}): SaveResult {
  const v = validateWorkflow(raw);
  if (!v.ok) throw new EngineError(`invalid workflow:\n- ${v.errors.join("\n- ")}`);
  const name = v.workflow!.name;
  // The designer renames by typing: the workflow keeps its identity (runs, schedules, approvals).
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
 * Copy a workflow under a new name, as a workflow of its own at version 1: the same steps, layout,
 * arrows, inputs, budget and agent. Nothing that belongs to the original's history comes along:
 * not its runs, not its schedules, and not its script approvals (a script that widens the sandbox
 * is approved again for the copy).
 *
 * The folder: a workflow in its default folder (`<workspace>/<name>`) gives the copy its own
 * default folder; a workflow with a folder the author chose keeps that folder, where its scripts
 * and its folder-local MCP servers are.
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

/** Where the predefined workflow templates live (15.133): linked from the designer's Import and from the README. */
export const TEMPLATES_REPO = "https://github.com/ccwukong/chief-workflow-templates";
const MAX_WORKFLOW_BYTES = 1024 * 1024;

/** True when `source` is a web link rather than a path on disk. */
export const isUrl = (source: string) => /^https?:\/\//i.test(source.trim());

/**
 * The text of a workflow file behind a link (15.133). A GitHub page link (`github.com/<o>/<r>/blob/<ref>/<path>`) is
 * turned into its raw file, because that is the link a person copies from the browser. Only `https` (or `http` on this
 * machine); at most 1 MB;
 * 15 seconds. The text is returned, not saved: what to do with it is the caller's (the designer puts it on the canvas
 * for review, the CLI saves it as an import from a file would).
 */
export async function fetchWorkflowText(source: string): Promise<{ text: string; url: string }> {
  let url: URL;
  try { url = new URL(source.trim()); } catch { throw new EngineError(`not a link: ${source}`); }
  // Plain http only from this machine (a file served locally); anything that crosses a network is https.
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

/**
 * A template's folder in the templates repository, `<Category>/<name>`, from what a person typed (15.135): the folder
 * itself, or any link into it that they copied — the folder page (`…/tree/main/Education/study-plan`), the file page
 * (`…/blob/main/…/study-plan.yaml`) or the raw file. Anything else is refused with the form it should have.
 */
export function templateFolder(input: string): string {
  let s = input.trim().replace(/[?#].*$/, "");
  const link = s.match(/^https?:\/\/(?:github\.com\/ccwukong\/chief-workflow-templates\/(?:tree|blob)\/[^/]+|raw\.githubusercontent\.com\/ccwukong\/chief-workflow-templates\/[^/]+)\/(.*)$/i);
  if (link) s = link[1];
  s = s.replace(/^\/+|\/+$/g, "").replace(/\/([^/]+)\/\1\.ya?ml$/i, "/$1");
  if (!/^[A-Za-z][A-Za-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(s)) throw new EngineError(`"${input.trim()}" is not a template folder: write it as <Category>/<template>, for example Education/study-plan`);
  return s;
}

/**
 * The workflow file of a template, by its folder. The files are read from the repository's `main` branch;
 * `CHIEF_TEMPLATES_RAW` points somewhere else (a local copy, the e2e cases' file server).
 */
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
 * Every template in the templates repository, by category, for the Import dialog to list (17.14).
 *
 * Read from **one file**, `index.json` at the repository's root (asked 2026-12-01: *"in order to avoid scanning the
 * repo's directories everytime, can we have a single index file to index all the published workflows by categories"*).
 * The repository generates it from its folders and its validator refuses a pull request where the two differ, so it
 * is the list. It comes through the same raw address a template's file does: no GitHub API, no rate limit, no token.
 * Kept for five minutes, so opening the dialog twice is not two requests.
 *
 * A repository that has no index yet (it was added with this) is read from the table in its README instead.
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

/** Import a workflow from a link, as `importFile` does from disk. Its folder is the workspace's, as for an import in the app. */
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

/** The folder to start an agent CLI in to ask about a folder: that folder, or the nearest one above it that exists (nothing is created). */
function existingDir(dir: string): string {
  let d = resolve(dir);
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  return d;
}

/**
 * Ask the agent CLIs for their MCP servers in each folder and remember the answers per folder.
 * A CLI's servers depend on the folder it runs in (Claude Code's local scope and `.mcp.json`).
 * chief has no MCP configuration of its own; this is a cache of what the CLIs report.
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

/**
 * For each adapter a workflow's agent steps (and its ask gates) use, the folders they run in.
 * Those are the folders whose MCP servers matter for the workflow.
 */
export function agentFolders(store: Store, wf: Workflow, ownDir: string, seen: Set<string> = new Set()): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (adapter: string, folder: string) => { if (availableAdapters().includes(adapter)) (out.get(adapter) ?? out.set(adapter, new Set()).get(adapter)!).add(folder); };
  const fallback = wf.agent ?? store.getSetting<string>("default-adapter", "claude-code");
  // A workflow with `repo:` runs in a copy of that repository; its servers are the repository's (17.4).
  const baseDir = workFolder(wf, ownDir);
  seen.add(wf.name);
  for (const { node } of leafSteps(wf)) {
    if (node.type === "agent" || node.compensate?.prompt) add(node.agent ?? fallback, agentFolder(node, baseDir));
    if (node.type === "gate" && node.kind === "ask") add(node.agent ?? fallback, resolve(baseDir));
    // The workflows this one runs are checked when their runs start, so their servers have to be known by then (17.2).
    if (node.type === "workflow" && !seen.has(node.workflow)) {
      const target = store.getWorkflow(node.workflow);
      if (target) for (const [adapter, folders] of agentFolders(store, target.definition, target.base_dir ?? ownDir, seen)) for (const f of folders) add(adapter, f);
    }
  }
  return out;
}

/**
 * Bring the remembered server lists up to date before a workflow is checked, run or resumed, so
 * that "which servers exist and are connected" always comes from the agent CLI's current state in
 * the folders the steps run in. `maxAgeMs` lets interactive checks reuse a list read a moment ago.
 */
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
  // Detection happens here, and it is what fills the paths in Settings (task 15.14): the page asks
  // `doctor`, so a CLI installed after the last check is found without anyone typing anything.
  const providers = await detectProviders(store);
  const adapters = providers.map((p) => ({ name: p.name, found: p.found, path: p.path, version: p.version, ok: p.ok, note: p.note, enabled: p.enabled }));
  const sandbox = sandboxStatus();
  const migrations = store.appliedMigrations();
  const defaultAdapter = store.getSetting<string>("default-adapter", "claude-code");
  const problems: string[] = [];
  const def = adapters.find((a) => a.name === defaultAdapter);
  // A provider that was turned off on purpose is not a problem; one that is on but unusable is.
  if (def?.enabled && !def.ok) problems.push(`default adapter ${defaultAdapter}: ${def.note ?? "not usable"}`);
  if (def && !def.enabled) problems.push(`default adapter ${defaultAdapter} is turned off in Settings (Providers)`);
  if (!sandbox.available) problems.push(`script nodes disabled: ${sandbox.reason}`);
  return {
    ok: problems.length === 0, problems,
    home: chiefHome(), db: { path: dbPath(), ok: true, migrations: migrations.length, latest: migrations.at(-1)?.name ?? null, schemas: store.schemas() },
    adapters, providers, default_adapter: defaultAdapter,
    sandbox: { ...sandbox, script_nodes: sandbox.available ? "enabled" : "disabled" },
    mcp_servers: new Set(store.mcpServers().map((s) => `${s.adapter}/${s.name}`)).size, platform: process.platform, node: process.version,
  };
}

/**
 * The models an adapter's CLI offers, for the model dropdown. Asked from the CLI and remembered
 * for ten minutes; `refresh` asks again now.
 */
export async function listModels(store: Store, adapter: string, refresh = false): Promise<{ adapter: string; models: ModelChoice[]; note?: string; signIn?: boolean }> {
  if (!availableAdapters().includes(adapter)) throw new EngineError(unknownAdapter(adapter));
  const cached = store.getSetting<any>(`models.${adapter}`, null);
  if (!refresh && cached && Date.now() - cached.at < 10 * 60_000) return { adapter, models: cached.models, note: cached.note };
  const impl = getAdapter(store, adapter);
  const info = await impl.info();
  if (!info.found) return { adapter, models: [], note: "CLI not installed" };
  const r = await impl.listModels();
  // A CLI that is installed but not signed in is the most common reason a list comes back empty, and its
  // own message is a wall of flags. Say what to do instead — and do NOT cache it: signing in has to fix
  // this on the next look, not in ten minutes.
  const signIn = !r.models.length && /authentication required|not (?:logged|signed) in|unauthorized|\b401\b|\blogin\b/i.test(r.note ?? "");
  if (signIn) {
    log(`models: ${adapter} is installed but not signed in`);
    const bin = adapterBin(store, adapter);
    return { adapter, models: [], signIn: true, note: `${cliName(adapter, bin)} is installed but not signed in. Sign in once in a terminal — \`${signInHint(adapter, bin)}\` — then refresh.` };
  }
  // Failures are not cached either: the next attempt is cheap, and a stale error is worse than none.
  if (r.models.length || !r.note) store.setSetting(`models.${adapter}`, { at: Date.now(), models: r.models, note: r.note });
  return { adapter, ...r };
}

/** How each CLI is named in its own documentation, for a message a person reads. */
const CLI_NAME: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", antigravity: "Antigravity", opencode: "OpenCode", hermes: "Hermes",
};
const cliName = (adapter: string, bin: string) => CLI_NAME[adapter] ?? bin;

/**
 * The command that signs a CLI in, or — where the vendor offers none of its own — the environment
 * variable its documentation says to set. Each has a command of its own.
 */
function signInHint(adapter: string, bin: string): string {
  if (adapter === "grok-build") return `${bin} login`;
  if (adapter === "claude-code") return "claude /login";
  if (adapter === "codex") return "codex login";
  if (adapter === "hermes") return "hermes login";
  if (adapter === "antigravity") return "agy login";
  if (adapter === "opencode") return "opencode auth login";
  return `${bin} login`;
}

/**
 * Check what a schedule would run on, without writing it: the workflow exists, the expression parses,
 * and every input its steps need has a value (from the schedule, the workflow's own defaults, or a run
 * would be refused later with nobody there to read it). Shared by the form, the assistant and `setSchedule`,
 * so every way a schedule is written is checked the same way.
 */
export function checkSchedule(store: Store, workflowName: string, cron: string, inputs: Record<string, unknown> = {}) {
  const wf = store.getWorkflow(workflowName);
  if (!wf) throw new EngineError(`workflow "${workflowName}" not found`);
  try { parseCron(cron); } catch (e: any) { throw new EngineError(`invalid cron expression: ${e.message}`); }
  // A schedule whose runs would be refused for a missing input is refused now, while someone is there to read it.
  const merged = mergeInputs(wf.definition.inputs, inputs);
  const required = missingRequired(wf.definition, merged);
  if (required.length) throw new EngineError(requiredFieldsMessage(`schedule "${wf.name}"`, required));
  const missing = missingInputs(wf.definition, merged);
  if (missing.length) throw new EngineError(missingInputsMessage(`schedule "${wf.name}"`, missing, merged));
  return { wf, cron: cron.trim().split(/\s+/).join(" ") };
}

export function addSchedule(store: Store, workflowName: string, cron: string, inputs: Record<string, unknown> = {}) {
  const checked = checkSchedule(store, workflowName, cron, inputs);
  return store.addSchedule(checked.wf.id, checked.cron, inputs);
}

// ── input data sets: input values prepared over days, used when a run is started (15.122) ──────

/**
 * Whether an input data set can start, and what is still empty if it cannot. Judged on **the set's own values**.
 * A workflow default does not count: it is the sample stored on the workflow, and counting it made a set with
 * nothing prepared look ready (reported 2026-11-27 — three year-end sets read `0 of 5 fields` and `ready`,
 * because the workflow's `inputs` held another person's text for every field). A run started without a set
 * still uses those defaults; a run started from a set does not, and is refused while anything is unanswered,
 * so the list cannot offer a start the click then refuses.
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
    /** How many of the fields the page asks for are answered **by this set**: what a person has filled in so far. A
     *  workflow's own default is not counted — it is not something anybody prepared, and a new set starts empty. */
    fields: fields.length,
    filled: fields.filter((f) => inputAnswered(values, f.path)).length,
  };
}

/** A name for an input data set: only trimmed — it is a person's words, not an id. */
function inputSetName(name: unknown): string {
  const n = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (n.length > 120) throw new EngineError("an input data set's name is at most 120 characters");
  return n;
}

/**
 * A name for a set whose own name is empty: the workflow and the day. This is **the server's** job, not the page's,
 * because the name has to be unique within the workflow and only the server can see what is taken — a page that guessed
 * it made two sets with the same name and the second was refused (found 2026-11-25, pressing "New" twice). It is not a
 * placeholder: it is the set's name, and the person can rename it.
 */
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
  // No name given: one is made, unique within the workflow. Asking for one first would be a field between a person and
  // "start this run now", and every set is renameable afterwards.
  if (!clean) return store.addInputSet(wf.id, defaultInputSetName(store, wf.id, wf.name), isObject(values) ? values : {});
  if (store.inputSetNamed(wf.id, clean)) throw new EngineError(`"${clean}" is already an input data set of this workflow; give this one another name`);
  return store.addInputSet(wf.id, clean, isObject(values) ? values : {});
}

/**
 * Change one. Its values are **not** checked for completeness: that is the point of it, to be half prepared for days.
 * Only the name is checked, because two input data sets of one workflow cannot share one.
 */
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

/**
 * Change an existing schedule: its expression, its inputs, or whether it fires. Checked like a new one,
 * so an edit cannot put a workflow somewhere it would be refused. Only the fields given change.
 */
export function setSchedule(store: Store, scheduleId: number, patch: { cron?: string; inputs?: Record<string, unknown>; enabled?: boolean }) {
  const row = store.schedule(scheduleId);
  if (!row) throw new EngineError(`schedule ${scheduleId} not found`);
  const out: { cron?: string; inputs?: Record<string, unknown>; enabled?: boolean } = { ...patch };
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
  /**
   * A message typed into chief bot's chat box — a question, or an instruction to answer, build or change a workflow,
   * or add or change a schedule (asked 2026-11-23: *"my random thoughts or words can be rephrased in a better
   * agent-friendly prompt"*). The usual rewriting rules do not quite fit: a chat message is read once by an assistant
   * that acts on it, so what is left implicit is what goes wrong.
   */
  question: "The text is a message a person typed into Chief's assistant. The assistant reads it on its own and can answer it, build or change a workflow on the canvas, or add or change a schedule — so what the person left implicit has to be written down: which workflow or run, which times, what to do with the answer. Keep it a question if it is a question, and an instruction if it is an instruction.",
};

/**
 * Ask an agent CLI to rewrite a prompt the author typed, so that it is clear and complete. Nothing
 * is stored: the caller shows the result and the author keeps it or goes back. Not part of any run.
 */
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
    // A chat message is not a step prompt: the two things that matter are that a question stays a question, and that
    // nothing is invented — "make it clearer" must not become "also do these four other things".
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
 * Change an agent step of a run, for this run only, while the run is stopped: its model, its prompt,
 * or both. The step must not have completed (completed steps keep their results); a step that has
 * not started yet can be changed too. The workflow itself is not changed. Each change is written to
 * the run's record (`run_step_changed`, with the old and the new value).
 *
 * On resume a failed step gets a new attempt with what was changed. An interrupted step continues
 * its session with a new model, but a new prompt starts it again: its interrupted attempt is closed
 * as cancelled and a new attempt is opened. A step waiting for the answer to its own question is
 * treated the same way when its prompt changes: the question is withdrawn and the step starts again,
 * and the run is then paused so that Resume runs it (a new model alone is used when it continues
 * after the answer). For a map, the change applies to its inner step: its completed items stay, the
 * others use the new version. `model` null or "" means the CLI's default.
 */
export function changeStep(store: Store, runId: number, nodeId: string, patch: { model?: string | null; prompt?: string }) {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  if (!STOPPED_RUN.includes(run.status)) throw new ConflictError(`run ${runId} is ${run.status}: a step can be changed only while the run is stopped (failed, paused, interrupted or waiting at a gate)`);
  const def: any = structuredClone(run.definition);
  const node = (def.nodes ?? []).find((n: any) => n.id === nodeId);
  if (!node) throw new EngineError(`step "${nodeId}" not found in run ${runId}`);
  const target = node.type === "agent" ? node : node.type === "for-each" && node.node?.type === "agent" ? node.node : null;
  if (!target) throw new EngineError(`step "${nodeId}" is a ${node.type} step${node.type === "for-each" ? " whose inner step is not an agent" : ""}: only agent steps can be changed in a run`);
  const last = store.latestNodeRun(runId, nodeId);
  if (last?.status === "completed") throw new ConflictError(`step "${nodeId}" of run ${runId} has already completed and its result is kept: only steps that have not completed can be changed`);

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

  // A new prompt cannot continue a session that was started with the old one: start those again.
  let restarted = 0;
  if (restart) {
    const interrupted = node.type === "for-each"
      ? (last ? latestChildren(store, runId, last.id).filter((c) => c.status === "interrupted" || c.status === "waiting_gate") : [])
      : last && (last.status === "interrupted" || last.status === "waiting_gate") ? [last] : [];
    for (const nr of interrupted) {
      // Its own question is withdrawn: the step is not asking it any more.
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

/** The latest attempt of each item of a map's node run. */
function latestChildren(store: Store, runId: number, parentId: number) {
  const latest = new Map<number, ReturnType<Store["nodeRuns"]>[number]>();
  for (const n of store.nodeRuns(runId)) if (n.parent_node_run_id === parentId) latest.set(n.item_index ?? -1, n);
  return [...latest.values()];
}

/** Change only a step's model (see changeStep). */
export function setStepModel(store: Store, runId: number, nodeId: string, model: string | null) {
  const r = changeStep(store, runId, nodeId, { model });
  const c = r.changes.find((x) => x.field === "model");
  const target: any = (() => { const n: any = (r.run.definition as any).nodes.find((x: any) => x.id === nodeId); return n?.type === "for-each" ? n.node : n; })();
  return { run: r.run, node_id: nodeId, from: c ? c.from : target?.model ?? null, to: c ? c.to : target?.model ?? null, changed: r.changed };
}

/**
 * The same model for several steps of a stopped run, in **one** call.
 *
 * Written for the case that made it necessary: every step of a run failed because it had no model and the CLI's
 * default one was refused, so putting the steps right meant repeating the same edit once per step (run #51,
 * 2026-11-22 — three steps, three rounds of "set the model, press Resume"). Doing it here rather than as three
 * requests from the page is what makes it all-or-nothing: the steps are checked as a set first, so a model that
 * one of them refuses cannot leave the others half changed.
 */
export function setModelForSteps(store: Store, runId: number, model: string | null, nodeIds: string[]) {
  const wanted = [...new Set(nodeIds)];
  if (!wanted.length) throw new EngineError("give the steps to change");
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  // Every named step must be one the run can change, checked before anything is written.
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

/**
 * Delete finished runs with their whole record. Nothing is deleted when one of them is unknown or
 * still active: an active run has to be cancelled first, so that no process is still writing to it.
 */
export function deleteRuns(store: Store, ids: number[]): { deleted: number[] } {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new EngineError("no runs given");
  for (const id of unique) {
    const run = store.getRun(id);
    if (!run) throw new EngineError(`run ${id} not found`);
    if (!TERMINAL_RUN.includes(run.status)) throw new ConflictError(`run ${id} is ${run.status}: cancel it before deleting it`);
  }
  // A copy of a repository that a failed run kept goes with the run's record.
  for (const id of unique) { const wt = store.getRun(id)?.worktree; if (wt) void removeWorktree(wt).catch(() => { /* found by `git worktree prune` */ }); }
  store.deleteRuns(unique);
  return { deleted: unique };
}

/** Run detail as shown by `chief runs show` and the web UI. */
export function runDetail(store: Store, runId: number) {
  const run = store.getRun(runId);
  if (!run) throw new EngineError(`run ${runId} not found`);
  const wf = store.getWorkflow(run.workflow_id);
  // What each node received and, for a gate, what was answered: taken from the run's record. Only those
  // kinds are read — the transcript itself is megabytes and is not what this page needs (task 15.23).
  const sent = new Map<number, { kind: string; text: string }>();
  const answers = new Map<number, string>();
  for (const m of store.runInputs(runId)) {
    if (m.node_run_id == null) continue;
    if (["prompt", "stdin", "gate_question"].includes(m.kind) && (!sent.has(m.node_run_id) || m.kind === "gate_question")) sent.set(m.node_run_id, { kind: m.kind, text: m.content });
    if (m.kind === "gate_answer") answers.set(m.node_run_id, m.content);
  }
  return {
    run: { ...run, workflow_name: wf?.name ?? null },
    node_runs: store.nodeRuns(runId).map((n) => ({
      ...n,
      // `appended_at` is where the step's own prompt ends and chief's own text starts (the earlier results, the result
      // contract, the MCP sentence), so the page can say which is which instead of showing one undivided block.
      io: { input_kind: sent.get(n.id)?.kind ?? null, input: sent.get(n.id)?.text ?? null, appended_at: typeof n.input?.authored_chars === "number" ? n.input.authored_chars : null, answer: answers.get(n.id) ?? null, reply: typeof n.state?.reply === "string" && n.state.reply ? n.state.reply : null },
    })),
    gates: store.gates({ runId }),
    // The workflow as it is now, when it has changed since the run started: the run page offers its
    // steps' prompts and models to an unfinished step of the run.
    current: wf && wf.version !== run.workflow_version ? { version: wf.version, nodes: wf.definition.nodes } : null,
    side_effects: store.sideEffects({ runId }),
    messages: store.messageCount(runId),
    budget: effectiveBudget(store, run),
  };
}
