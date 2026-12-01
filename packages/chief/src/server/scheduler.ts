import { answerGate, startRun } from "../engine/engine.ts";
import { ensureMcp } from "../ops.ts";
import type { Store } from "../store/store.ts";
import { cronMatches, minuteKey } from "../util/cron.ts";

/**
 * In-process scheduler. Runs only while `chief serve` runs. Each schedule fires at most once per
 * matching minute; the minute is recorded before the run starts, so a restart cannot fire it twice.
 */
export function startScheduler(store: Store, launch: (runId: number) => void, now: () => Date = () => new Date()) {
  const tick = () => {
    const d = now();
    const key = minuteKey(d);
    for (const s of store.schedules()) {
      if (!s.enabled || s.last_run_at === key) continue;
      let due = false;
      try { due = cronMatches(s.cron, d); } catch { continue; }
      if (!due) continue;
      store.touchSchedule(s.id, key);
      void (async () => {
        try {
          const wf = store.getWorkflow(s.workflow_name);
          if (wf) await ensureMcp(store, wf.definition, wf.base_dir ?? process.cwd());
          const run = startRun(store, s.workflow_name, s.inputs ?? {});
          store.addEvent(run.id, "scheduled", { schedule_id: s.id, cron: s.cron });
          launch(run.id);
        } catch (e: any) {
          console.error(`schedule ${s.id} (${s.workflow_name}) could not start: ${e.message}`);
        }
      })();
    }
  };
  tick();
  const timer = setInterval(tick, Number(process.env.CHIEF_SCHEDULER_TICK_MS) || 20_000);
  return () => clearInterval(timer);
}

/**
 * The clock's side of a `wait` step (task 17.1) and of the queue (17.6). A waiting step leaves a gate that says when
 * its next check is due; when that time has passed the gate is answered here, as a person pressing "check now" would,
 * and the run is driven again. Runs only while `chief serve` runs, like the schedules.
 */
export function startWaker(store: Store, launch: (runId: number) => void, startQueued: () => void) {
  const tick = () => {
    const at = Date.now();
    for (const g of store.gates({ status: "waiting" })) {
      if (g.reason !== "wait" || !(Date.parse(g.payload?.next_at ?? "") <= at)) continue;
      try { if (answerGate(store, g.id, { option: "check-now" }).drive) launch(g.run_id); }
      catch (e: any) { console.error(`wait gate ${g.id} could not be woken: ${e.message}`); }
    }
    startQueued();
  };
  tick();
  const timer = setInterval(tick, Number(process.env.CHIEF_WAKER_TICK_MS) || 5_000);
  return () => clearInterval(timer);
}
