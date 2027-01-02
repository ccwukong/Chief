import { getPreset, listPresets, presetFor, presetRequest } from "../mcp-presets.ts";
import { approveNotify, notifyState, PROTECTED_SETTINGS, testNotify } from "../notify-command.ts";
import { applyKeepAwake, checkKeepAwake, KEEP_AWAKE, keepAwakeState } from "./keep-awake.ts";
import { Hono } from "hono";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { ADAPTER_NAMES, availableAdapters, getAdapter } from "../adapters/index.ts";
import type { McpWriteRequest } from "../adapters/types.ts";
import { enabledProviders, providerChosenOff, providerLocated } from "../providers.ts";
import { askAboutRun, askAdapter, askConversation, assistantAdapterFor, assistantModelFor, checkPlace, explainsFailures, isAnswering, assistantAnswer, assistantActions, assistantConversation, assistantTooling, cancelAssistantAnswer } from "../ask.ts";
import { answerGate, concurrencyBlock, driveRun, EngineError, requestCancel, requestPause, rerunRun, resumeRun, startRun } from "../engine/engine.ts";
import { addInputSet, fetchTemplate, listTemplates, fetchWorkflowText, TEMPLATES_REPO, addSchedule, approveWorkflow, cloneWorkflow, ConflictError, deleteRuns, doctor, ensureMcp, inputSetValues, knownFolders, listModels, refreshMcp, pendingApprovals, refinePrompt, runDetail, changeStep, workflowCost, setModelForSteps, setInputSet, readiness, setStepModel, saveDefinition, setSchedule, validateFull, openRunFolder } from "../ops.ts";
import { log, logDebug, logging } from "../log.ts";
import { keptFile } from "../files.ts";
import { generatePatterns } from "../patterns.ts";
import { BACKUP_MODEL, checkBackupSetting } from "../model-checks.ts";
import { checkModels, checkReady } from "../ready.ts";
import { saveGists } from "../knowledge.ts";
import { generateTakeaway, takeawaysOn, withLesson } from "../takeaway.ts";
import { defaultWorkspace } from "../paths.ts";
import { runProcess } from "../util/proc.ts";
import { answerMcpAuth, beginMcpAuth, cancelMcpAuth, mcpAuthState, planMcpAuth } from "../mcp-auth.ts";
import { cancelMcpCommand, commandTemplate, mcpCommandState, runMcpCommand } from "../mcp-run.ts";
import { sandboxStatus } from "../sandbox/sandbox.ts";
import type { Store } from "../store/store.ts";
import { today } from "../today.ts";
import { TERMINAL_RUN } from "../store/types.ts";
import { parseText, toYaml, validateWorkflow } from "../workflow/load.ts";
import { describeInputs, mergeInputs, unansweredInputs, unansweredInputsMessage } from "../workflow/inputs.ts";
import { describeCron, minuteKey, nextRun } from "../util/cron.ts";

/** See /api/meta. Keep in step with REQUIRED_API in packages/web/src/app.tsx. */
export const API_LEVEL = 22;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".map": "application/json", ".woff2": "font/woff2",
};

export interface WebAssets { get(path: string): { body: Uint8Array | string; type: string } | null }

/** Built web UI from disk (development). The compiled binary embeds it instead. */
export function diskAssets(dir: string): WebAssets {
  return {
    get(path) {
      const file = normalize(join(dir, path));
      if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) return null;
      return { body: readFileSync(file), type: MIME[extname(file)] ?? "application/octet-stream" };
    },
  };
}

const expandHome = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : resolve(p));

/**
 * REST + SSE API. Local only: there is no auth, so requests must come from this machine's
 * browser to this exact origin (guards against DNS rebinding and cross-site requests).
 */
export function createApp(store: Store, opts: { port: () => number; assets: WebAssets | null }) {
  const app = new Hono();
  const active = new Map<number, Promise<unknown>>();

  /**
   * Only a pending run is queued, at `max-runs` (17.6) or its workflow's `max-concurrent` (21.2); a resumed or
   * gate-answered run is never held back.
   */
  const launch = (runId: number, o: { retryFailed?: boolean } = {}) => {
    const cap = Number(store.getSetting<number>("max-runs", 4)) || 0;
    const run = store.getRun(runId);
    if (run?.status === "pending" && !active.has(runId)) {
      if (cap > 0 && active.size >= cap) {
        if (!run.queued) { store.updateRun(runId, { queued: 1 }); store.addEvent(runId, "run_queued", { running: active.size, "max-runs": cap }); }
        return;
      }
      const held = concurrencyBlock(store, run);
      if (held) {
        if (!run.queued) { store.updateRun(runId, { queued: 1 }); store.addEvent(runId, "run_queued", { "max-concurrent": held.limit, open: held.open }); }
        return;
      }
    }
    const p = driveRun(store, runId, o)
      .catch((e) => store.addEvent(runId, "engine_error", { error: e?.message ?? String(e) }))
      .finally(() => { if (active.get(runId) === p) active.delete(runId); startQueued(); });
    active.set(runId, p);
  };
  /** Queued by `launch`, or started by a detached workflow step. */
  const startQueued = () => {
    const cap = Number(store.getSetting<number>("max-runs", 4)) || 0;
    for (const run of store.queuedRuns()) {
      if (cap > 0 && active.size >= cap) return;
      if (!active.has(run.id)) launch(run.id);
    }
  };

  // Changes and failures are logged; the UI's polling chatter only with CHIEF_LOG=debug.
  const errors = new WeakMap<object, string>();
  app.use("*", async (c, next) => {
    const t0 = performance.now();
    await next();
    if (!logging()) return;
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/api/")) return logDebug(`${c.req.method} ${path} ${c.res.status}`);
    const ms = Math.round(performance.now() - t0);
    const failed = c.res.status >= 400;
    const chatter = c.req.method === "GET" || path.startsWith("/api/drafts") || (c.req.method === "POST" && path === "/api/workflows/validate");
    const line = `${c.req.method} ${path}${c.req.url.includes("?") ? "?" + new URL(c.req.url).searchParams : ""} ${c.res.status} ${ms}ms${failed && errors.has(c.req.raw) ? `: ${errors.get(c.req.raw)}` : ""}`;
    if (failed || !chatter) log(line); else logDebug(line);
  });

  app.use("*", async (c, next) => {
    const allowed = new Set([`127.0.0.1:${opts.port()}`, `localhost:${opts.port()}`]);
    const host = c.req.header("host") ?? "";
    if (!allowed.has(host)) return c.json({ error: "forbidden host" }, 403);
    const origin = c.req.header("origin");
    if (origin && !allowed.has(origin.replace(/^https?:\/\//, ""))) return c.json({ error: "forbidden origin" }, 403);
    await next();
  });

  // Otherwise browsers may heuristically cache GETs (15.8).
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.onError((e, c) => {
    errors.set(c.req.raw, e instanceof SyntaxError ? "request body is not valid JSON" : e.message);
    if (e instanceof EngineError) return c.json({ error: e.message }, e instanceof ConflictError ? 409 : /not found/.test(e.message) ? 404 : 400);
    if (e instanceof SyntaxError) return c.json({ error: "request body is not valid JSON" }, 400);
    console.error(e);
    return c.json({ error: e.message }, 500);
  });

  const id = (v: string, what: string) => {
    const n = Number(v);
    if (!Number.isInteger(n)) throw new EngineError(`${what} must be a number`);
    return n;
  };
  const body = async (c: any) => {
    const b = await c.req.json();
    if (!b || typeof b !== "object") throw new EngineError("request body must be a JSON object");
    return b;
  };

  // ── environment ─────────────────────────────────────────────────────────
  app.get("/api/doctor", async (c) => c.json(await doctor(store)));
  app.get("/api/meta", (c) => c.json({
    api: API_LEVEL,
    templates_repo: TEMPLATES_REPO,
    // Excludes CLIs switched off in Settings (15.14).
    adapters: enabledProviders(store),
    /** Switched on and installed; empty means no run can start (15.15). */
    usable_adapters: ADAPTER_NAMES.filter((n) => !providerChosenOff(store, n) && providerLocated(store, n)),
    providers: ADAPTER_NAMES.map((name) => ({ name, enabled: !providerChosenOff(store, name), found: providerLocated(store, name) })),
    found_providers: store.getSetting<string[]>("providers.found", []),
    default_adapter: (() => { const d = store.getSetting("default-adapter", "claude-code"); return enabledProviders(store).includes(d) ? d : (enabledProviders(store)[0] ?? d); })(),
    sandbox: sandboxStatus(), workspace_dir: (store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace()), default_workspace_dir: defaultWorkspace(),
    /** CLIs whose own command adds/removes servers; chief never writes a CLI's config file (15.56). */
    mcp_writable: ADAPTER_NAMES.filter((n) => typeof getAdapter(store, n).mcpWrite === "function"),
    mcp_auth: ADAPTER_NAMES.filter((n) => typeof getAdapter(store, n).mcpAuth === "function"),
    mcp_logout: ADAPTER_NAMES.filter((n) => { const a = getAdapter(store, n); return typeof a.mcpAuth === "function" && !!a.mcpAuth({ action: "logout", name: "probe", cwd: "/" }); }),
  }));

  // MCP servers are per folder in the CLIs. The resolved folder is returned in X-Mcp-Folder.
  const workspace = () => expandHome(store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace());
  // `spawn` fails with ENOENT on a missing cwd: `unitDir` creates the workspace, else falls back to the nearest ancestor.
  const existingDir = (dir: string) => { let d = resolve(dir); while (!existsSync(d) && dirname(d) !== d) d = dirname(d); return d; };
  /** chief's slug (`google-docs`) → the CLI's own name (`claude.ai Google Docs`), which its commands need. */
  const cliName = (adapter: string, slug: string): string => {
    const row = store.mcpServers(adapter).find((r) => r.name === slug);
    const own = row?.config?.cli_name;
    // A name starting with `-` would be read as a flag.
    return typeof own === "string" && own.trim() && !own.trim().startsWith("-") ? own.trim() : slug;
  };
  /** Commands about a local-scope server must run in its folder, or the CLI cannot see it. */
  const serverFolder = (adapter: string, slug: string): string | null => {
    const row = store.mcpServers(adapter).find((r) => r.name === slug);
    return row?.folder && existsSync(row.folder) ? row.folder : null;
  };
  /** null when unreadable: not evidence that nothing changed. */
  const readServers = async (adapter: string, folder: string) => {
    try { return await getAdapter(store, adapter).discoverMcp(folder); } catch { return null; }
  };
  const unitDir = () => {
    const want = resolve(workspace());
    try { mkdirSync(want, { recursive: true }); return want; } catch { return existingDir(want); }
  };
  app.get("/api/mcp", async (c) => {
    const wf = c.req.query("workflow") ? store.getWorkflow(c.req.query("workflow")!) : null;
    const typed = c.req.query("base_dir");
    const name = c.req.query("name");
    const folder = resolve(typed ? expandHome(typed) : wf?.base_dir ?? (name ? join(workspace(), name) : workspace()));
    const stale = availableAdapters().filter((a) => c.req.query("refresh") || Date.now() - store.mcpReadAt(a, folder) > 5 * 60_000);
    if (stale.length) await refreshMcp(store, stale, [folder]);
    c.header("X-Mcp-Folder", folder);
    return c.json(store.mcpServers(undefined, folder));
  });
  app.post("/api/mcp/refresh", async (c) => {
    const folders = knownFolders(store, workspace());
    return c.json({ result: await refreshMcp(store, availableAdapters(), folders), folders, servers: store.mcpServers(undefined, resolve(workspace())) });
  });

  /**
   * Runs the CLI's own command, never writes its config. `dryRun` returns the argv only. No shell; env/header values
   * are redacted from the reply. A CLI without `mcpWrite` gets a 409.
   */
  const applyMcp = async (b: any): Promise<[unknown, 200 | 400 | 409]> => {
    const adapter = getAdapter(store, String(b?.adapter ?? ""));
    if (!adapter) throw new EngineError(`unknown agent CLI "${b?.adapter}"`);
    const action = b?.action === "remove" ? "remove" : b?.action === "add" ? "add" : null;
    if (!action) throw new EngineError('action must be "add" or "remove"');
    const name = String(b?.name ?? "").trim();
    if (!name) throw new EngineError("a server name is needed");
    // The name reaches an argv: no leading dash, no metacharacters.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new EngineError("a server name may use letters, digits, dots, dashes and underscores, and must not start with a dash");
    if (!adapter.mcpWrite) {
      return [{ error: `${adapter.name} has no command for this: its MCP configuration is a file, and Chief does not write it` }, 409];
    }
    const req: McpWriteRequest = {
      action, name,
      transport: b?.transport === "http" || b?.transport === "sse" || b?.transport === "stdio" ? b.transport : undefined,
      command: typeof b?.command === "string" ? b.command : undefined,
      args: Array.isArray(b?.args) ? b.args.map(String) : undefined,
      url: typeof b?.url === "string" ? b.url : undefined,
      env: Array.isArray(b?.env) ? b.env.map(String) : undefined,
      header: Array.isArray(b?.header) ? b.header.map(String) : undefined,
      scope: typeof b?.scope === "string" ? b.scope : undefined,
      cwd: unitDir(),
    };
    if (action === "add") {
      if (req.transport === "stdio" || (!req.transport && !req.url)) {
        if (!req.command?.trim()) throw new EngineError("a stdio server needs a command to run, like npx");
      } else if (!req.url?.trim()) throw new EngineError("an http server needs a URL");
    }
    if (action === "remove") req.name = cliName(adapter.name, req.name);
    const plan = adapter.mcpWrite(req);
    if (b?.dryRun) return [{ command: plan.command, note: plan.note ?? null, ran: false }, 200];
    const r = await runProcess({ argv: plan.argv, cwd: req.cwd, timeoutMs: 120_000, env: process.env as Record<string, string> });
    // 21.4: a value given as a secret never comes back, even if the CLI prints it.
    const secrets = [...(req.env ?? []).map((e) => e.slice(e.indexOf("=") + 1)), ...(req.header ?? []).map((h) => h.slice(h.indexOf(":") + 1).trim())].filter((x) => x.length >= 4);
    const mask = (t: string) => secrets.reduce((acc, x) => acc.split(x).join("••••••"), t);
    const out = { code: r.code, stdout: mask(r.stdout.trim()), stderr: mask(r.stderr.trim()), spawnError: r.spawnError ?? null, timedOut: r.timedOut };
    const ok = r.code === 0 && !r.spawnError;
    // Verified by reading the list back, not by the exit code.
    const after = ok ? await refreshMcp(store, [adapter.name], [req.cwd]) : null;
    // 25.9: every other folder sees the change too; its list is read again without holding the answer up.
    if (ok) void refreshMcp(store, [adapter.name], knownFolders(store, workspace()).filter((f) => f !== req.cwd)).catch(() => { /* read again when it is next needed */ });
    return [{ command: plan.command, ok, ran: true, ...out, after: after?.[adapter.name] ?? null }, ok ? 200 : 400];
  };
  app.post("/api/mcp/apply", async (c) => { const [json, status] = await applyMcp(await body(c)); return c.json(json, status); });

  // ── recommended MCP servers (21.4) ──────────────────────────────────────
  app.get("/api/mcp/presets", async (c) => {
    const adapter = String(c.req.query("adapter") || store.getSetting("default-adapter", "claude-code"));
    return c.json({ adapter, presets: (await listPresets()).map((p) => presetFor(store, adapter, p, unitDir())) });
  });
  /** The preset's request, through the same plan, checks and redaction as `/api/mcp/apply`; `dryRun` is the preview. */
  app.post("/api/mcp/presets/:id/apply", async (c) => {
    const b = await body(c);
    const p = await getPreset(c.req.param("id"));
    const values: Record<string, string> = {};
    for (const v of p.values) {
      const typed = typeof b?.values?.[v.name] === "string" ? b.values[v.name].trim() : "";
      if (!typed && !b?.dryRun) throw new EngineError(`${v.label} is needed`);
      if (typed) values[v.name] = typed;
    }
    const req = presetRequest(p, String(b?.name ?? p.id).trim(), values, unitDir());
    const [json, status] = await applyMcp({ adapter: b?.adapter, action: "add", name: req.name, transport: req.transport, command: req.command, args: req.args, url: req.url, env: req.env, header: req.header, scope: req.scope, dryRun: !!b?.dryRun });
    return c.json(json, status);
  });

  /** Returns the text; nothing is stored. */
  app.post("/api/prompts/refine", async (c) => {
    const b = await body(c);
    const str = (x: unknown) => (typeof x === "string" && x ? x : undefined);
    return c.json(await refinePrompt(store, { text: b.text, kind: str(b.kind), adapter: str(b.adapter), model: str(b.model) }));
  });
  app.get("/api/models", async (c) => c.json(await listModels(store, c.req.query("adapter") || store.getSetting("default-adapter", "claude-code"), !!c.req.query("refresh"))));

  app.get("/api/settings", (c) => c.json(store.allSettings()));
  app.put("/api/settings", async (c) => {
    const b = await body(c);
    // 21.3: an approval is the person's explicit act (POST /api/notify/approve), never a settings write.
    const refused = Object.keys(b ?? {}).filter((k) => PROTECTED_SETTINGS.has(k));
    if (refused.length) throw new EngineError(`${refused.join(", ")} is set only by approving: use Approve in Settings or \`chief notify approve\``);
    if (KEEP_AWAKE in (b ?? {})) checkKeepAwake(b[KEEP_AWAKE]);
    if (BACKUP_MODEL in (b ?? {})) { try { checkBackupSetting(b[BACKUP_MODEL]); } catch (e: any) { throw new EngineError(e.message); } }
    for (const [k, v] of Object.entries(b)) store.setSetting(k, v);
    if (KEEP_AWAKE in (b ?? {})) applyKeepAwake(store);
    return c.json(store.allSettings());
  });
  // 21.6: whether this server is keeping the Mac awake, and why not.
  app.get("/api/keep-awake", (c) => c.json(keepAwakeState(store)));

  // ── notification command (21.3) ─────────────────────────────────────────
  app.get("/api/notify", (c) => c.json(notifyState(store)));
  app.post("/api/notify/approve", (c) => c.json(approveNotify(store)));
  app.post("/api/notify/test", async (c) => c.json(await testNotify(store)));

  // ── workflows ───────────────────────────────────────────────────────────
  const wfOr404 = (name: string) => {
    const wf = store.getWorkflow(name);
    if (!wf) throw new EngineError(`workflow "${name}" not found`);
    return wf;
  };
  const save = (raw: unknown, b: any) => {
    const name = (raw as any)?.name;
    const existing = typeof name === "string" ? store.getWorkflow(name) ?? (typeof b.rename_from === "string" ? store.getWorkflow(b.rename_from) : null) : null;
    let baseDir: string | null = typeof b.base_dir === "string" && b.base_dir ? expandHome(b.base_dir) : existing?.base_dir ?? null;
    if (!baseDir && typeof name === "string") baseDir = join(expandHome((store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace())), name);
    const r = saveDefinition(store, raw, baseDir, { approve: !!b.approve, autosave: !!b.autosave, renameFrom: typeof b.rename_from === "string" ? b.rename_from : undefined });
    if (typeof b.rename_from === "string" && b.rename_from !== r.workflow.name && !store.getWorkflow(b.rename_from)) store.renameAssistantPlace(`workflow:${b.rename_from}`, `workflow:${r.workflow.name}`);
    // Not on autosave: the path may still be being typed.
    if (!b.autosave && r.workflow.base_dir) mkdirSync(r.workflow.base_dir, { recursive: true });
    return { name: r.workflow.name, version: r.workflow.version, base_dir: r.workflow.base_dir, warnings: r.warnings, approvals: r.approvals };
  };

  /** Live workflows by default; `?archived=1` for archived ones. */
  app.get("/api/workflows", (c) => {
    const only = c.req.query("archived");
    const rows = only === "1" ? store.archivedWorkflows() : only === "all" ? store.listWorkflows() : store.liveWorkflows();
    const latest = new Map(store.latestRunPerWorkflow().map((r) => [r.workflow_id, { id: r.id, status: r.status }]));
    return c.json(rows.map((w) => ({
      name: w.name, version: w.version, description: w.definition.description ?? null, nodes: w.definition.nodes.length,
      updated_at: w.updated_at, archived: w.archived_at != null, archived_at: w.archived_at, runs: store.countWorkflowRuns(w.id),
      input_sets: store.countInputSets(w.id),
      asks: describeInputs(w.definition).length,
      last_run: latest.get(w.id) ?? null,
    })));
  });
  app.post("/api/workflows/validate", async (c) => {
    const b = await body(c);
    let raw: unknown;
    try { raw = typeof b.yaml === "string" ? parseText(b.yaml) : b.definition; } catch (e: any) { return c.json({ ok: false, errors: [`cannot parse: ${e.message}`], warnings: [], environment: [], estimates: [] }); }
    const name = (raw as any)?.name;
    const existing = typeof name === "string" ? store.getWorkflow(name) : null;
    const baseDir = typeof b.base_dir === "string" && b.base_dir ? expandHome(b.base_dir) : existing?.base_dir ?? join(expandHome((store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace())), String(name ?? "unnamed"));
    const parsed = validateWorkflow(raw);
    if (parsed.ok) await ensureMcp(store, parsed.workflow!, baseDir, 30_000);
    const { workflow, ...v } = validateFull(store, raw, baseDir, existing?.id ?? null) as any;
    return c.json({ ...v, definition: workflow ?? null });
  });
  /** 26.2: { workflow } or { definition, base_dir? }; `again` asks a model that was refused a moment ago once more. */
  app.post("/api/workflows/ready", async (c) => {
    const b = await body(c);
    const wf = typeof b.workflow === "string" ? wfOr404(b.workflow) : null;
    const parsed = validateWorkflow(wf ? wf.definition : b.definition);
    if (!parsed.ok) return c.json({ state: "blocked", items: parsed.errors.map((text) => ({ text })) });
    const dir = wf?.base_dir ?? (typeof b.base_dir === "string" && b.base_dir ? expandHome(b.base_dir) : join(workspace(), parsed.workflow!.name));
    await ensureMcp(store, parsed.workflow!, dir, b.again ? 0 : 30_000);
    return c.json(await checkReady(store, parsed.workflow!, dir, wf?.id ?? null, { again: !!b.again }));
  });
  app.post("/api/workflows/import", async (c) => {
    const b = await body(c);
    if (typeof b.yaml !== "string") throw new EngineError("`yaml` is required");
    let raw: unknown;
    try { raw = parseText(b.yaml); } catch (e: any) { throw new EngineError(`cannot parse: ${e.message}`); }
    return c.json(save(raw, b), 201);
  });
  /** From the templates repository (17.14). */
  app.get("/api/workflows/templates", async (c) => c.json({ templates: await listTemplates(), repo: TEMPLATES_REPO }));
  /** Fetch only (15.133): nothing is saved; the designer puts it on the canvas. */
  app.post("/api/workflows/fetch", async (c) => {
    const b = await body(c);
    if (typeof b.template === "string" && b.template.trim()) {
      const { text, url, folder } = await fetchTemplate(b.template);
      return c.json({ yaml: text, url, template: folder });
    }
    if (typeof b.url !== "string" || !b.url.trim()) throw new EngineError("`template` or `url` is required");
    const { text, url } = await fetchWorkflowText(b.url);
    return c.json({ yaml: text, url });
  });
  // 19.7: what a workflow costs, from its own completed runs.
  app.get("/api/workflows/:name/cost", (c) => c.json(workflowCost(store, c.req.param("name"))));
  app.get("/api/workflows/:name", (c) => {
    const wf = wfOr404(c.req.param("name"));
    return c.json({ name: wf.name, version: wf.version, base_dir: wf.base_dir, definition: wf.definition, input_refs: describeInputs(wf.definition), approvals: pendingApprovals(store, wf), updated_at: wf.updated_at, archived: wf.archived_at != null, archived_at: wf.archived_at, runs: store.countWorkflowRuns(wf.id) });
  });
  app.put("/api/workflows/:name", async (c) => {
    const b = await body(c);
    if (b.definition?.name !== c.req.param("name")) throw new EngineError("the definition's name must match the URL");
    return c.json(save(b.definition, b));
  });
  app.get("/api/workflows/:name/export", (c) => {
    const wf = wfOr404(c.req.param("name"));
    return c.req.query("format") === "json" ? c.json(wf.definition) : c.text(toYaml(wf.definition), 200, { "Content-Type": "text/yaml; charset=utf-8" });
  });
  app.post("/api/workflows/:name/clone", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const r = cloneWorkflow(store, c.req.param("name"), { name: typeof b?.name === "string" ? b.name : undefined, workspace: workspace() });
    return c.json({ name: r.workflow.name, version: r.workflow.version, base_dir: r.workflow.base_dir, from: r.from, warnings: r.warnings, approvals: r.approvals }, 201);
  });
  app.post("/api/workflows/:name/approve", (c) => c.json(approveWorkflow(store, c.req.param("name"))));
  /** Archiving hides a workflow and stops its schedules but deletes nothing, so its runs still resolve (15.2). */
  app.post("/api/workflows/:name/archive", (c) => {
    const wf = wfOr404(c.req.param("name"));
    if (wf.archived_at) return c.json({ error: `workflow "${wf.name}" is already archived` }, 409);
    store.setWorkflowArchived(wf.id, true);
    return c.json({ name: wf.name, archived: true, runs: store.countWorkflowRuns(wf.id) });
  });
  app.post("/api/workflows/:name/unarchive", (c) => {
    const wf = wfOr404(c.req.param("name"));
    if (!wf.archived_at) return c.json({ error: `workflow "${wf.name}" is not archived` }, 409);
    store.setWorkflowArchived(wf.id, false);
    return c.json({ name: wf.name, archived: false });
  });
  /** Only a workflow with no runs may be deleted: runs reference its row. */
  app.delete("/api/workflows/:name", (c) => {
    const wf = wfOr404(c.req.param("name"));
    const runs = store.countWorkflowRuns(wf.id);
    if (runs) return c.json({ error: `workflow "${wf.name}" has ${runs} run${runs === 1 ? "" : "s"}, and a run is kept in full. Archive it instead: that hides it from every list and stops its schedules, and keeps the runs.` }, 409);
    store.deleteWorkflow(wf.id);
    return c.json({ ok: true });
  });

  /**
   * Replies with a flow id the page polls (`GET /api/mcp/auth/:id`); OAuth cannot be awaited in a request. The CLI keeps
   * the token; the redirect goes to the child's stdin and is never stored or logged.
   */
  app.post("/api/mcp/auth", async (c) => {
    const b = await body(c);
    const adapter = getAdapter(store, String(b?.adapter ?? ""));
    if (!adapter) throw new EngineError(`unknown agent CLI "${b?.adapter}"`);
    if (!adapter.mcpAuth) return c.json({ error: `${adapter.name} has no command for signing in` }, 409);
    const action = b?.action === "logout" ? "logout" : "login";
    const name = String(b?.name ?? "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new EngineError("a server name may use letters, digits, dots, dashes and underscores, and must not start with a dash");
    // Account-level connectors (`claude.ai …`) are refused by the CLI's login command, with exit code 0.
    const row = store.mcpServers(adapter.name).find((r) => r.name === name);
    if (row?.config?.scope === "connector") {
      return c.json({ error: `${row.config?.cli_name ?? name} is a connector of your Claude account, not one of ${adapter.name}'s own servers: sign in to it from Claude itself` }, 409);
    }
    const folder = serverFolder(adapter.name, name) ?? unitDir();
    const opts: { action: "login" | "logout"; name: string; cwd: string; verify?: () => Promise<boolean> } = { action, name: cliName(adapter.name, name), cwd: folder };
    if (!b?.dryRun) {
      // Success means the status moved, whatever the exit code.
      const before = await readServers(adapter.name, folder);
      const statusOf = (list: { name: string; config: any }[] | null) => list?.find((s) => s.name === name)?.config?.status ?? null;
      const was = statusOf(before);
      opts.verify = async () => {
        const now = statusOf(await readServers(adapter.name, folder));
        // Unreadable is not failure; only a known, unmoved status is.
        if (now === null) return true;
        return action === "login" ? now === "connected" : now !== "connected" || was === null;
      };
    }
    if (b?.dryRun) return c.json({ ...planMcpAuth(adapter, opts), ran: false });
    return c.json(beginMcpAuth(adapter, opts), 202);
  });
  app.get("/api/mcp/auth/:id", (c) => {
    const f = mcpAuthState(c.req.param("id"));
    if (!f) return c.json({ error: "no such sign-in" }, 404);
    if (f.finishedAt && f.action === "login" && f.status === "done") void refreshMcp(store, [f.adapter], [unitDir()]);
    return c.json(f);
  });
  app.post("/api/mcp/auth/:id", async (c) => {
    const b = await body(c);
    return c.json(answerMcpAuth(c.req.param("id"), String(b?.redirect ?? "")));
  });
  app.delete("/api/mcp/auth/:id", (c) => c.json(cancelMcpAuth(c.req.param("id"))));

  /** Replies with an id the page polls for output. No shell; see `mcp-run.ts` for the argv check that is the whole safety story. */
  app.get("/api/mcp/command/template", (c) => {
    const adapter = String(c.req.query("adapter") ?? "");
    if (!ADAPTER_NAMES.includes(adapter as (typeof ADAPTER_NAMES)[number])) throw new EngineError(`unknown agent CLI "${adapter}"`);
    return c.json({ template: commandTemplate(store, adapter) });
  });
  app.post("/api/mcp/command", async (c) => {
    const b = await body(c);
    const adapter = String(b?.adapter ?? "");
    if (!ADAPTER_NAMES.includes(adapter as (typeof ADAPTER_NAMES)[number])) throw new EngineError(`unknown agent CLI "${adapter}"`);
    return c.json(runMcpCommand(store, adapter, String(b?.command ?? ""), unitDir()), 202);
  });
  app.get("/api/mcp/command/:id", (c) => {
    const r = mcpCommandState(c.req.param("id"));
    if (!r) return c.json({ error: "no such command" }, 404);
    if (r.finishedAt && r.status === "done") void refreshMcp(store, [r.adapter], [unitDir()]);
    return c.json(r);
  });
  app.delete("/api/mcp/command/:id", (c) => c.json(cancelMcpCommand(c.req.param("id"))));

  // ── runs ────────────────────────────────────────────────────────────────
  app.get("/api/runs", (c) => {
    const name = c.req.query("workflow");
    const wf = name ? wfOr404(name) : null;
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 500);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    c.header("X-Total-Count", String(store.countRuns(wf?.id)));
    return c.json(store.listRuns(limit, wf?.id, offset).map(({ definition: _d, ...r }) => r));
  });
  /** All or nothing: an active run stops the batch. */
  app.post("/api/runs/delete", async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.ids) || !b.ids.every((x: unknown) => Number.isInteger(x) && (x as number) > 0)) throw new EngineError("`ids` must be a list of run ids");
    return c.json(deleteRuns(store, b.ids));
  });
  app.delete("/api/runs/:id", (c) => c.json(deleteRuns(store, [id(c.req.param("id"), "run id")])));
  // ── takeaways (16.10–16.12) ─────────────────────────────────────────────
  const takeawayView = (t: any) => (t ? { ...t, steps_exist: !t.source_deleted_at } : null);
  app.get("/api/takeaways", (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 25) || 25, 1), 200);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const filter = { workflow: c.req.query("workflow") || undefined, q: c.req.query("q") || undefined };
    c.header("X-Total-Count", String(store.countTakeaways(filter)));
    return c.json(store.listTakeaways({ ...filter, limit, offset }).map(takeawayView));
  });
  app.get("/api/runs/:id/takeaway", (c) => {
    const runId = id(c.req.param("id"), "run id");
    return c.json({ takeaway: takeawayView(store.getTakeaway(runId)), on: (() => { const r = store.getRun(runId); return r ? takeawaysOn(store, r) : false; })() });
  });
  /** Answers at once with the pending row; the page polls. */
  app.post("/api/runs/:id/takeaway", (c) => {
    const runId = id(c.req.param("id"), "run id");
    void generateTakeaway(store, runId).catch(() => { /* recorded on the row */ });
    return c.json({ takeaway: takeawayView(store.getTakeaway(runId)) }, 202);
  });
  app.patch("/api/takeaways/:id", async (c) => {
    const tid = id(c.req.param("id"), "takeaway id");
    if (!store.takeawayById(tid)) throw new EngineError(`takeaway ${tid} not found`);
    const b = await body(c);
    if (typeof b.note !== "string") throw new EngineError("`note` must be text");
    store.setTakeawayNote(tid, b.note.slice(0, 20_000));
    return c.json(takeawayView(store.takeawayById(tid)));
  });
  app.delete("/api/takeaways/:id", (c) => {
    const tid = id(c.req.param("id"), "takeaway id");
    const row = store.takeawayById(tid);
    if (!row) throw new EngineError(`takeaway ${tid} not found`);
    store.detachTakeaway(tid);
    for (const k of store.knowledgeFor(row.workflow_name)) {
      if (!k.sources.length && !k.pinned && k.status !== "dismissed") store.deleteKnowledge(k.id);
    }
    store.deleteTakeaway(tid);
    return c.json({ deleted: tid });
  });
  const knowledgeView = (k: any) => ({
    ...k,
    sources: (k.sources ?? []).map((s: any) => ({ ...s, deleted: s.run_id ? !store.getRun(s.run_id) : false })),
  });
  const gistList = (c: any) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const run = Number(c.req.query("run") || 0) || undefined;
    const filter = { workflow: c.req.query("workflow") || undefined, q: c.req.query("q") || undefined, run };
    c.header("X-Total-Count", String(store.countKnowledge(filter)));
    return c.json(store.listKnowledge({ ...filter, limit, offset }).map(knowledgeView));
  };
  app.get("/api/gists", gistList);
  app.get("/api/knowledge", gistList);
  app.post("/api/runs/:id/gists", async (c) => {
    const runId = id(c.req.param("id"), "run id");
    const run = store.getRun(runId);
    if (!run) throw new EngineError(`run ${runId} not found`);
    if (run.status !== "completed") throw new EngineError(`run ${runId} is ${run.status}: gists are saved from a run that completed`);
    const b = await body(c);
    const picked = Array.isArray(b.picked) ? b.picked.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0) : [];
    const note = typeof b.note === "string" ? b.note : "";
    if (!picked.length && !note.trim()) throw new EngineError("pick a gist or write your own");
    const saved = saveGists(store, run, store.getTakeaway(runId), picked, note);
    return c.json(saved.map(knowledgeView), 201);
  });
  app.delete("/api/gists/:id", (c) => {
    const gid = id(c.req.param("id"), "gist id");
    if (!store.knowledgeById(gid)) throw new EngineError(`gist ${gid} not found`);
    store.deleteKnowledge(gid);
    return c.json({ deleted: gid });
  });
  app.patch("/api/knowledge/:id", async (c) => {
    const kid = id(c.req.param("id"), "knowledge id");
    if (!store.knowledgeById(kid)) throw new EngineError(`knowledge ${kid} not found`);
    const b = await body(c);
    if (typeof b.note !== "string") throw new EngineError("`note` must be text");
    store.updateKnowledge(kid, { note: b.note.slice(0, 20_000) });
    return c.json(knowledgeView(store.knowledgeById(kid)));
  });
  app.post("/api/knowledge/:id/dismiss", (c) => {
    const kid = id(c.req.param("id"), "knowledge id");
    if (!store.knowledgeById(kid)) throw new EngineError(`knowledge ${kid} not found`);
    store.updateKnowledge(kid, { status: "dismissed" });
    return c.json(knowledgeView(store.knowledgeById(kid)));
  });
  app.post("/api/knowledge/:id/pin", (c) => {
    const kid = id(c.req.param("id"), "knowledge id");
    const row = store.knowledgeById(kid);
    if (!row) throw new EngineError(`knowledge ${kid} not found`);
    store.updateKnowledge(kid, { pinned: 1, status: "standing" });
    return c.json(knowledgeView(store.knowledgeById(kid)));
  });
  app.post("/api/knowledge/:id/apply", (c) => {
    const kid = id(c.req.param("id"), "knowledge id");
    const row = store.knowledgeById(kid);
    if (!row) throw new EngineError(`knowledge ${kid} not found`);
    if (row.kind !== "change" || !row.step) throw new EngineError("this idea does not name a step to add it to");
    const wf = store.getWorkflow(row.workflow_name);
    if (!wf) throw new EngineError(`workflow "${row.workflow_name}" no longer exists`);
    const next = withLesson(wf.definition, row.step, row.statement);
    if (!next) throw new EngineError(`step "${row.step}" has no prompt to add it to`);
    const r = saveDefinition(store, next, wf.base_dir, { autosave: true });
    return c.json({ workflow: r.workflow.name, step: row.step });
  });
  /** Writes a new working copy (draft), not a saved version. */
  app.post("/api/takeaways/:id/apply-lesson", async (c) => {
    const tid = id(c.req.param("id"), "takeaway id");
    const t = store.takeawayById(tid);
    if (!t) throw new EngineError(`takeaway ${tid} not found`);
    const b = await body(c);
    const lesson = t.body?.lessons?.[Number(b.index)];
    if (!lesson?.step) throw new EngineError("that lesson does not name a step to add it to");
    const wf = store.getWorkflow(t.workflow_name);
    if (!wf) throw new EngineError(`workflow "${t.workflow_name}" no longer exists`);
    const next = withLesson(wf.definition, lesson.step, lesson.text);
    if (!next) throw new EngineError(`step "${lesson.step}" has no prompt to add it to (it may have been renamed or removed)`);
    const r = saveDefinition(store, next, wf.base_dir, { autosave: true });
    return c.json({ workflow: r.workflow.name, step: lesson.step });
  });

  /** Patterns across runs (16.14). */
  const patternsView = () => {
    const latest = store.latestPatterns(), ready = store.latestReadyPatterns();
    return { patterns: ready, pending: latest?.status === "pending", error: latest?.status === "failed" ? latest.error : null, fresh: store.takeawaysSince(ready?.through_takeaway_id ?? 0), takeaways: store.countTakeaways() };
  };
  app.get("/api/patterns", (c) => c.json(patternsView()));
  app.post("/api/patterns", (c) => {
    void generatePatterns(store).catch(() => { /* recorded on its row */ });
    return c.json(patternsView(), 202);
  });

  app.get("/api/runs/:id/transcript", (c) => {
    const runId = id(c.req.param("id"), "run id");
    if (!store.getRun(runId)) throw new EngineError(`run ${runId} not found`);
    return c.json(store.messages(runId, { afterId: Number(c.req.query("after") ?? 0) || 0, nodeId: c.req.query("node") || undefined }));
  });
  /** 25.1: what waits for the person, what is ready and what comes next. */
  app.get("/api/today", (c) => c.json(today(store)));

  const begin = async (b: any) => {
    if (typeof b.workflow !== "string") throw new EngineError("`workflow` is required");
    const target = store.getWorkflow(b.workflow);
    if (target?.archived_at) throw new EngineError(`workflow "${target.name}" is archived. Unarchive it to run it.`);
    // Create the folder first: its MCP servers are read from inside it.
    if (target?.base_dir) { try { mkdirSync(target.base_dir, { recursive: true }); } catch { /* reported by the run if it matters */ } }
    if (target) await ensureMcp(store, target.definition, target.base_dir ?? process.cwd());
    // An input set's values are snapshotted into the run (15.122); `inputs` in the body override them.
    let fromInputSet: { id: number; name: string } | null = null;
    let inputs: Record<string, unknown> = b.inputs ?? {};
    if (b.input_set !== undefined && b.input_set !== null) {
      const got = inputSetValues(store, Number(b.input_set), b.workflow);
      fromInputSet = { id: got.set.id, name: got.set.name };
      inputs = mergeInputs(got.values, inputs);
      // Readiness counts the set's values only, not the workflow's defaults.
      if (target) {
        const pending = unansweredInputs(target.definition, inputs);
        if (pending.length) throw new EngineError(unansweredInputsMessage(`run "${target.name}"`, pending));
      }
    }
    // 26.2: a model that would be refused at a later step stops the run here. A slow or unclear answer never does.
    if (target) {
      const { blocked } = await checkModels(store, target.definition, { waitMs: 20_000 });
      if (blocked.length) throw new EngineError(`"${target.name}" would fail, so it was not started:\n${blocked.map((i) => `- ${i.text}${i.command ? ` (${i.command})` : ""}`).join("\n")}`);
    }
    const run = startRun(store, b.workflow, inputs, b.budget ?? null, null, null, fromInputSet);
    launch(run.id);
    return run;
  };
  app.post("/api/runs", async (c) => c.json(runDetail(store, (await begin(await body(c))).id), 201));

  /**
   * 25.4: a workflow run once. It is stored and run like any other, then archived, so it is on no list until the person
   * keeps it (`/unarchive`). A name in use gets a number: running something once never changes a workflow.
   */
  const beginOnce = async (definition: any, inputs: unknown) => {
    const wanted = typeof definition?.name === "string" ? definition.name : "";
    let name = wanted;
    for (let n = 2; name && store.getWorkflow(name); n++) name = `${wanted}-${n}`;
    save({ ...definition, name }, {});
    const wf = wfOr404(name);
    let run;
    try { run = await begin({ workflow: name, inputs }); } catch (e) { store.deleteWorkflow(wf.id); throw e; }
    store.setWorkflowArchived(wf.id, true);
    return run;
  };
  app.post("/api/runs/once", async (c) => {
    const b = await body(c);
    if (!b.definition || typeof b.definition !== "object") throw new EngineError("`definition` is required: the workflow to run once");
    return c.json(runDetail(store, (await beginOnce(b.definition, b.inputs)).id), 201);
  });

  /** 25.3: the person's Start on Chief bot's card. One card starts one run, whoever asks again. */
  const starting = new Set<number>();
  app.post("/api/assistant/turns/:id/start", async (c) => {
    const turnId = id(c.req.param("id"), "answer id");
    const b = await c.req.json().catch(() => ({}));
    const turn = store.assistantMessage(turnId);
    if (!turn || turn.role !== "assistant") throw new EngineError(`answer ${turnId} not found`);
    const before = turn.meta?.started_run ? store.getRun(turn.meta.started_run) : null;
    if (before) return c.json(runDetail(store, before.id));
    if (starting.has(turnId)) return c.json({ error: "this run is already being started" }, 409);
    starting.add(turnId);
    try {
      const { run_offer: offer, proposal } = turn.meta ?? {};
      if (!offer && !proposal) throw new EngineError("this answer does not offer a run");
      const run = offer ? await begin({ workflow: offer.workflow, inputs: b?.inputs ?? offer.inputs }) : await beginOnce(proposal.definition, b?.inputs);
      store.patchAssistantMeta(turnId, { started_run: run.id });
      return c.json(runDetail(store, run.id), 201);
    } finally { starting.delete(turnId); }
  });
  /** A new run of the workflow as it is now, with the old run's inputs. */
  app.post("/api/runs/:id/rerun", async (c) => {
    const old = store.getRun(id(c.req.param("id"), "run id"));
    if (!old) throw new EngineError(`run ${c.req.param("id")} not found`);
    const target = store.getWorkflow(old.workflow_id);
    if (target?.base_dir) { try { mkdirSync(target.base_dir, { recursive: true }); } catch { /* reported by the run if it matters */ } }
    if (target) await ensureMcp(store, target.definition, target.base_dir ?? process.cwd());
    // Optional `from`: start at that step, reusing earlier results.
    const b = await c.req.json().catch(() => ({}));
    const run = rerunRun(store, old.id, b?.from == null || b.from === "" ? null : String(b.from));
    launch(run.id);
    return c.json(runDetail(store, run.id), 201);
  });
  app.get("/api/runs/:id", (c) => c.json(runDetail(store, id(c.req.param("id"), "run id"))));
  // 19.5: a file a step made, as kept by chief. Only a path the step's record lists is served.
  app.get("/api/runs/:id/files/:nodeRun", (c) => {
    const runId = id(c.req.param("id"), "run id");
    const nr = store.getNodeRun(id(c.req.param("nodeRun"), "step run id"));
    const path = c.req.query("path") ?? "";
    if (!nr || nr.run_id !== runId) throw new EngineError(`no such step in run ${runId}`);
    const full = keptFile(runId, nr.id, path, nr.state?.files);
    if (!full) return c.json({ error: `"${path}" is not a file this step made` }, 404);
    const name = path.split("/").pop() ?? "file";
    return new Response(new Uint8Array(readFileSync(full)), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${name.replace(/"/g, "")}"` } });
  });
  app.post("/api/runs/:id/pause", (c) => c.json({ run: requestPause(store, id(c.req.param("id"), "run id")) }));
  app.post("/api/runs/:id/cancel", (c) => c.json({ run: requestCancel(store, id(c.req.param("id"), "run id")) }));
  // 20.6: the run's copy of the repository in the person's editor.
  app.post("/api/runs/:id/open-folder", async (c) => c.json(await openRunFolder(store, id(c.req.param("id"), "run id"))));
  app.post("/api/runs/:id/resume", async (c) => {
    const runId = id(c.req.param("id"), "run id");
    const before = store.getRun(runId);
    if (before) await ensureMcp(store, before.definition, before.base_dir ?? process.cwd());
    const { run, retryFailed } = resumeRun(store, runId);
    launch(runId, { retryFailed });
    return c.json({ run });
  });
  /** Body: { model } (null or "" for the CLI's default). */
  app.post("/api/runs/:id/steps/:node/model", async (c) => {
    const b = await body(c);
    const runId = id(c.req.param("id"), "run id");
    const r = setStepModel(store, runId, c.req.param("node"), b.model == null ? null : String(b.model));
    return c.json({ from: r.from, to: r.to, changed: r.changed, ...runDetail(store, runId) });
  });
  /** { model, nodes: [...] } in one call, so steps cannot end up half-changed. */
  app.post("/api/runs/:id/steps/model", async (c) => {
    const b = await body(c);
    const runId = id(c.req.param("id"), "run id");
    if (!Array.isArray(b.nodes) || !b.nodes.length) throw new EngineError("give `nodes`: the steps to change");
    if (!("model" in b)) throw new EngineError("give the `model` to use (null for the CLI's own default)");
    const r = setModelForSteps(store, runId, b.model == null || b.model === "" ? null : String(b.model), b.nodes.map(String));
    return c.json({ ...r, ...runDetail(store, runId) });
  });
  /** { model?, prompt? } for an uncompleted step of a stopped run; this run only. */
  app.post("/api/runs/:id/steps/:node", async (c) => {
    const b = await body(c);
    const runId = id(c.req.param("id"), "run id");
    const patch: { model?: string | null; prompt?: string } = {};
    if ("model" in b) patch.model = b.model == null ? null : String(b.model);
    if ("prompt" in b) patch.prompt = String(b.prompt ?? "");
    if (!("model" in patch) && !("prompt" in patch)) throw new EngineError("give the step's new `model` or `prompt`");
    const r = changeStep(store, runId, c.req.param("node"), patch);
    return c.json({ changes: r.changes, restarted: r.restarted, changed: r.changed, ...runDetail(store, runId) });
  });
  app.get("/api/runs/:id/ask", (c) => {
    const runId = id(c.req.param("id"), "run id");
    const run = store.getRun(runId);
    if (!run) throw new EngineError(`run ${runId} not found`);
    return c.json({ adapter: askAdapter(store, run), conversation: askConversation(store, runId) });
  });
  /** { question, model? } (9.62). */
  app.post("/api/runs/:id/ask", async (c) => {
    const b = await body(c);
    return c.json(await askAboutRun(store, id(c.req.param("id"), "run id"), { question: String(b.question ?? ""), model: typeof b.model === "string" && b.model ? b.model : undefined }));
  });
  /** SSE. Polls the database, so runs driven by another chief process show up too. */
  app.get("/api/runs/:id/events", (c) => {
    const runId = id(c.req.param("id"), "run id");
    if (!store.getRun(runId)) throw new EngineError(`run ${runId} not found`);
    let after = Number(c.req.query("after") ?? c.req.header("last-event-id") ?? 0) || 0;
    if (c.req.query("format") === "json") return c.json(store.events(runId, after));
    const enc = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let lastBeat = Date.now();
        const send = (s: string) => { try { controller.enqueue(enc.encode(s)); } catch { clearInterval(timer); } };
        const tick = () => {
          const rows = store.events(runId, after);
          for (const e of rows) { after = e.id; send(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); }
          if (rows.length) lastBeat = Date.now();
          else if (Date.now() - lastBeat > 10_000) { lastBeat = Date.now(); send(": keep-alive\n\n"); }
          const run = store.getRun(runId);
          if (!rows.length && run && TERMINAL_RUN.includes(run.status) && !active.has(runId)) {
            send(`event: end\ndata: ${JSON.stringify({ status: run.status })}\n\n`);
            clearInterval(timer);
            try { controller.close(); } catch { /* already closed */ }
          }
        };
        tick();
        timer = setInterval(tick, 250);
      },
      cancel() { clearInterval(timer); },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
  });

  // ── the assistant (9.64) ────────────────────────────────────────────────
  /** 26.7: the conversation of `place`; without one, the conversation used last. */
  const threadAt = (place: string | undefined) => place ? store.placeAssistantThread(checkPlace(place)) : store.currentAssistantThread();
  app.get("/api/assistant", (c) => {
    const thread = threadAt(c.req.query("place"));
    // Same context as a question, so the picker names the CLI that will actually answer.
    const name = String(c.req.query("workflow") ?? "");
    const runId = Number(c.req.query("run_id"));
    const run = Number.isInteger(runId) && runId > 0 ? store.getRun(runId) : null;
    const wf = name ? store.getWorkflow(name) : null;
    const canvas = wf ? { definition: wf.definition } : null;
    const folder = wf?.base_dir ?? run?.base_dir ?? workspace();
    const t = assistantTooling(store, folder);
    const adapter = assistantAdapterFor(store, { run, canvas });
    return c.json({
      adapter,
      model: assistantModelFor(store, adapter) ?? "",
      conversation: thread == null ? [] : assistantConversation(store, thread),
      answering: isAnswering(thread),
      explain: explainsFailures(store),
      tools: store.getSetting<string>("assistant-tools", "read-only"),
      mcp: store.getSetting<string>("assistant-mcp", "none"),
      reach: t.label,
      folder,
      actions: thread == null ? [] : assistantActions(store, thread),
    });
  });
  /** { question, model?, run_id?, workflow? }; `workflow` is the designer's canvas { definition, base_dir? } (9.65). */
  app.post("/api/assistant", async (c) => {
    const b = await body(c);
    const runId = b.run_id == null || b.run_id === "" ? null : Number(b.run_id);
    if (runId !== null && !Number.isInteger(runId)) throw new EngineError("run_id must be a number");
    return c.json(await assistantAnswer(store, { question: String(b.question ?? ""), model: typeof b.model === "string" && b.model ? b.model : undefined, runId, workflow: b.workflow && typeof b.workflow === "object" ? { definition: b.workflow.definition, base_dir: typeof b.workflow.base_dir === "string" && b.workflow.base_dir ? expandHome(b.workflow.base_dir) : null } : null, files: b.files, place: b.place == null ? undefined : checkPlace(b.place), auto: b.auto === true }));
  });
  /** A conversation whose run or workflow is gone is kept, and opens anywhere. */
  const threads = () => store.assistantThreads().map((t) => {
    const [kind, ...rest] = t.place.split(":"), name = rest.join(":");
    const gone = kind === "run" ? !store.getRun(Number(name)) : kind === "workflow" ? !store.getWorkflow(name) : false;
    return gone ? { ...t, place: "chief" } : t;
  });
  app.get("/api/assistant/threads", (c) => c.json(threads()));
  app.delete("/api/assistant/pending", (c) => c.json({ cancelled: cancelAssistantAnswer(c.req.query("place") ? threadAt(c.req.query("place")) : undefined) }));
  /** { place? }: open it there. */
  app.post("/api/assistant/threads/:id/use", async (c) => {
    const thread = id(c.req.param("id"), "conversation id");
    const b = await c.req.json().catch(() => ({}));
    if (!store.useAssistantThread(thread)) return c.json({ error: "no such conversation" }, 404);
    if (b?.place != null) store.moveAssistantThread(thread, checkPlace(b.place));
    return c.json({ thread, conversation: assistantConversation(store, thread) });
  });
  app.delete("/api/assistant/threads/:id", (c) => {
    return c.json({ deleted: store.deleteAssistantThread(id(c.req.param("id"), "conversation id")), threads: threads() });
  });
  /** New chat starts a new thread; the old one stays in history. */
  app.post("/api/assistant/threads", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    return c.json({ thread: store.createAssistantThread("", b?.place == null ? undefined : checkPlace(b.place)), threads: threads() });
  });
  app.delete("/api/assistant", (c) => c.json({ cleared: store.clearAssistant() }));

  // ── gates ───────────────────────────────────────────────────────────────
  app.get("/api/gates", (c) => c.json(store.gates(c.req.query("status") === "all" ? {} : { status: "waiting" })));
  app.get("/api/gates/:id", (c) => {
    const g = store.getGate(id(c.req.param("id"), "gate id"));
    if (!g) throw new EngineError(`gate ${c.req.param("id")} not found`);
    return c.json(g);
  });
  app.post("/api/gates/:id/answer", async (c) => {
    const b = await body(c);
    const { gate, drive } = answerGate(store, id(c.req.param("id"), "gate id"), b.answer ?? b);
    if (drive) launch(gate.run_id);
    return c.json({ gate });
  });

  // ── drafts ──────────────────────────────────────────────────────────────
  const seqOf = (c: any, b?: any) => {
    const n = Number(b?.seq ?? c.req.query("seq"));
    return Number.isFinite(n) && n > 0 ? n : Date.now() * 1000;
  };
  app.get("/api/drafts", (c) => c.json(store.drafts()));
  app.put("/api/drafts/:key", async (c) => {
    const b = await body(c);
    if (!("value" in b)) throw new EngineError("`value` is required");
    return c.json({ stored: store.putDraft(c.req.param("key"), b.value, seqOf(c, b)) });
  });
  app.delete("/api/drafts/:key", (c) => c.json({ stored: store.putDraft(c.req.param("key"), undefined, seqOf(c)) }));
  app.delete("/api/drafts", (c) => {
    const prefix = c.req.query("prefix");
    if (!prefix) throw new EngineError("`prefix` is required");
    store.removeDraftsWithPrefix(prefix, seqOf(c));
    return c.json({ ok: true });
  });

  // ── schedules ───────────────────────────────────────────────────────────
  // The page has no cron parser; the row carries the description and next firing.
  const scheduleView = (s: any) => ({
    ...s,
    enabled: !!s.enabled,
    description: describeCron(s.cron),
    // None when its workflow is archived, too (15.2).
    next_run_at: s.enabled && !s.workflow_archived ? (() => { const n = nextRun(s.cron); return n ? minuteKey(n) : null; })() : null,
    workflow_archived: !!s.workflow_archived,
  });
  app.get("/api/schedules", (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 500);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const workflow = c.req.query("workflow") ?? "";
    c.header("X-Total-Count", String(store.countSchedules(workflow)));
    return c.json(store.listSchedules(limit, offset, workflow).map(scheduleView));
  });
  app.post("/api/schedules", async (c) => {
    const b = await body(c);
    const created = addSchedule(store, String(b.workflow ?? ""), String(b.cron ?? ""), b.inputs ?? {}, b.missed);
    return c.json(scheduleView(store.schedules().find((s) => s.id === created.id)), 201);
  });
  app.patch("/api/schedules/:id", async (c) => {
    const b = await body(c);
    const sid = id(c.req.param("id"), "schedule id");
    // Only the fields given; checked like a new schedule.
    const patch: { cron?: string; inputs?: Record<string, unknown>; enabled?: boolean; missed?: unknown } = {};
    if (b.missed !== undefined) patch.missed = b.missed;
    if (b.cron !== undefined) patch.cron = String(b.cron);
    if (b.inputs !== undefined) patch.inputs = b.inputs ?? {};
    if (b.enabled !== undefined) patch.enabled = !!b.enabled;
    setSchedule(store, sid, patch);
    const row = store.schedules().find((s) => s.id === sid);
    return c.json(row ? scheduleView(row) : null);
  });
  app.delete("/api/schedules/:id", (c) => {
    if (!store.removeSchedule(id(c.req.param("id"), "schedule id"))) throw new EngineError(`schedule ${c.req.param("id")} not found`);
    return c.json({ ok: true });
  });

  // ── input data sets (15.122) ────────────────────────────────────────────
  /** Uses the same `readiness` as the start, so a set shown ready cannot be refused. */
  const inputSetView = (s: any) => {
    const wf = store.getWorkflow(s.workflow_name);
    const r = wf ? readiness(wf, s.values ?? {}) : { ready: false, missingRequired: [], missing: [], fields: 0, filled: 0 };
    return {
      id: s.id, workflow: s.workflow_name, name: s.name, values: s.values ?? {},
      created_at: s.created_at, updated_at: s.updated_at,
      workflow_archived: !!s.workflow_archived,
      ...r,
    };
  };
  app.get("/api/input-sets", (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 25) || 25, 1), 200);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const name = c.req.query("workflow");
    const wf = name ? store.getWorkflow(name) : null;
    if (name && !wf) throw new EngineError(`workflow "${name}" not found`);
    c.header("X-Total-Count", String(store.countInputSets(wf?.id)));
    return c.json(store.listInputSets(limit, offset, wf?.id).map(inputSetView));
  });
  app.post("/api/input-sets", async (c) => {
    const b = await body(c);
    const created = addInputSet(store, String(b.workflow ?? ""), b.name, b.values ?? {});
    return c.json(inputSetView(store.inputSetWithWorkflow(created.id)), 201);
  });
  app.get("/api/input-sets/:id", (c) => {
    const s = store.inputSetWithWorkflow(id(c.req.param("id"), "input data set id"));
    if (!s) throw new EngineError(`input data set ${c.req.param("id")} not found`);
    return c.json(inputSetView(s));
  });
  app.patch("/api/input-sets/:id", async (c) => {
    const b = await body(c);
    const patch: { name?: unknown; values?: unknown } = {};
    if (b.name !== undefined) patch.name = b.name;
    if (b.values !== undefined) patch.values = b.values;
    setInputSet(store, id(c.req.param("id"), "input data set id"), patch);
    return c.json(inputSetView(store.inputSetWithWorkflow(id(c.req.param("id"), "input data set id"))));
  });
  app.delete("/api/input-sets/:id", (c) => {
    // Runs keep their own copy of the values.
    if (!store.removeInputSet(id(c.req.param("id"), "input data set id"))) throw new EngineError(`input data set ${c.req.param("id")} not found`);
    return c.json({ ok: true });
  });

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

  // ── web UI ──────────────────────────────────────────────────────────────
  app.get("*", (c) => {
    if (!opts.assets) return c.text("The web UI is not built. Run `npm run build:web`, then restart `chief serve`.", 503);
    const path = new URL(c.req.url).pathname;
    const hit = opts.assets.get(path === "/" ? "/index.html" : path) ?? opts.assets.get("/index.html");
    if (!hit) return c.text("not found", 404);
    return new Response(hit.body as any, { headers: { "Content-Type": hit.type, "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" } });
  });

  return { app, launch, active, startQueued };
}
