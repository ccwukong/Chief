import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { Store } from "./store/store.ts";
import type { GateRow } from "./store/types.ts";
import { runUrl, sendNotifyCommand } from "./notify-command.ts";

/** macOS notification for a waiting gate. `CHIEF_NOTIFY_LOG=<file>` appends to a file instead (tests); `notify` setting turns it off. */
export function notifyGate(store: Store, gate: GateRow, workflowName: string) {
  if (store.getSetting<boolean>("notify", true) === false) return;
  // A parked `wait` step is not waiting for anyone; only its deadline is (17.1).
  if (gate.reason === "wait") return;
  const what = gate.reason === "wait_deadline" ? "waited long enough; what next?" : gate.reason === "budget" ? "budget reached" : gate.reason === "needs_input" ? "agent needs input" : gate.reason === "irreversible" ? "confirm irreversible step" : `${gate.kind} gate`;
  const message = `${workflowName} run ${gate.run_id}: ${what}${gate.node_id ? ` (${gate.node_id})` : ""}`;
  show(message, "Waiting for you", { gate: gate.id, run: gate.run_id });
  // 21.3: the person's own command, with the same event.
  const question = gate.payload?.message ?? gate.payload?.question;
  void sendNotifyCommand(store, { event: "gate_waiting", workflow: workflowName, run_id: gate.run_id, gate_id: gate.id, gate_kind: gate.kind, node_id: gate.node_id, title: message, url: runUrl(gate.run_id), ...(typeof question === "string" && question ? { summary: question.slice(0, 2000) } : {}) });
}

/** Notify a failed run, or one that completed after `minMs` (15.7); a run started by another run's step stays silent. */
export function notifyRunEnded(store: Store, run: { id: number; status: string; error: string | null; started_at: string | null; caller_run_id: number | null; detached: number }, workflowName: string, minMs = 3 * 60_000) {
  if (store.getSetting<boolean>("notify", true) === false) return;
  if (run.caller_run_id && !run.detached) return;
  const command = (event: "run_failed" | "run_completed", title: string, summary?: string | null) =>
    void sendNotifyCommand(store, { event, workflow: workflowName, run_id: run.id, gate_id: null, gate_kind: null, node_id: null, title, url: runUrl(run.id), ...(summary ? { summary: summary.slice(0, 2000) } : {}) });
  if (run.status === "failed") {
    show(`${workflowName} run ${run.id} failed${run.error ? `: ${run.error.slice(0, 120)}` : ""}`, "Run failed", { run: run.id, ended: "failed" });
    // The error goes out only with `notify-summary` on: it can hold anything a step read.
    return command("run_failed", `${workflowName} run ${run.id} failed`, run.error);
  }
  if (run.status !== "completed") return;
  const took = run.started_at ? Date.now() - Date.parse(run.started_at) : 0;
  if (took >= (Number(process.env.CHIEF_NOTIFY_DONE_MS) || minMs)) {
    show(`${workflowName} run ${run.id} completed`, "Run completed", { run: run.id, ended: "completed" });
    command("run_completed", `${workflowName} run ${run.id} completed`);
  }
}

/** 21.7: a schedule catching up a time it missed starts its run now, late; say so, so the run explains itself. */
export function notifyCaughtUp(store: Store, runId: number, workflowName: string, due: string) {
  if (store.getSetting<boolean>("notify", true) === false) return;
  const when = due.replace("T", " ");
  const title = `${workflowName} run ${runId}: catching up ${when}, missed while Chief was not running`;
  show(title, "Catching up a missed schedule", { run: runId, caught_up: due });
  void sendNotifyCommand(store, { event: "run_caught_up", workflow: workflowName, run_id: runId, gate_id: null, gate_kind: null, node_id: null, title, url: runUrl(runId) });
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
