import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { commandHash } from "./engine/runners.ts";
import { EngineError } from "./engine/engine.ts";
import { log, logging } from "./log.ts";
import { defaultWorkspace, expandDir } from "./paths.ts";
import { resolveSandbox, sandboxed, sandboxStatus } from "./sandbox/sandbox.ts";
import type { Store } from "./store/store.ts";
import { runProcess } from "./util/proc.ts";

/**
 * 21.3: the person's own notification command. When Chief notifies (a gate waiting, a run failed, a long run done), it
 * also runs `notify-command` in the check sandbox with the event as JSON on stdin, so any channel — Slack, Telegram,
 * email, ntfy — is the person's script, and Chief names none. Widened (network, env) it runs only once approved; the
 * approval covers the command, the files it names and the sandbox settings, like a check's (20.10).
 */
export const NOTIFY_APPROVAL = "notify-command-approved";
/** Settings only an explicit approval writes: never `chief settings set` or `PUT /api/settings`. */
export const PROTECTED_SETTINGS = new Set([NOTIFY_APPROVAL]);
const TIMEOUT_MS = Number(process.env.CHIEF_NOTIFY_TIMEOUT_MS) || 30_000;

export interface NotifyEvent {
  event: "gate_waiting" | "run_failed" | "run_completed" | "run_caught_up" | "test";
  workflow: string | null;
  run_id: number | null;
  gate_id: number | null;
  gate_kind: string | null;
  node_id: string | null;
  title: string;
  url: string | null;
  /** The gate's question or the run's error, only with `notify-summary` on. */
  summary?: string;
}
export interface NotifyResult { ran: boolean; ok: boolean; code?: number | null; output?: string; error?: string }

let baseUrl: string | null = null;
/** Set by `chief serve` once it knows its address; a command-line run has no page to link to. */
export function setNotifyBaseUrl(url: string | null) { baseUrl = url; }
export const runUrl = (runId: number | null) => (baseUrl && runId ? `${baseUrl}/#/runs/${runId}` : null);

function config(store: Store) {
  const command = String(store.getSetting<string>("notify-command", "") ?? "").trim();
  const env = store.getSetting<unknown>("notify-env", []);
  const sandbox = { network: store.getSetting<boolean>("notify-network", false) === true, write: [] as string[], env: Array.isArray(env) ? env.map(String).filter(Boolean) : [] };
  return { command, sandbox, summary: store.getSetting<boolean>("notify-summary", false) === true };
}

/** Where the command runs: a folder of its own in the workspace (Chief's home is never writable from the sandbox). */
export function notifyFolder(store: Store): string {
  const ws = expandDir(store.getSetting<string | null>("workspace-dir", null) || defaultWorkspace(), process.cwd());
  return join(ws, ".chief-notify");
}

export function notifyState(store: Store) {
  const c = config(store);
  const folder = notifyFolder(store);
  const widened = c.sandbox.network || c.sandbox.env.length > 0;
  const approved = !!c.command && store.getSetting<string | null>(NOTIFY_APPROVAL, null) === commandHash(c.command, c.sandbox, folder);
  return { command: c.command, network: c.sandbox.network, env: c.sandbox.env, summary: c.summary, folder, widened, approved, ready: !!c.command && (!widened || approved) };
}

/** The person's explicit approval of the command as it is now. */
export function approveNotify(store: Store) {
  const c = config(store);
  if (!c.command) throw new EngineError("there is no notify-command to approve: set one first");
  store.setSetting(NOTIFY_APPROVAL, commandHash(c.command, c.sandbox, notifyFolder(store)));
  return notifyState(store);
}

const pending = new Set<Promise<unknown>>();
/** A command-line run waits for its notifications before it exits (bounded by their own time-out). */
export async function flushNotifyCommands() { await Promise.allSettled([...pending]); }

const report = (store: Store, ev: NotifyEvent, r: NotifyResult) => {
  if (ev.run_id) store.addEvent(ev.run_id, "notify_command", { event: ev.event, ok: r.ok, ...(r.error ? { error: r.error } : {}) });
  if (r.ok) return;
  const line = `notify-command (${ev.event}${ev.run_id ? `, run #${ev.run_id}` : ""}) ${r.error}`;
  if (logging()) log(line); else process.stderr.write(`chief: ${line}\n`);
};

/** Runs the command for one event; never throws and never holds the caller (the engine does not await it). */
export function sendNotifyCommand(store: Store, ev: NotifyEvent): Promise<NotifyResult> {
  const p = run(store, ev).then((r) => { if (r.ran || r.error) report(store, ev, r); return r; });
  pending.add(p);
  void p.finally(() => pending.delete(p));
  return p;
}

async function run(store: Store, ev: NotifyEvent): Promise<NotifyResult> {
  const c = config(store);
  if (!c.command) return { ran: false, ok: true };
  const state = notifyState(store);
  if (state.widened && !state.approved) return { ran: false, ok: false, error: "widens the sandbox and is not approved for its current command; approve it in Settings or with `chief notify approve`" };
  const sb = sandboxStatus();
  if (!sb.available) return { ran: false, ok: false, error: `cannot run: ${sb.reason}` };
  try {
    mkdirSync(state.folder, { recursive: true });
    const { errors, resolved } = resolveSandbox(c.sandbox, state.folder);
    if (errors.length) return { ran: false, ok: false, error: `sandbox: ${errors.join("; ")}` };
    const scratch = join(state.folder, ".scratch");
    mkdirSync(scratch, { recursive: true });
    const payload: NotifyEvent = { ...ev, ...(c.summary && ev.summary ? { summary: ev.summary } : {}) };
    if (!c.summary) delete payload.summary;
    const { argv, env } = sandboxed(["/bin/sh", "-c", c.command], resolved, scratch);
    const r = await runProcess({ argv, cwd: resolved.cwd, env, stdin: JSON.stringify(payload), timeoutMs: TIMEOUT_MS, maxOutputBytes: 64 * 1024 });
    const output = `${r.stdout}${r.stdout && r.stderr ? "\n" : ""}${r.stderr}`.trim().slice(-2000);
    if (r.spawnError) return { ran: true, ok: false, error: `could not start: ${r.spawnError}` };
    if (r.timedOut) return { ran: true, ok: false, output, error: `did not finish within ${Math.round(TIMEOUT_MS / 1000)} s` };
    if (r.code !== 0) return { ran: true, ok: false, code: r.code, output, error: `exited with code ${r.code}${output ? `: ${output.slice(-300)}` : ""}` };
    return { ran: true, ok: true, code: 0, output };
  } catch (e: any) {
    return { ran: false, ok: false, error: e?.message ?? String(e) };
  }
}

/** `chief notify test` and **Test notification**: a `test` event, awaited, with what happened. */
export async function testNotify(store: Store): Promise<NotifyResult & { state: ReturnType<typeof notifyState> }> {
  const state = notifyState(store);
  if (!state.command) throw new EngineError("there is no notify-command: set one in Settings › Advanced or with `chief settings set notify-command '<command>'`");
  const r = await sendNotifyCommand(store, { event: "test", workflow: null, run_id: null, gate_id: null, gate_kind: null, node_id: null, title: "Chief: a test notification", url: baseUrl ? `${baseUrl}/#/settings` : null, ...(state.summary ? { summary: "This is what a summary looks like." } : {}) });
  return { ...r, state };
}
