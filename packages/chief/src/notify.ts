import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { Store } from "./store/store.ts";
import type { GateRow } from "./store/types.ts";

/**
 * Tell the user a gate is waiting. macOS notification by default.
 * `CHIEF_NOTIFY_LOG=<file>` appends the message to a file instead (used by tests),
 * and the `notify` setting (default true) turns it off.
 */
export function notifyGate(store: Store, gate: GateRow, workflowName: string) {
  if (store.getSetting<boolean>("notify", true) === false) return;
  // A `wait` step parked until its next check is not waiting for anyone (17.1). Its deadline is.
  if (gate.reason === "wait") return;
  const what = gate.reason === "wait_deadline" ? "waited long enough; what next?" : gate.reason === "budget" ? "budget reached" : gate.reason === "needs_input" ? "agent needs input" : gate.reason === "irreversible" ? "confirm irreversible step" : `${gate.kind} gate`;
  const message = `${workflowName} run ${gate.run_id}: ${what}${gate.node_id ? ` (${gate.node_id})` : ""}`;
  show(message, "Waiting for you", { gate: gate.id, run: gate.run_id });
}

/**
 * Tell the user a run is over (task 15.7): one that failed, and one that completed after running long enough that
 * nobody is likely to be watching it (`minMs`). A run started by a step of another run says nothing — its caller does.
 */
export function notifyRunEnded(store: Store, run: { id: number; status: string; error: string | null; started_at: string | null; caller_run_id: number | null; detached: number }, workflowName: string, minMs = 3 * 60_000) {
  if (store.getSetting<boolean>("notify", true) === false) return;
  if (run.caller_run_id && !run.detached) return;
  if (run.status === "failed") return show(`${workflowName} run ${run.id} failed${run.error ? `: ${run.error.slice(0, 120)}` : ""}`, "Run failed", { run: run.id, ended: "failed" });
  if (run.status !== "completed") return;
  const took = run.started_at ? Date.now() - Date.parse(run.started_at) : 0;
  if (took >= (Number(process.env.CHIEF_NOTIFY_DONE_MS) || minMs)) show(`${workflowName} run ${run.id} completed`, "Run completed", { run: run.id, ended: "completed" });
}

function show(message: string, subtitle: string, entry: Record<string, unknown>) {
  const log = process.env.CHIEF_NOTIFY_LOG;
  if (log) { appendFileSync(log, JSON.stringify({ ...entry, message }) + "\n"); return; }
  if (process.platform !== "darwin" || process.env.CHIEF_NO_NOTIFY) return;
  try {
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const child = spawn("/usr/bin/osascript", ["-e", `display notification "${esc(message)}" with title "Chief" subtitle "${esc(subtitle)}"`], { stdio: "ignore", detached: true });
    child.on("error", () => { /* best effort */ });
    child.unref();
  } catch { /* notifications are best effort */ }
}
