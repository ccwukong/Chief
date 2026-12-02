import { commandHash } from "./engine/runners.ts";
import { EngineError, startRun } from "./engine/engine.ts";
import { chiefHome } from "./paths.ts";
import { resolveSandbox, sandboxed, sandboxStatus } from "./sandbox/sandbox.ts";
import type { Store } from "./store/store.ts";
import { runProcess } from "./util/proc.ts";
import { parseDuration } from "./workflow/schema.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * 20.1: a workflow that starts itself when something new appears. Its `trigger` command runs on an interval, with no
 * agent call, in the script sandbox; it prints a JSON list of items, each with a `key`, and every key not seen before
 * starts one run with the item as `{{inputs.trigger}}`. A key is started once: the run carries it as `trigger:<key>`.
 */
export interface TriggerResult { workflow: string; items: number; started: number[]; already: number; error?: string }

export async function checkTrigger(store: Store, name: string): Promise<TriggerResult> {
  const wf = store.getWorkflow(name);
  if (!wf) throw new EngineError(`workflow "${name}" not found`);
  const t = (wf.definition as any).trigger;
  if (!t) throw new EngineError(`workflow "${name}" has no trigger`);
  const out: TriggerResult = { workflow: name, items: 0, started: [], already: 0 };
  const sb = sandboxStatus();
  if (!sb.available) return { ...out, error: `triggers run in the script sandbox, which is not available: ${sb.reason}` };
  const cwd = wf.base_dir ?? process.cwd();
  const { errors, resolved } = resolveSandbox(t.sandbox, cwd);
  if (errors.length) return { ...out, error: `sandbox: ${errors.join("; ")}` };
  const widened = !!(t.sandbox?.network || t.sandbox?.write?.length || t.sandbox?.env?.length);
  if (widened && store.getApproval(wf.id, "trigger") !== commandHash(t.command, t.sandbox, cwd)) {
    return { ...out, error: `the trigger widens the sandbox and is not approved for its current command; run \`chief workflow approve ${name}\`` };
  }
  const scratch = join(chiefHome(), "triggers", String(wf.id));
  mkdirSync(scratch, { recursive: true });
  const { argv, env } = sandboxed(["/bin/sh", "-c", t.command], resolved, scratch);
  const r = await runProcess({ argv, cwd: resolved.cwd, env, stdin: "{}", timeoutMs: 2 * 60_000, maxOutputBytes: 5 * 1024 * 1024 });
  if (r.spawnError || r.timedOut || r.code !== 0) return { ...out, error: `the trigger command ${r.timedOut ? "timed out" : `exited with code ${r.code}`}: ${(r.spawnError ?? r.stderr).trim().slice(-400)}` };
  let items: unknown;
  try { items = JSON.parse(r.stdout || "[]"); } catch { return { ...out, error: `the trigger command must print a JSON list; it printed: ${r.stdout.trim().slice(0, 200)}` }; }
  if (!Array.isArray(items)) return { ...out, error: "the trigger command must print a JSON list of items, each with a `key`" };
  out.items = items.length;
  for (const item of items) {
    const key = item && typeof item === "object" ? (item as any).key : undefined;
    if (typeof key !== "string" && typeof key !== "number") { out.error = "every item needs a `key` (text or a number) that names it the same way each time"; continue; }
    const runKey = `trigger:${key}`;
    if (store.runByKey(wf.id, runKey)) { out.already++; continue; }
    const run = startRun(store, name, { trigger: item as Record<string, unknown> }, null, null, null, null, { key: runKey });
    store.addEvent(run.id, "triggered", { key: String(key) });
    out.started.push(run.id);
  }
  return out;
}

/** Under `chief serve`: each workflow with a trigger is checked every `every`; the first check is at once. */
export function startTriggers(store: Store, launch: (runId: number) => void) {
  const last = new Map<string, number>();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const w of store.listWorkflows()) {
        const t = (w.definition as any)?.trigger;
        if (!t || w.archived_at) continue;
        const every = parseDuration(t.every, 5 * 60_000);
        if (Date.now() - (last.get(w.name) ?? 0) < every) continue;
        last.set(w.name, Date.now());
        try {
          const r = await checkTrigger(store, w.name);
          if (r.error) console.error(`trigger of ${w.name}: ${r.error}`);
          for (const id of r.started) launch(id);
        } catch (e: any) { console.error(`trigger of ${w.name} could not run: ${e.message}`); }
      }
    } finally { busy = false; }
  };
  void tick();
  const timer = setInterval(() => void tick(), Number(process.env.CHIEF_TRIGGER_TICK_MS) || 15_000);
  return () => clearInterval(timer);
}
